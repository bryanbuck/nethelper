/** Reports, and their one setting (Settings -> Data collection -> Reports). */
const reports = require('../services/reports');
const reportConfig = require('../services/reports/report-config.service');

const answer = (work, KnownError) => async (req, res, next) => {
  try {
    res.json({ success: true, data: await work(req) });
  } catch (error) {
    if (error instanceof KnownError) return res.status(error.statusCode).json({ success: false, error: error.message });
    return next(error);
  }
};

module.exports = {
  list: answer(() => reports.list(), reports.ReportError),
  run: answer((req) => reports.run(req.params.id, req.query), reports.ReportError),
  statusDays: answer((req) => reports.statusByDay(req.query), reports.ReportError),
  getConfig: answer(() => reportConfig.get(), reportConfig.ReportConfigError),
  saveConfig: answer((req) => reportConfig.update(req.body || {}, req.user, req), reportConfig.ReportConfigError),
};
