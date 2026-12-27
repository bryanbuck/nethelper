/**
 * Secret scrubbing for config text that leaves NetHelper (LLM tools, ROADMAP
 * item 25). Stored backups keep their secrets (a restore needs them); this is
 * applied on the way out, never to what is stored.
 *
 * Each secret becomes the same HMAC fingerprint `config-redact.js` uses, so a
 * changed secret still shows as a change. It errs toward redacting too much:
 * a value after a secret keyword goes even when it is only a key id.
 *
 * Fails closed: a format or platform it has no rules for throws
 * (`code: 'CONFIG_SCRUB_UNSUPPORTED'`) instead of passing text through.
 *
 * To scrub a diff, scrub both sides and diff those; a diff's context lines
 * don't say which statement a value belongs to.
 */
const { redactConfigSecrets, isConfigSecretKey, fingerprint } = require('./config-redact');

const CLI_PLATFORMS = new Set(['aos-cx', 'aos-s', 'ios-xe', 'junos']);
const JSON_FORMATS = new Set([
  'aoscx-json', 'mist-config-json', 'meraki-settings-json',
  'mist-scope-json', 'central-scope-json', 'meraki-scope-json',
]);

// The value after one of these is a secret (after skipping TYPE_MARKERS).
const SECRET_KEYWORDS = new Set([
  'password', 'secret', 'key', 'key-string', 'keystring', 'authentication-key', 'auth-key',
  'auth-pass', 'priv-pass', 'privacy-key', 'encrypted-password', 'plaintext-password',
  'pre-shared-key', 'psk', 'wpa-psk', 'shared-secret', 'secret-key', 'passphrase',
  'community', 'ciphertext', 'plaintext', 'sha1', 'sha256', 'md5', 'cak', 'hash',
]);
// Encryption types and encodings written between a keyword and its value.
const TYPE_MARKERS = new Set([
  '0', '5', '6', '7', '8', '9', 'ciphertext', 'plaintext', 'encrypted', 'unencrypted',
  'ascii', 'ascii-text', 'hex', 'hexadecimal', 'sha', 'sha1', 'sha256', 'sha-256', 'md5',
]);
// Words that follow `password` and friends without being a secret.
const NOT_SECRET = new Set([
  'manager', 'operator', 'port-access', 'all', 'encryption', 'policy', 'minimum-length',
  'maximum-length', 'minimum-changes', 'change-type', 'format', 'complexity', 'history',
  'aging', 'required', 'include-credentials', 'chain', 'config', 'group', 'none', 'enable',
]);
// SNMPv3 `auth <alg> X` / `priv <alg> [bits] X` (IOS, AOS-S).
const SNMP_ALGORITHMS = new Set([
  'md5', 'sha', 'sha-1', 'sha1', 'sha-224', 'sha-256', 'sha256', 'sha-384', 'sha-512',
  'des', '3des', 'aes', 'aes128', 'aes192', 'aes256', 'aes-128', 'aes-256', '128', '192', '256',
]);
// `snmp-server host <ip> ...` words before the community/user.
const SNMP_HOST_WORDS = new Set(['informs', 'inform', 'traps', 'trap', 'auth', 'noauth', 'priv']);

// crypt(3)-style and Junos `$9$` (reversible) values, wherever they appear.
const CRYPT_VALUE = /^\$(1|2[aby]?|5|6|7|8|9|y|sha1|md5)\$\S{4,}/;
const PRIVATE_KEY_BLOCK = /-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?-----END \1PRIVATE KEY-----/g;

function unsupported(message) {
  const err = new Error(message);
  err.code = 'CONFIG_SCRUB_UNSUPPORTED';
  return err;
}

/** A token split into its bare value and what wraps it (quotes, Junos `;`). */
function parts(token) {
  const m = /^(")(.*?)("?)(;?)$/.exec(token) || /^()(.*?)()(;?)$/.exec(token);
  return { open: m[1], value: m[2], close: m[3], tail: m[4] };
}

