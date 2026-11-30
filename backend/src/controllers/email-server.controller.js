const emailServer = require('../services/email-server.service');

// Settings → Notifications → Email server (routes/settings.routes.js, admin only).
// `settings` in a verify/test body checks the card's unsaved fields.
const emailServerController = {
  async get(req, res, next) {
    try {
      res.json({ success: true, data: await emailServer.get() });
    } catch (error) {
      next(error);
    }
  },

  async save(req, res, next) {
    try {
      res.json({ success: true, data: await emailServer.save(req.body || {}, req.user?.id) });
    } catch (error) {
      next(error);
    }
  },

  async remove(req, res, next) {
    try {
      res.json({ success: true, data: await emailServer.remove() });
    } catch (error) {
      next(error);
    }
  },

  /** Connect and log in without sending; `data.ok` says whether it worked. */
  async verify(req, res, next) {
    try {
      res.json({ success: true, data: await emailServer.verify(req.body?.settings) });
    } catch (error) {
      next(error);
    }
  },

  /** Send one test message to `to`; `data.ok` says whether it was accepted. */
  async test(req, res, next) {
    try {
      res.json({ success: true, data: await emailServer.sendTest(req.body?.to, req.body?.settings) });
    } catch (error) {
      next(error);
    }
  },
};

module.exports = emailServerController;
