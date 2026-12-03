/**
 * Logging defaults: stdout only unless LOG_FILES=true (journald or Docker
 * rotates), and the service logger ranks every winston level.
 */
const { fileTransports } = require('../../src/utils/log-transports');

describe('fileTransports', () => {
  const saved = process.env.LOG_FILES;
  afterEach(() => {
    if (saved === undefined) delete process.env.LOG_FILES;
    else process.env.LOG_FILES = saved;
  });

  it('writes no files by default', () => {
    delete process.env.LOG_FILES;
    expect(fileTransports()).toEqual([]);
  });

  it('writes no files for LOG_FILES=false', () => {
    process.env.LOG_FILES = 'false';
    expect(fileTransports()).toEqual([]);
  });

  it('writes an error and a combined file for LOG_FILES=true', () => {
    process.env.LOG_FILES = 'true';
    const fs = require('fs');
    const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'nh-logs-'));
    process.env.LOG_DIR = dir;
    const transports = fileTransports('test-');
    expect(transports.map((t) => t.filename)).toEqual(['test-error.log', 'test-combined.log']);
    transports.forEach((t) => t.close?.());
    delete process.env.LOG_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('service logger levels', () => {
  const { ServiceDebugLogger } = require('../../src/utils/debug-logger');
  const debugLog = new ServiceDebugLogger();

  it.each([
    ['info', ['error', 'warn', 'info'], ['debug']],
    ['http', ['error', 'warn', 'info'], ['debug']],
    ['verbose', ['info'], ['debug']],
    ['debug', ['info', 'debug'], []],
    ['silly', ['debug'], []],
    ['warn', ['error', 'warn'], ['info', 'debug']],
  ])('LOG_LEVEL=%s', (configured, shown, hidden) => {
    debugLog.globalLogLevel = configured;
    shown.forEach((level) => expect(debugLog.shouldLog(undefined, level)).toBe(true));
    hidden.forEach((level) => expect(debugLog.shouldLog(undefined, level)).toBe(false));
  });

  it('treats an unknown level as info rather than silencing everything', () => {
    debugLog.globalLogLevel = 'loud';
    expect(debugLog.shouldLog(undefined, 'info')).toBe(true);
    expect(debugLog.shouldLog(undefined, 'debug')).toBe(false);
  });
});
