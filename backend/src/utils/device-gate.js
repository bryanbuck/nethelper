/**
 * At most a few direct sessions to one device at a time.
 *
 * Topology, Port Identity, config backups and the pollers run on their own
 * queues and know nothing of each other, and a switch takes few logins
 * (AOS-CX: 6 sessions per user; an old IOS switch has a handful of vty
 * lines). Each short-lived session (AOS-CX REST login..logout, a NETCONF
 * session, an SSH command run) passes through here, keyed by device; the
 * live monitor's long-lived session does not.
 *
 * A guard, not a lock: a caller that has waited `maxWaitMs` goes ahead anyway
 * (and says so), so a session that never returns can't park every later read
 * of that device. In memory, single instance.
 */
const logger = require('./logger');

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

class DeviceGate {
  constructor({ limit, maxWaitMs } = {}) {
    this.limit = limit ?? num(process.env.DEVICE_SESSION_LIMIT, 2);
    this.maxWaitMs = maxWaitMs ?? num(process.env.DEVICE_SESSION_MAX_WAIT_MS, 120000);
    // key -> { active, waiters: [fn] }
    this.gates = new Map();
    this.waited = 0;
    this.forced = 0;
    // deviceId -> { at, success }: when a session's outcome was last stored on the device.
    this.recorded = new Map();
    this.recordIntervalMs = num(process.env.DEVICE_API_STATUS_MIN_INTERVAL_MS, 60000);
  }

  /**
   * Store a session's outcome as the device's API status (Device.api*), so the
   * Devices table shows when the API was last used, not only last tested.
   * At most one write per device per recordIntervalMs, unless the outcome
   * changed. Fire-and-forget; never throws.
   */
  record(device, success, error, elapsedMs) {
    const id = device?.id;
    if (!id) return;
    const now = Date.now();
    const last = this.recorded.get(id);
    if (last && last.success === success && now - last.at < this.recordIntervalMs) return;
    if (this.recorded.size > 5000) this.recorded.clear();
    this.recorded.set(id, { at: now, success });
    try {
      const { recordDeviceTest } = require('../services/connection-test.service');
      // A whole session (a backup, say) is not a latency: keep the response time to short ones.
      const result = { success, message: error?.message, responseTime: elapsedMs < 10000 ? elapsedMs : null };
      Promise.resolve(recordDeviceTest(id, result)).catch(() => {});
    } catch (e) {
      logger.debug(`device-gate: could not record API status: ${e.message}`);
    }
  }

  keyFor(device) {
    return device?.id || device?.ipAddress || null;
  }

  async acquire(key) {
    let gate = this.gates.get(key);
    if (!gate) {
      gate = { active: 0, waiters: [] };
      this.gates.set(key, gate);
    }
    if (gate.active < this.limit) {
      gate.active += 1;
      return;
    }
    this.waited += 1;
    await new Promise((resolve) => {
      let timer = null;
      // Called by release(), which hands its slot over (active is unchanged).
      const waiter = () => {
        clearTimeout(timer);
        resolve();
      };
      timer = setTimeout(() => {
        const at = gate.waiters.indexOf(waiter);
        if (at >= 0) gate.waiters.splice(at, 1);
        gate.active += 1;
        this.forced += 1;
        logger.warn(`device-gate: waited ${this.maxWaitMs} ms for a session slot on ${key}; going ahead`);
        resolve();
      }, this.maxWaitMs);
      timer.unref?.();
      gate.waiters.push(waiter);
    });
  }

  release(key) {
    const gate = this.gates.get(key);
    if (!gate) return;
    // Over the limit (a waiter went ahead after maxWaitMs): shrink back
    // rather than hand the slot on, or the extra session would last as long
    // as callers keep queuing.
    if (gate.active > this.limit) {
      gate.active -= 1;
      return;
    }
    const next = gate.waiters.shift();
    if (next) {
      next();
      return;
    }
    gate.active -= 1;
    if (gate.active <= 0) this.gates.delete(key);
  }

  /** Run fn holding one of the device's session slots. No key (no id or IP): not gated. Records the outcome as the device's API status unless `record: false` (a caller that stores its own result). */
  async run(device, fn, { record = true } = {}) {
    const key = this.keyFor(device);
    if (!key) return fn();
    await this.acquire(key);
    const started = Date.now();
    try {
      const result = await fn();
      if (record) this.record(device, true, null, Date.now() - started);
      return result;
    } catch (error) {
      if (record) this.record(device, false, error, Date.now() - started);
      throw error;
    } finally {
      this.release(key);
    }
  }

  stats() {
    let active = 0;
    let waiting = 0;
    for (const gate of this.gates.values()) {
      active += gate.active;
      waiting += gate.waiters.length;
    }
    return { limit: this.limit, devices: this.gates.size, active, waiting, waited: this.waited, forced: this.forced };
  }
}

const gate = new DeviceGate();
module.exports = gate;
module.exports.DeviceGate = DeviceGate;
