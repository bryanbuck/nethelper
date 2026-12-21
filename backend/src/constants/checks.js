/**
 * Service checks: a user-defined test that a destination answers the way it
 * should (a DNS server resolves, a portal page loads, a certificate is not
 * about to expire). A check belongs to a device (network gear or a watched
 * device) or stands alone, and runs from the NetHelper server on its own
 * interval (services/checks/).
 *
 * Every check is a host and port; host null means "the device's address",
 * so the check follows a watched device whose IP moves. Type-specific
 * settings live in `params` (PARAM_DEFAULTS).
 *
 * Mirrored by frontend/src/models/checks.js (parity-tested).
 */

const CHECK_TYPES = {
  tcp: { label: 'TCP port', defaultPort: null },
  http: { label: 'Web page', defaultPort: 443 },
  tls: { label: 'TLS certificate', defaultPort: 443 },
  dns: { label: 'DNS server', defaultPort: 53 },
  banner: { label: 'Service greeting', defaultPort: 25 },
  ntp: { label: 'NTP server', defaultPort: 123 },
  radius: { label: 'RADIUS server', defaultPort: 1812 },
};
const CHECK_TYPE_IDS = Object.keys(CHECK_TYPES);

// up: answered as expected; degraded: answered, but slow or a warning
// (certificate expiring, NTP offset); down: failed failuresToDown times in a
// row; unknown: not run yet (or still under the threshold since it was
// created); paused: turned off.
const CHECK_STATUSES = ['up', 'degraded', 'down', 'unknown', 'paused'];

const CHECK_INTERVALS = [30, 60, 300, 900, 3600]; // seconds
const DEFAULT_INTERVAL = 60;
const MAX_TIMEOUT_SECONDS = 30;
const DEFAULT_TIMEOUT_SECONDS = 10;
const MAX_FAILURES_TO_DOWN = 5;
const DEFAULT_FAILURES_TO_DOWN = 2;

const DNS_RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'PTR', 'SOA', 'TXT'];
const HTTP_SCHEMES = ['https', 'http'];
// How a web page check signs in: not at all, HTTP Basic (user + password),
// a bearer token, or a custom header (name + value).
const HTTP_AUTH_TYPES = ['none', 'basic', 'bearer', 'header'];

// The one param per type that holds a secret: field-encrypted at rest
// (`enc:` prefix), returned as SECRET_MASK, kept on a masked save only while
// the check still goes to the same place (services/checks/check-secrets.js).
const SECRET_PARAMS = { http: 'authSecret', radius: 'secret' };
const SECRET_MASK = '***';

// Type settings and their defaults. Anything else in params is dropped.
const PARAM_DEFAULTS = {
  tcp: {},
  http: {
    scheme: 'https',
    path: '/',
    expectStatus: '200-399', // a range, a code, or a comma list of either
    keyword: '', // the body must contain this (case-sensitive), when set
    maxResponseMs: null, // slower than this = degraded
    followRedirects: false,
    ignoreTlsErrors: false, // a self-signed management page
    authType: 'none', // HTTP_AUTH_TYPES
    authUser: '', // basic: the user name
    authHeader: '', // header: its name (X-API-Key)
    authSecret: '', // basic: the password; bearer: the token; header: its value (SECRET_PARAMS)
  },
  tls: {
    serverName: '', // SNI and the name to match; blank = the host when it is a name
    warnDays: 21, // fewer days left = degraded (and the certificate alert)
    requireTrusted: false, // an untrusted chain (an internal CA) = down
  },
  dns: {
    name: '',
    recordType: 'A',
    expect: '', // an answer must contain this, when set
  },
  banner: {
    expect: '', // the greeting must contain this, when set
  },
  ntp: {
    maxOffsetMs: 1000, // a larger offset from this server's clock = degraded
  },
  // RFC 5997 Status-Server, signed with the shared secret NetHelper has as a
  // RADIUS client of the server (SECRET_PARAMS).
  radius: {
    secret: '',
  },
};

const CHECK_FAILED_RULE = 'check.failed';
const CERT_EXPIRING_RULE = 'check.cert-expiring';

// How long a failing check waits before its alert opens, per check
// (ServiceCheck.alertDelaySeconds; null = the rule's settle time).
const CHECK_ALERT_DELAYS = [0, 300, 900, 3600];

module.exports = {
  CHECK_TYPES,
  CHECK_TYPE_IDS,
  CHECK_STATUSES,
  CHECK_INTERVALS,
  DEFAULT_INTERVAL,
  MAX_TIMEOUT_SECONDS,
  DEFAULT_TIMEOUT_SECONDS,
  MAX_FAILURES_TO_DOWN,
  DEFAULT_FAILURES_TO_DOWN,
  DNS_RECORD_TYPES,
  HTTP_SCHEMES,
  HTTP_AUTH_TYPES,
  SECRET_PARAMS,
  SECRET_MASK,
  PARAM_DEFAULTS,
  CHECK_FAILED_RULE,
  CERT_EXPIRING_RULE,
  CHECK_ALERT_DELAYS,
};
