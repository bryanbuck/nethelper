// Security modes for the mail server (Settings → Notifications → Email server).
// Mirrored by frontend/src/models/email-server.js SECURITY_OPTIONS (parity-tested).
// starttls = STARTTLS required; tls = TLS from the first byte; auto = STARTTLS when offered.
const SECURITY = ['starttls', 'tls', 'auto'];

module.exports = { SECURITY };
