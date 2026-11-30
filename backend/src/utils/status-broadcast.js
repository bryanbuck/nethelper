/**
 * Device status changes for every open browser, without a broadcast per
 * device when many change together (a site going dark, a cloud outage).
 *
 * A lone change goes out at once as `device:status:update`, as it always
 * did. Changes that follow within BATCH_MS wait for the end of that window
 * and go out together as `device:status:updates` (`{ updates: [...] }`, each
 * entry the same object the single event carries, in the order they
 * happened), at most MAX_PER_EVENT per event. The frontend applies both
 * through one handler (services/websocket.service.js).
 *
 * Used by the ping monitor and the cloud status refresh. Never throws.
 */
const logger = require('./logger');

const BATCH_MS = 500;
const MAX_PER_EVENT = 500;

function socketEmit(event, payload) {
  // Lazy: the socket server isn't up in tests or CLI scripts.
  const { getIO } = require('../websocket/socket.handler');
  getIO().emit(event, payload);
}

class StatusBroadcaster {
  constructor({ emit = socketEmit, batchMs = BATCH_MS } = {}) {
    this.emit = emit;
    this.batchMs = batchMs;
    this.waiting = [];
    this.timer = null;
  }

  safeEmit(event, payload) {
    try {
      this.emit(event, payload);
    } catch (error) {
      logger.debug(`status broadcast: could not emit ${event}: ${error.message}`);
    }
  }

  openWindow() {
    this.timer = setTimeout(() => this.flush(), this.batchMs);
    this.timer.unref?.();
  }

  /** @param {object} update - one device's patch: deviceId, status, and the fields that changed */
  send(update) {
    if (this.timer) {
      this.waiting.push(update);
      return;
    }
    this.safeEmit('device:status:update', update);
    this.openWindow();
  }

  /** Send what is waiting now (the window's timer, and tests). */
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const updates = this.waiting;
    this.waiting = [];
    if (!updates.length) return 0;
    if (updates.length === 1) {
      this.safeEmit('device:status:update', updates[0]);
    } else {
      for (let i = 0; i < updates.length; i += MAX_PER_EVENT) {
        this.safeEmit('device:status:updates', { updates: updates.slice(i, i + MAX_PER_EVENT) });
      }
    }
    // Still busy: whatever comes next waits for the next window too.
    this.openWindow();
    return updates.length;
  }

  /** Drop what is waiting and close the window (shutdown, tests). */
  reset() {
    clearTimeout(this.timer);
    this.timer = null;
    this.waiting = [];
  }
}

const broadcaster = new StatusBroadcaster();
module.exports = broadcaster;
module.exports.StatusBroadcaster = StatusBroadcaster;
module.exports.BATCH_MS = BATCH_MS;
module.exports.MAX_PER_EVENT = MAX_PER_EVENT;
