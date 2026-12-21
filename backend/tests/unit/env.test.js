const { validateEnv, LOG_AREAS } = require('../../src/config/env');
const { Services } = require('../../src/utils/debug-logger');

const STRONG = {
  DATABASE_URL: 'postgresql://u:p@db/nethelper',
  JWT_SECRET: 'a'.repeat(40),
  JWT_REFRESH_SECRET: 'b'.repeat(40),
  ENCRYPTION_KEY: 'c'.repeat(40),
};

describe('config/env validateEnv', () => {
  test('accepts a complete config and writes defaults back', () => {
    const env = { ...STRONG, NODE_ENV: 'production' };
    expect(validateEnv(env)).toEqual([]);
    expect(env.PORT).toBe('3000');
    expect(env.JWT_EXPIRES_IN).toBe('1h');
    expect(env.AUTH_RATE_LIMIT_MAX).toBe('10');
  });

  test.each(['DATABASE_URL', 'JWT_SECRET', 'JWT_REFRESH_SECRET', 'ENCRYPTION_KEY'])(
    'missing %s is fatal even in development',
    (key) => {
      const env = { ...STRONG, NODE_ENV: 'development' };
      delete env[key];
      expect(() => validateEnv(env)).toThrow(key);
    }
  );

  test.each([
    ['a placeholder secret', { JWT_SECRET: 'your-super-secret-jwt-key' }, /placeholder/],
    ['the legacy default encryption key', { ENCRYPTION_KEY: 'default-key-change-this-in-production-for-security' }, /placeholder/],
    ['a short secret', { ENCRYPTION_KEY: 'short' }, /shorter than 32/],
    ['identical JWT secrets', { JWT_REFRESH_SECRET: 'a'.repeat(40) }, /must be different/],
  ])('%s is fatal in production and a warning in development', (_label, override, pattern) => {
    expect(() => validateEnv({ ...STRONG, ...override, NODE_ENV: 'production' })).toThrow(pattern);
    const warnings = validateEnv({ ...STRONG, ...override, NODE_ENV: 'development' });
    expect(warnings.join('\n')).toMatch(pattern);
  });

  test('rejects an unknown NODE_ENV', () => {
    expect(() => validateEnv({ ...STRONG, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  test('validates the ping, SSH/NETCONF, discovery and git settings with the code defaults', () => {
    const env = { ...STRONG };
    validateEnv(env);
    expect(env).toMatchObject({
      PING_MONITOR_ENABLED: 'true', PING_MONITOR_INTERVAL: '60000', PING_MONITOR_TIMEOUT: '2',
      PING_MONITOR_BATCH_SIZE: '20', PING_MONITOR_FAILURE_THRESHOLD: '3',
      SSH_PORT: '22', NETCONF_PORT: '830', SSH_CONNECT_TIMEOUT: '15000', SSH_COMMAND_TIMEOUT: '45000',
      DISCOVERY_SCAN_TIMEOUT: '300000', BACKUP_GIT_TIMEOUT_MS: '60000',
      SERVICE_LOG_LEVELS: '', DEBUG_SERVICES: '',
    });
    expect(env.ARUBA_CENTRAL_BASE_URL).toBeUndefined();
  });

  test.each([
    ['PING_MONITOR_TIMEOUT', '2000'], // milliseconds by mistake: the timeout is in seconds
    ['PING_MONITOR_ENABLED', 'yes'],
    ['PING_MONITOR_INTERVAL', '60s'],
    ['PING_MONITOR_BATCH_SIZE', '0'],
    ['SSH_PORT', '70000'],
    ['NETCONF_PORT', 'netconf'],
    ['SSH_COMMAND_TIMEOUT', '45'],
    ['DISCOVERY_SCAN_TIMEOUT', 'abc'],
    ['BACKUP_GIT_TIMEOUT_MS', '-1'],
    ['DEBUG_SERVICES', 'AUTH,CENTRAL'],
    ['SERVICE_LOG_LEVELS', 'AUTH:loud'],
    ['SERVICE_LOG_LEVELS', 'AUTH'],
    ['ARUBA_CENTRAL_BASE_URL', 'us1.api.central.arubanetworks.com'],
  ])('a bad %s (%s) stops startup, naming it', (key, value) => {
    expect(() => validateEnv({ ...STRONG, [key]: value })).toThrow(key);
  });

  test('accepts log areas and levels in any case', () => {
    expect(() => validateEnv({ ...STRONG, DEBUG_SERVICES: 'auth, Device', SERVICE_LOG_LEVELS: 'aruba_central:DEBUG,AUTH:warn' })).not.toThrow();
  });

  test('the log areas match debug-logger.js', () => {
    expect([...LOG_AREAS].sort()).toEqual(Object.values(Services).sort());
  });
});
