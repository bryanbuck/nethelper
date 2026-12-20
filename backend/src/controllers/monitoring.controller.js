/**
 * Settings -> Monitoring (ROADMAP item 27): metrics export on/off and the
 * device page's "Open in" links. Every role reads it; admins change it.
 */
const monitoringConfig = require('../services/metrics/monitoring-config.service');

const { MonitoringConfigError } = monitoringConfig;

module.exports = {
  async get(req, res, next) {
    try {
      res.json({ success: true, data: await monitoringConfig.get() });
    } catch (error) {
      next(error);
    }
  },

  async save(req, res, next) {
    try {
      res.json({ success: true, data: await monitoringConfig.update(req.body || {}, req.user, req) });
    } catch (error) {
      if (error instanceof MonitoringConfigError) return res.status(error.statusCode).json({ success: false, error: error.message });
      return next(error);
    }
  },
};
