/**
 * The secret a check type may carry in its params (constants/checks.js
 * SECRET_PARAMS: a web page's password, token or header value; a RADIUS
 * shared secret).
 *
 * Stored field-encrypted with an `enc:` prefix, returned as '***' by every
 * read (toPublic, the checks:updated broadcast). A '***' (or blank) sent back
 * on a save keeps the stored secret only while the check still goes to the
 * same place (type, device, host, port, and a web page's scheme): changing
 * where it goes must not carry the secret along, so it has to be typed again.
 * A ciphertext from a client is never trusted. Never in lastData, logs or the
 * MCP tools. scripts/rotate-encryption-key.js rotates them (rotateParams).
 */
const encryption = require('../../utils/encryption');
const { SECRET_PARAMS, SECRET_MASK } = require('../../constants/checks');

const PREFIX = 'enc:';
const isStored = (value) => typeof value === 'string' && value.startsWith(PREFIX);
const secretKey = (type) => SECRET_PARAMS[type] || null;

/** Whether `a` (the stored row) and `b` (the row being saved) send to the same place. */
function sameTarget(a, b) {
  if (!a || !b) return false;
  return a.type === b.type
    && (a.deviceId || null) === (b.deviceId || null)
    && (a.host || null) === (b.host || null)
    && Number(a.port) === Number(b.port)
    && (a.type !== 'http' || (a.params?.scheme || 'https') === (b.params?.scheme || 'https'));
}

/**
 * Params as stored: the secret encrypted, or kept from `current` when masked
 * and the target is the same. Returns { params, kept, missing }: missing =
 * a masked or blank secret with nothing to keep.
 */
function protectParams(next, current) {
  const key = secretKey(next.type);
  if (!key) return { params: next.params, kept: false, missing: false };
  const value = next.params[key] == null ? '' : String(next.params[key]);
  if (value && value !== SECRET_MASK && !isStored(value)) {
    return { params: { ...next.params, [key]: PREFIX + encryption.encrypt(value) }, kept: false, missing: false };
  }
  const stored = current?.params?.[key];
  if (isStored(stored) && sameTarget(current, next)) return { params: { ...next.params, [key]: stored }, kept: true, missing: false };
  return { params: { ...next.params, [key]: '' }, kept: false, missing: true, targetChanged: Boolean(isStored(stored) && value) };
}

/** Params as the API returns them: the secret as '***' when one is stored. */
function maskParams(type, params) {
  const key = secretKey(type);
  if (!key || !params || !(key in params)) return params;
  return { ...params, [key]: params[key] ? SECRET_MASK : '' };
}

/** Params a probe uses: the secret decrypted. Throws when it can't be read. */
function revealParams(type, params) {
  const key = secretKey(type);
  if (!key || !params?.[key]) return params || {};
  if (!isStored(params[key])) return { ...params, [key]: '' };
  return { ...params, [key]: encryption.decrypt(params[key].slice(PREFIX.length)) };
}

/**
 * Key rotation: the stored secret through rotate(ciphertext) -> new
 * ciphertext, or null to leave it. Returns new params, or null when unchanged.
 */
function rotateParams(type, params, rotate) {
  const key = secretKey(type);
  if (!key || !isStored(params?.[key])) return null;
  const value = rotate(params[key].slice(PREFIX.length));
  return value == null ? null : { ...params, [key]: PREFIX + value };
}

module.exports = {
  protectParams, maskParams, revealParams, rotateParams, sameTarget, secretKey, isStored, PREFIX,
};
