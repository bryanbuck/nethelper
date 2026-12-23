const aiConfig = require('../services/ai/ai-config.service');
const usage = require('../services/ai/usage');

// Settings → AI (routes/settings.routes.js, admin only): the LLM provider
// automation AI steps call, its limits, and what it has spent.
const aiSettingsController = {
  async get(req, res, next) {
    try {
      res.json({ success: true, data: await aiConfig.get() });
    } catch (error) {
      next(error);
    }
  },

  async save(req, res, next) {
    try {
      res.json({ success: true, data: await aiConfig.save(req.body || {}, req.user?.id) });
    } catch (error) {
      next(error);
    }
  },

  async remove(req, res, next) {
    try {
      res.json({ success: true, data: await aiConfig.remove() });
    } catch (error) {
      next(error);
    }
  },

  /** One small model call with the saved settings, or the card's unsaved ones (`settings`); `data.ok` says whether it worked. */
  async test(req, res, next) {
    try {
      res.json({ success: true, data: await aiConfig.test(req.body?.settings, req.user?.id) });
    } catch (error) {
      next(error);
    }
  },

  /** Tokens today and this month, the budgets, who spent the most, the hourly cap and the last error. */
  async usage(req, res, next) {
    try {
      const [stats, spenders] = await Promise.all([usage.stats(await aiConfig.current()), usage.spenders()]);
      res.json({ success: true, data: { ...stats, ...spenders } });
    } catch (error) {
      next(error);
    }
  },
};

module.exports = aiSettingsController;
