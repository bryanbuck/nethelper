const systemStatusService = require('../services/system-status.service');
const updateCheckService = require('../services/update-check.service');
const systemRollup = require('../services/system-rollup.service');

class SystemController {
  async status(req, res, next) {
    try {
      res.json({ success: true, data: await systemStatusService.snapshot() });
    } catch (error) {
      next(error);
    }
  }

  /** Hourly trend of one cloud integration's API calls or one job's runs (system-rollup.service.js). */
  async history(req, res, next) {
    try {
      const { kind, key, range } = req.query;
      res.json({ success: true, data: await systemRollup.history({ kind, key, range }) });
    } catch (error) {
      if (error instanceof systemRollup.SystemRollupError) {
        res.status(400).json({ success: false, error: error.message });
        return;
      }
      next(error);
    }
  }

  /** The last update check's answer (no request to GitHub). */
  update(req, res) {
    res.json({ success: true, data: updateCheckService.status() });
  }

  /** Check for a newer release now (at most once a minute). */
  async checkUpdate(req, res, next) {
    try {
      res.json({ success: true, data: await updateCheckService.check() });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new SystemController();
