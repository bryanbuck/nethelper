/**
 * A device refusing its credential: one wording for the clients that sign in
 * (AOS-CX REST, NETCONF, SSH) and the test that recognizes it afterwards, also
 * in an error stored as text (PortReadState.error).
 */

const REJECTED = 'rejected the username or password';
const ENABLE_REFUSED = 'refused the enable secret';
const INCOMPLETE = 'requires a username and password credential';

/** e.g. "The switch rejected the username or password (HTTP 401)" */
const rejectedMessage = (who, detail = null) => `${who} ${REJECTED}${detail ? ` (${detail})` : ''}`;
const enableRefusedMessage = (detail = null) => `The device ${ENABLE_REFUSED}${detail ? ` ("${detail}")` : ''}`;
/** e.g. "SSH requires a username and password credential" */
const incompleteMessage = (transport) => `${transport} ${INCOMPLETE}`;

/**
 * What an error says about the credential.
 * @param {string|null} message
 * @returns {'rejected'|'enable-refused'|'incomplete'|null} null: not a credential problem
 */
function credentialProblem(message) {
  const text = String(message || '');
  if (text.includes(REJECTED)) return 'rejected';
  if (text.includes(ENABLE_REFUSED)) return 'enable-refused';
  // The last two are BaseDeviceAPI.validateCredentials()'s.
  if (text.includes(INCOMPLETE) || /Username or API key required|Password required when using username/.test(text)) return 'incomplete';
  return null;
}

module.exports = { credentialProblem, rejectedMessage, enableRefusedMessage, incompleteMessage };