const bare = (token) => parts(token).value.toLowerCase();
const isCrypt = (token) => CRYPT_VALUE.test(parts(token).value);

function redactToken(token) {
  const p = parts(token);
  if (p.value === '' || /^\[REDACTED/.test(p.value)) return token;
  return `${p.open}${fingerprint(p.value)}${p.close}${p.tail}`;
}

/** Tokens of one line with the whitespace after each, so it rebuilds exactly. */
function tokenize(line) {
  const lead = /^\s*/.exec(line)[0];
  const tokens = [];
  const re = /("(?:[^"\\]|\\.)*"?;?|\S+)(\s*)/g;
  let m;
  const rest = line.slice(lead.length);
  while ((m = re.exec(rest)) && m[0] !== '') tokens.push({ text: m[1], gap: m[2] });
  return { lead, tokens };
}

function scrubLine(line) {
  const { lead, tokens } = tokenize(line);
  if (tokens.length === 0) return { line, count: 0 };
  const words = tokens.map((t) => bare(t.text));
  const hit = new Set();
  const snmp = words.some((w) => w.startsWith('snmp'));

  // Index of the value after keyword i, past any skip words (the last token
  // is never skipped: `password 7` alone redacts the 7); -1 if none. Another
  // keyword or a known non-secret word there means this keyword has no value.
  const valueAfter = (i, skip) => {
    let j = i + 1;
    while (j < tokens.length - 1 && skip.has(words[j])) j += 1;
    if (j >= tokens.length) return -1;
    if (SECRET_KEYWORDS.has(words[j]) && !skip.has(words[j])) return -1;
    if (NOT_SECRET.has(words[j])) return -1;
    return j;
  };

  for (let i = 0; i < tokens.length; i += 1) {
    if (isCrypt(tokens[i].text)) hit.add(i);
    if (SECRET_KEYWORDS.has(words[i])) {
      const j = valueAfter(i, TYPE_MARKERS);
      if (j > i) hit.add(j);
    }
    if (snmp && (words[i] === 'auth' || words[i] === 'priv')) {
      const j = valueAfter(i, SNMP_ALGORITHMS);
      if (j > i + 1) hit.add(j); // needs an algorithm between: `snmp-server group G v3 priv` has none
    }
  }

  // snmp-server host <addr> [vrf V] [informs|traps] [version X [auth|noauth|priv]] <community|user>
  if (words[0] === 'snmp-server' && words[1] === 'host' && tokens.length > 3) {
    let j = 3;
    while (j < tokens.length) {
      if (words[j] === 'vrf' || words[j] === 'version') j += 2;
      else if (SNMP_HOST_WORDS.has(words[j])) j += 1;
      else break;
    }
    if (j < tokens.length && !SECRET_KEYWORDS.has(words[j]) && !hit.has(j)) hit.add(j);
  }

  if (hit.size === 0) return { line, count: 0 };
  let count = 0;
  const out = tokens.map((t, i) => {
    if (!hit.has(i)) return t.text + t.gap;
    const redacted = redactToken(t.text);
    if (redacted !== t.text) count += 1;
    return redacted + t.gap;
  });
  return { line: lead + out.join(''), count };
}

function scrubText(text) {
  let count = 0;
  const withoutKeys = String(text).replace(PRIVATE_KEY_BLOCK, (block) => {
    count += 1;
    return fingerprint(block);
  });
  const lines = withoutKeys.split('\n').map((line) => {
    const r = scrubLine(line);
    count += r.count;
    return r.line;
  });
  return { content: lines.join('\n'), redactions: count };
}

