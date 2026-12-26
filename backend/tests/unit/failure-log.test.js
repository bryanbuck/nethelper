jest.mock('../../src/utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() }));
const logger = require('../../src/utils/logger');
const { createFailureLog } = require('../../src/utils/failure-log');

test('a failure is logged when it starts, when its kind changes and when it is over', () => {
  const log = createFailureLog('topology');
  log.failed('d1', 'collecting sw1', 'connect EHOSTUNREACH 10.0.0.1:443');
  log.failed('d1', 'collecting sw1', 'connect EHOSTUNREACH 10.0.0.1:443 - Local (0.0.0.0:0)');
  expect(logger.warn).toHaveBeenCalledTimes(1);
  expect(logger.debug).toHaveBeenCalledTimes(1);
  log.failed('d2', 'collecting sw2', 'connect EHOSTUNREACH 10.0.0.2:443');
  log.failed('d1', 'collecting sw1', 'Login refused');
  expect(logger.warn).toHaveBeenCalledTimes(3);
  log.ok('d1', 'collecting sw1');
  log.ok('d1', 'collecting sw1');
  expect(logger.info.mock.calls).toEqual([['topology: collecting sw1 works again after 3 failed tries']]);
  log.failed('d1', 'collecting sw1', 'Login refused');
  expect(logger.warn).toHaveBeenCalledTimes(4);
});
