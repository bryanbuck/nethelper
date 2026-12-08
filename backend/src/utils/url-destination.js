/**
 * Where a URL sends its request: scheme + host + port, lowercased, default
 * ports left out. A stored secret (a header value, a webhook URL's headers)
 * is reused on a masked save only while its destination stays the same, so
 * changing the host can't send it somewhere new.
 *
 * Works on templated URLs too (an automation's `https://{{device.ipAddress}}/x`):
 * when the text doesn't parse, the scheme and authority are read as typed.
 */

const DEFAULT_PORTS = { 'http:': '80', 'https:': '443' };

function destinationOf(url) {
  if (typeof url !== 'string') return null;
  const text = url.trim();
  if (!text) return null;
  try {
    const parsed = new URL(text);
    if (!parsed.host) return null;
    const port = parsed.port && parsed.port !== DEFAULT_PORTS[parsed.protocol] ? `:${parsed.port}` : '';
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${port}`;
  } catch {
    const match = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)/i.exec(text);
    return match ? match[1].toLowerCase() : null;
  }
}

/** True when both URLs name the same destination (and both have one). */
function sameDestination(a, b) {
  const left = destinationOf(a);
  return left !== null && left === destinationOf(b);
}

module.exports = { destinationOf, sameDestination };
