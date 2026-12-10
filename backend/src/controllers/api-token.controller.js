const apiTokens = require('../services/api-token.service');

// Self-service handlers act on the signed-in user's own tokens; an admin may
// also revoke anyone's (the service decides).
module.exports = {
  async list(req, res, next) {
    try {
      res.json({ success: true, data: await apiTokens.listOwn(req.user.id) });
    } catch (error) {
      next(error);
    }
  },

  async listAll(req, res, next) {
    try {
      res.json({ success: true, data: await apiTokens.listAll() });
    } catch (error) {
      next(error);
    }
  },

  // The token itself is in this reply and nowhere else, ever.
  async create(req, res, next) {
    try {
      const { token, apiToken } = await apiTokens.create(req.user, req.body, req);
      res.status(201).set('Cache-Control', 'no-store').json({ success: true, data: { ...apiToken, token } });
    } catch (error) {
      next(error);
    }
  },

  async setDataClasses(req, res, next) {
    try {
      const data = await apiTokens.setDataClasses(req.user, req.params.id, req.body.dataClasses, req);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async revoke(req, res, next) {
    try {
      await apiTokens.revoke(req.user, req.params.id, req);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  },
};
