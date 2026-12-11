/**
 * The Ask panel (ROADMAP item 25 phase 4c, services/ai/ask.service.js).
 * Every role may reach these routes; Settings → AI `askMinRole` decides who
 * may ask (403 otherwise), and a user sees and stops only their own
 * questions. The answer arrives over the user's socket (`ai:ask:progress`,
 * `ai:ask:done`) or GET /ask/:id.
 */
const express = require('express');
const { body, param, validationResult } = require('express-validator');
const { authenticate } = require('../middleware/auth.middleware');
const { AI_ASK } = require('../constants/ai');
const ask = require('../services/ai/ask.service');

const router = express.Router();
router.use(authenticate);

function invalid(req, res) {
  const errors = validationResult(req);
  if (errors.isEmpty()) return false;
  res.status(400).json({ success: false, errors: errors.array() });
  return true;
}

function fail(res, next, error) {
  if (error instanceof ask.AskError) return res.status(error.status).json({ success: false, error: error.message, code: error.code });
  return next(error);
}

// Whether the signed-in user may ask: { available, reason?, minRole?, limits? }
router.get('/ask', async (req, res, next) => {
  try {
    res.json({ success: true, data: await ask.availability(req.user) });
  } catch (error) {
    fail(res, next, error);
  }
});

// Start answering a question (202); the answer follows over the socket.
router.post('/ask', [
  body('question').isString().trim().isLength({ min: 1, max: AI_ASK.MAX_QUESTION_CHARS }),
  body('history').optional().isArray({ max: AI_ASK.MAX_HISTORY * 2 }),
  body('deviceId').optional({ nullable: true }).isUUID(),
], async (req, res, next) => {
  if (invalid(req, res)) return;
  try {
    const entry = await ask.start(req.user, req.body);
    res.status(202).json({ success: true, data: entry });
  } catch (error) {
    fail(res, next, error);
  }
});

router.get('/ask/:id', [param('id').isUUID()], (req, res, next) => {
  if (invalid(req, res)) return;
  try {
    res.json({ success: true, data: ask.get(req.user, req.params.id) });
  } catch (error) {
    fail(res, next, error);
  }
});

// Stop the user's own running question.
router.delete('/ask/:id', [param('id').isUUID()], (req, res, next) => {
  if (invalid(req, res)) return;
  try {
    res.json({ success: true, data: ask.cancel(req.user, req.params.id) });
  } catch (error) {
    fail(res, next, error);
  }
});

module.exports = router;