// Secret-looking JSON keys beyond the cloud backup set (AOS-CX REST and others).
const EXTRA_JSON_LEAF = /(ciphertext|passkey|encryptedpassword|authpass|privpass|authkey|privkey|privacykey|presharedkey|sharedkey|keystring|authenticationkey|cak|communities|communityname)$/;
// Maps whose keys are themselves secrets: AOS-CX REST keys SNMP_Community_ACL
// and SNMP_Community_Attributes by the community string, and each entry's
// "name" repeats it (lab 6200F/6300F backups, 10.16, 2026-12-10). Each key
// becomes its fingerprint.
const SECRET_KEYED_MAP = /community(acl|attributes|attrs)?$|communities$/;
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** `node` with every string equal to `secret` replaced by `replacement`. */
function replaceString(node, secret, replacement) {
  if (node === secret) return replacement;
  if (Array.isArray(node)) return node.map((v) => replaceString(v, secret, replacement));
  if (isPlainObject(node)) return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, replaceString(v, secret, replacement)]));
  return node;
}

function scrubJsonValue(node, counter) {
  if (Array.isArray(node)) return node.map((v) => scrubJsonValue(v, counter));
  if (typeof node === 'string') {
    if (CRYPT_VALUE.test(node)) { counter.n += 1; return fingerprint(node); }
    return node;
  }
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    const norm = String(key).toLowerCase().replace(/[-_]/g, '');
    const secretKey = isConfigSecretKey(key) || EXTRA_JSON_LEAF.test(norm);
    if (secretKey && typeof value === 'string' && value !== '' && !/^\[REDACTED/.test(value)) {
      counter.n += 1;
      out[key] = fingerprint(value);
    } else if (secretKey && Array.isArray(value) && value.some((v) => typeof v === 'string')) {
      out[key] = value.map((v) => (typeof v === 'string' && v !== '' && !/^\[REDACTED/.test(v) ? fingerprint(v) : scrubJsonValue(v, counter)));
    } else if (SECRET_KEYED_MAP.test(norm) && isPlainObject(value)) {
      // The entry often repeats its key ("name": "<community>"): that goes too.
      out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => (/^\[REDACTED/.test(k)
        ? [k, scrubJsonValue(v, counter)]
        : [fingerprint(k), replaceString(scrubJsonValue(v, counter), k, fingerprint(k))])));
    } else {
      out[key] = scrubJsonValue(value, counter);
    }
  }
  return out;
}

function scrubJson(content) {
  const parsed = typeof content === 'string' ? JSON.parse(content) : content;
  const counter = { n: 0 };
  // The cloud-backup redaction first (signed URLs, nested secret objects), then the wider pass.
  const scrubbed = scrubJsonValue(redactConfigSecrets(parsed), counter);
  const markers = (v) => (JSON.stringify(v).match(/\[REDACTED/g) || []).length;
  return {
    content: typeof content === 'string' ? JSON.stringify(scrubbed, null, 2) : scrubbed,
    redactions: markers(scrubbed) - markers(parsed),
  };
}

/**
 * AOS-S breaks a long config line at the terminal width onto a line indented
 * by one space (contexts indent by three), e.g. `password manager user-name
 * "admin" sha1` / ` "<hash>"` at 80 columns (Lab-Core, 2930F WC.16.11,
 * 2026-12-12). Backups taken before NetHelper asked for a wide terminal are
 * wrapped like that, and the line scrub would miss the value on its own line,
 * so continuations are joined back first.
 */
function unwrapAosS(text) {
  return String(text).replace(/\n(?= \S)/g, '');
}

/**
 * A copy of one config artifact with its secrets fingerprinted.
 * @param {{ content: string|object, format: string, platform?: string }} artifact
 * @returns {{ content: string|object, redactions: number }}
 */
function scrubConfig({ content, format, platform }) {
  if (content == null) return { content, redactions: 0 };
  if (JSON_FORMATS.has(format)) return scrubJson(content);
  if (format === 'junos-set') return scrubText(content);
  if (format === 'cli-text') {
    if (!CLI_PLATFORMS.has(platform)) throw unsupported(`No secret rules for ${platform || 'an unknown platform'}'s config text`);
    return scrubText(platform === 'aos-s' ? unwrapAosS(content) : content);
  }
  throw unsupported(`No secret rules for config format ${format || 'unknown'}`);
}

module.exports = { scrubConfig, scrubText, unwrapAosS, CLI_PLATFORMS };
