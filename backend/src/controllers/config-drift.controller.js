const configDriftService = require('../services/config-drift.service');

const handle = (fn) => async (req, res, next) => {
  try {
    res.json({ success: true, ...(await fn(req)) });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  list: handle(async () => ({ data: await configDriftService.list() })),
  get: handle(async (req) => ({ data: await configDriftService.get(req.params.deviceId) })),
  diff: handle(async (req) => ({ data: await configDriftService.diff(req.params.deviceId) })),
  // The answer is the device's new state: accepting an older backup can leave it drifted.
  accept: handle(async (req) => {
    const { deviceId } = await configDriftService.accept({ backupId: req.body.backupId, note: req.body.note, user: req.user, req });
    return { data: await configDriftService.get(deviceId) };
  }),
  acceptMany: handle(async (req) => ({
    data: await configDriftService.acceptMany({ backupIds: req.body.backupIds, note: req.body.note, user: req.user, req }),
  })),
  remove: handle(async (req) => {
    await configDriftService.remove({ deviceId: req.params.deviceId, user: req.user, req });
    return { data: await configDriftService.get(req.params.deviceId) };
  }),
};
