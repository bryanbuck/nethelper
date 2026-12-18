const checkService = require('../services/checks/check.service');

const { CheckError } = checkService;

function handle(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof CheckError) return res.status(error.statusCode).json({ success: false, error: error.message });
      return next(error);
    }
    return undefined;
  };
}

module.exports = {
  list: handle(async (req, res) => {
    const { checks, summary } = await checkService.list({
      deviceId: req.query.deviceId, status: req.query.status, type: req.query.type, q: req.query.q,
    });
    res.json({ success: true, data: checks, summary });
  }),
  get: handle(async (req, res) => {
    res.json({ success: true, data: await checkService.get(req.params.checkId) });
  }),
  create: handle(async (req, res) => {
    res.status(201).json({ success: true, data: await checkService.create(req.body, req.user) });
  }),
  update: handle(async (req, res) => {
    res.json({ success: true, data: await checkService.update(req.params.checkId, req.body) });
  }),
  remove: handle(async (req, res) => {
    res.json({ success: true, data: await checkService.remove(req.params.checkId) });
  }),
  test: handle(async (req, res) => {
    res.json({ success: true, data: await checkService.test(req.body) });
  }),
  run: handle(async (req, res) => {
    res.json({ success: true, data: await checkService.runNow(req.params.checkId) });
  }),
};
