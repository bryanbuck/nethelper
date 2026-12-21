/**
 * controllers/system.controller history(): the System Status trend route
 * passes the query to system-rollup.service.js and turns its validation
 * errors into a 400.
 */
jest.mock('../../src/services/system-status.service', () => ({}));
jest.mock('../../src/services/update-check.service', () => ({}));
jest.mock('../../src/services/system-rollup.service', () => {
  class SystemRollupError extends Error {}
  return { history: jest.fn(), SystemRollupError };
});

const systemRollup = require('../../src/services/system-rollup.service');
const controller = require('../../src/controllers/system.controller');

const res = () => {
  const r = {};
  r.status = jest.fn(() => r);
  r.json = jest.fn(() => r);
  return r;
};

beforeEach(() => jest.clearAllMocks());

it('returns the trend for the kind, key and range asked for', async () => {
  systemRollup.history.mockResolvedValue({ points: [] });
  const r = res();
  await controller.history({ query: { kind: 'job', key: 'topology', range: '7d', extra: 'x' } }, r, jest.fn());
  expect(systemRollup.history).toHaveBeenCalledWith({ kind: 'job', key: 'topology', range: '7d' });
  expect(r.json).toHaveBeenCalledWith({ success: true, data: { points: [] } });
});

it('answers 400 for a bad query and passes other errors on', async () => {
  systemRollup.history.mockRejectedValueOnce(new systemRollup.SystemRollupError('kind must be one of cloud, job'));
  const r = res();
  await controller.history({ query: { kind: 'disk' } }, r, jest.fn());
  expect(r.status).toHaveBeenCalledWith(400);
  expect(r.json).toHaveBeenCalledWith({ success: false, error: 'kind must be one of cloud, job' });

  const boom = new Error('db down');
  systemRollup.history.mockRejectedValueOnce(boom);
  const next = jest.fn();
  await controller.history({ query: { kind: 'job', key: 'x' } }, res(), next);
  expect(next).toHaveBeenCalledWith(boom);
});
