/**
 * Pseudonyms for what identifies people and hosts, used when Settings → AI
 * `pseudonymize` is on (ROADMAP item 25 phase 4d): MAC and IP addresses
 * anywhere in the text, and usernames, client hostnames and port owners by
 * field, become stable tokens (`MAC#1`, `IP#2`, `USER#1`, `HOST#3`) before
 * anything goes to the model, and the model's tool arguments and answer get
 * the real values back. One Pseudonymizer per run, so the same address is
 * the same token throughout and across tool calls.
 *
 * What it can't do: a name written into free text (a port label or note, an
 * alarm summary, a question) is not recognized unless it is an address or a
 * name the same run already hid (hide(): error messages, earlier answers).
 * Names under other fields (an LLDP neighbor's, a watched device's) stay. Network
 * device names are left alone: they are the inventory, not people.
 * Firmware versions and models are skipped by field (an Aruba Instant
 * version looks like an IPv4 address); in free text such a version may
 * still become an IP token.
 */

const { normalizeMac } = require('../../utils/device-key');

const KINDS = ['MAC', 'IP', 'USER', 'HOST'];
const TOKEN_RE = /\b(MAC|IP|USER|HOST)#(\d+)\b/g;

// Field names whose string values are replaced whole.
const FIELD_KINDS = {
  username: 'USER',
  userName: 'USER',
  user: 'USER',
  owner: 'USER',
  hostname: 'HOST',
  hostName: 'HOST',
};
// Fields left exactly as they are (versions look like addresses).
const KEEP_FIELD = /version|firmware|model|release|image|^id$|Id$/i;
const MAC_FIELD = /mac/i;

const MAC_COLON = /(?<![\w:.-])[0-9a-f]{2}([:-])[0-9a-f]{2}(?:\1[0-9a-f]{2}){4}(?![\w:-])/gi;
const MAC_DOTTED = /(?<![\w.])[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}(?![\w.])/gi;
const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4 = new RegExp(`(?<![\\w.])(?:${OCTET}\\.){3}${OCTET}(?![\\w.]|\\.\\d)`, 'g');
const H = '[0-9a-fA-F]{1,4}';
const IPV6 = new RegExp(`(?<![\\w:.#])(?:${[
  `(?:${H}:){7}${H}`,
  `(?:${H}:){1,6}:${H}`,
  `(?:${H}:){1,5}(?::${H}){1,2}`,
  `(?:${H}:){1,4}(?::${H}){1,3}`,
  `(?:${H}:){1,3}(?::${H}){1,4}`,
  `(?:${H}:){1,2}(?::${H}){1,5}`,
  `${H}:(?::${H}){1,6}`,
  `(?:${H}:){1,7}:`,
  `:(?::${H}){1,7}`,
].join('|')})(?![\\w:])`, 'g');

class Pseudonymizer {
  constructor() {
    this.byValue = new Map(); // `${kind}:${key}` → token
    this.byToken = new Map(); // token → original value
    this.counts = Object.fromEntries(KINDS.map((k) => [k, 0]));
  }

  token(kind, value, key = String(value).toLowerCase()) {
    const id = `${kind}:${key}`;
    let token = this.byValue.get(id);
    if (!token) {
      this.counts[kind] += 1;
      token = `${kind}#${this.counts[kind]}`;
      this.byValue.set(id, token);
      this.byToken.set(token, value);
    }
    return token;
  }

  mac(value) {
    return this.token('MAC', value, normalizeMac(value) || value.toLowerCase());
  }

  /** Addresses in free text replaced by tokens. */
  text(value) {
    if (typeof value !== 'string' || !value) return value;
    return value
      .replace(MAC_COLON, (m) => this.mac(m))
      .replace(MAC_DOTTED, (m) => this.mac(m))
      .replace(IPV4, (m) => (m.startsWith('255.') || m === '0.0.0.0' ? m : this.token('IP', m)))
      .replace(IPV6, (m) => this.token('IP', m));
  }

  /**
   * Text that may repeat a name this run already hid (a tool's error message,
   * an earlier answer): those names by value, then addresses as in text().
   */
  hide(value) {
    if (typeof value !== 'string' || !value) return value;
    const names = [...this.byValue.entries()]
      .filter(([id]) => id.startsWith('USER:') || id.startsWith('HOST:'))
      .map(([id, token]) => [id.slice(5), token])
      .filter(([name]) => name.length > 1)
      .sort((a, b) => b[0].length - a[0].length);
    if (!names.length) return this.text(value);
    const tokens = new Map([...names].reverse());
    const escaped = names.map(([name]) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    // Tokens already there are matched first, so a user called "user" leaves USER#1 alone.
    const known = new RegExp(`(?<![\\p{L}\\p{N}_])(?:((?:${KINDS.join('|')})#\\d+)|${escaped.join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
    return this.text(value.replace(known, (m, token) => token || tokens.get(m.toLowerCase()) || m));
  }

  /** Learn the usernames and hostnames another run hid, so hide() knows them. */
  adoptNames(other) {
    for (const [token, value] of other.byToken) {
      const kind = token.split('#')[0];
      if (kind === 'USER' || kind === 'HOST') this.token(kind, value);
    }
  }

  /** A tool result (any JSON value) with tokens in place of what identifies. */
  json(value, key = null) {
    if (typeof value === 'string') {
      if (key && KEEP_FIELD.test(key)) return value;
      if (key && FIELD_KINDS[key] && value.trim()) return this.token(FIELD_KINDS[key], value);
      if (key && MAC_FIELD.test(key) && /^[0-9a-f]{12}$/i.test(value)) return this.mac(value);
      return this.text(value);
    }
    if (Array.isArray(value)) return value.map((v) => this.json(v, key));
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.json(v, k)]));
    }
    return value;
  }

  /** Tokens in a string back to the real values (unknown tokens stay). */
  restore(value) {
    if (typeof value !== 'string') return value;
    return value.replace(TOKEN_RE, (m) => this.byToken.get(m) ?? m);
  }

  /** restore() over any JSON value (the model's tool arguments and answer). */
  restoreDeep(value) {
    if (typeof value === 'string') return this.restore(value);
    if (Array.isArray(value)) return value.map((v) => this.restoreDeep(v));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.restoreDeep(v)]));
    }
    return value;
  }

  /** How many of each were hidden (run history), only the kinds that were. */
  summary() {
    const out = {};
    for (const kind of KINDS) if (this.counts[kind]) out[kind.toLowerCase()] = this.counts[kind];
    return out;
  }
}

/** A Pseudonymizer when Settings → AI asks for one, else null. */
const forConfig = (config) => (config?.pseudonymize ? new Pseudonymizer() : null);

/** The note in the system prompt when tokens are in use. */
const PROMPT_NOTE = '- Addresses, usernames and client hostnames are replaced by tokens such as MAC#1, IP#2, USER#1, HOST#1: the same token is the same value throughout. Use the tokens as they are, in tool arguments and in your answer.';

module.exports = { Pseudonymizer, forConfig, PROMPT_NOTE };
