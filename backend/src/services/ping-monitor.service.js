const ping = require('ping');
const { getPrisma } = require('../config/database');
const logger = require('../utils/logger');
const alertService = require('./alert.service');
const { isNetworkGear } = require('../utils/device-platform');
const { WATCHED_OFFLINE_RULE } = require('../constants/watched-devices');
const deviceEvents = require('./device-events.service');
const { effectiveStatus } = require('../utils/device-status');
const { createSweepPlan, GAP_MS } = require('./ping-sweep-plan');
const sweepStats = require('./ping-sweep-stats');
const runStats = require('./run-stats');
const pingRollup = require('./ping-rollup.service');
const ownNetwork = require('./own-network.service');

// One subject for the monitor's own alerts (ping.sweep-overrun, ping.capacity).
const MONITOR_SUBJECT = 'ping-monitor';
// The sweep's name in run-stats.js (the "has it stopped?" check).
const RUN_STATS_JOB = 'ping-sweep';
const seconds = (ms) => `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;

// Could be what answers its address: directly managed, or its cloud sees it.
const canAnswer = (d) => d.managementMode !== 'cloud' || d.cloudStatus === 'online';

/**
 * Split a sweep's devices into those to ping and those that step aside
 * because another device holds their address. A cloud-managed device its
 * cloud reports offline, sharing its IP with a device that can be answering
 * (directly managed, or its cloud reports it online), isn't pinged: the reply
 * belongs to the other one (a cloud keeps an offline device's last IP after
 * another device took it). Its ping result is cleared instead, so its status
 * is the cloud's `offline` rather than `warning`. Any other shared address
 * (every holder offline, or plain duplicates) is pinged for each device as
 * before.
 * @returns {{ toPing: Object[], stepAside: Array<{ device: Object, answeredBy: Object }> }}
 */
function splitSharedAddresses(devices) {
  const byIp = new Map();
  for (const d of devices) byIp.set(d.ipAddress, [...(byIp.get(d.ipAddress) || []), d]);
  const toPing = [];
  const stepAside = [];
  for (const group of byIp.values()) {
    const answering = group.find((d) => d.managementMode === 'cloud' && d.cloudStatus === 'online')
      || group.find(canAnswer);
    for (const d of group) {
      if (answering && d.managementMode === 'cloud' && d.cloudStatus === 'offline') {
        stepAside.push({ device: d, answeredBy: { id: answering.id, name: answering.name } });
      } else {
        toPing.push(d);
      }
    }
  }
  return { toPing, stepAside };
}

class PingMonitorService {
  constructor() {
    this.config = {
      // Seconds to wait for one reply. A device on the LAN answers in
      // milliseconds and one across a WAN well under a second.
      timeout: parseInt(process.env.PING_MONITOR_TIMEOUT) || 2,
      // Extra attempts within a sweep before a check counts as missed. A device
      // already offline gets none: it only has to answer once to come back.
      retries: 2,
      interval: parseInt(process.env.PING_MONITOR_INTERVAL) || 60000, // 60 seconds
      // Devices pinged at once (the name is from when sweeps ran in batches).
      concurrency: parseInt(process.env.PING_MONITOR_BATCH_SIZE) || 20,
      failureThreshold: parseInt(process.env.PING_MONITOR_FAILURE_THRESHOLD) || 3, // consecutive failures before marking offline
      // A sweep that can't finish inside its interval loosens its own rules
      // (fewer attempts, a shorter timeout, then more pings at once up to
      // maxConcurrency): ping-sweep-plan.js.
      adaptive: process.env.PING_MONITOR_ADAPTIVE !== 'false',
    };
    this.config.maxConcurrency = Math.max(
      this.config.concurrency,
      parseInt(process.env.PING_MONITOR_MAX_CONCURRENCY) || this.config.concurrency * 2,
    );
    // One record per sweep, 24 hours, in memory (single instance).
    this.history = new sweepStats.SweepHistory();
    this.running = null;
    this.lastMissRate = 0;
    this.lastScheduledStart = null;
    this.lastFastAt = null;
    // Sweeps are scheduled only by the Bull repeatable job (jobs/ping-monitor.job.js).
    // A second scheduler here once pinged every device twice a minute, with the
    // two sweeps sharing these stats and both counting consecutive failures.
    this.lastCheckStats = {
      total: 0,
      successful: 0,
      failed: 0,
      timestamp: null,
    };
  }

  /**
   * Ping a single device
   * @param {string} ipAddress - Device IP address
   * @param {number} [timeout] - seconds to wait for the reply (default: the configured timeout)
   * @returns {Promise<{alive: boolean, time: number|null}>}
   */
  async pingDevice(ipAddress, timeout = this.config.timeout) {
    try {
      const config = {
        timeout,
        extra: ['-c', '1'], // Send only 1 packet
      };

      const result = await ping.promise.probe(ipAddress, config);

      return {
        alive: result.alive,
        time: result.alive && result.time !== 'unknown' ? Math.round(parseFloat(result.time)) : null,
      };
    } catch (error) {
      logger.error(`Error pinging device ${ipAddress}:`, error);
      return {
        alive: false,
        time: null,
      };
    }
  }

  /**
   * Ping device with retries
   * @param {string} ipAddress - Device IP address
   * @param {Object} [options]
   * @param {number} [options.attempts] - pings to send before giving up (default: 1 + retries)
   * @param {() => { attempts: number, gapMs: number, timeout: number }} [options.rules] -
   *   the sweep's rules right now, asked again before every ping, so a device
   *   already being pinged gives up sooner once the sweep tightens them.
   *   `attempts` stays the most this device gets.
   * @param {(alive: boolean) => void} [options.onFirst] - told the first ping's result
   * @returns {Promise<{alive: boolean, time: number|null}>}
   */
  async pingDeviceWithRetries(ipAddress, { attempts = this.config.retries + 1, rules, onFirst } = {}) {
    const current = () => (rules ? rules() : { attempts, gapMs: GAP_MS, timeout: this.config.timeout });
    let lastResult = { alive: false, time: null };

    for (let attempt = 1; ; attempt++) {
      lastResult = await this.pingDevice(ipAddress, current().timeout);
      if (attempt === 1 && onFirst) onFirst(lastResult.alive);

      if (lastResult.alive) {
        return lastResult;
      }

      const now = current();
      if (attempt >= Math.min(attempts, now.attempts)) break;
      if (now.gapMs) await new Promise(resolve => setTimeout(resolve, now.gapMs));
    }

    return lastResult;
  }

  /**
   * Check all devices that need monitoring
   * @param {Object} [options]
   * @param {boolean} [options.manual] - started by a user, not the schedule
   *   (its start time says nothing about the schedule running late)
   * @returns {Promise<void>}
   */
  async checkAllDevices({ manual = false } = {}) {
    const prisma = getPrisma();

    try {
      // Every device with an IP address, plus those that lost theirs and still
      // hold a ping result (cleared below).
      const rows = await prisma.device.findMany({
        where: { OR: [{ ipAddress: { not: null } }, { pingStatus: { not: null } }] },
        select: {
          id: true,
          name: true,
          ipAddress: true,
          consecutiveFailures: true,
          pingStatus: true,
          // The cloud's view, so a device it reports online reads as "unreachable from here"
          managementMode: true,
          cloudStatus: true,
          cloudIntegration: { select: { name: true } },
          // A watched device (type endpoint) alerts under its own rule, and only when asked to
          type: true,
          alertWhenOffline: true,
          alertDelaySeconds: true,
          pingEnabled: true,
          // Set while a service check decides a watched device's status: ping is context then
          checkStatus: true,
        },
      });

      // Normally cleared when the address is removed (device.service updateDevice);
      // this catches a sweep that was pinging the old address meanwhile.
      for (const device of rows.filter((d) => !d.ipAddress)) {
        await this.clearNoAddress(device).catch((error) => {
          logger.error(`Error clearing the ping result of ${device.name}:`, error);
        });
      }
      const devices = rows.filter((d) => d.ipAddress);

      if (devices.length === 0) {
        logger.debug('No devices with IP addresses found for ping monitoring');
        // Still a finished run: an install with nothing to ping hasn't stalled (job.stalled).
        runStats.record(RUN_STATS_JOB, { startedAt: Date.now(), durationMs: 0, manual, items: 0 });
        return;
      }

      // Network gear whose ping is turned off (Device.pingEnabled) is left out
      // and cleared once, like a device another one holds the address of. It
      // takes no part in the shared-address check either: it answers nothing here.
      const turnedOff = devices.filter((d) => d.pingEnabled === false && isNetworkGear(d));
      for (const device of turnedOff) {
        await this.stopPinging(device).catch((error) => {
          logger.error(`Error clearing the ping result of ${device.name}:`, error);
        });
      }
      const { toPing, stepAside } = splitSharedAddresses(turnedOff.length ? devices.filter((d) => !turnedOff.includes(d)) : devices);
      for (const { device, answeredBy } of stepAside) {
        await this.stepAside(device, answeredBy).catch((error) => {
          logger.error(`Error clearing the ping result of ${device.name}:`, error);
        });
      }

      const skipped = [
        stepAside.length && `${stepAside.length} not pinged: another device holds their address`,
        turnedOff.length && `${turnedOff.length} with ping turned off`,
      ].filter(Boolean);
      logger.debug(`Starting ping check for ${toPing.length} devices${skipped.length ? ` (${skipped.join('; ')})` : ''}`);

      // Reset stats
      const startedAt = new Date();
      this.lastCheckStats = {
        total: toPing.length,
        successful: 0,
        failed: 0,
        notPinged: stepAside.length + turnedOff.length,
        timestamp: startedAt,
      };

      // Without a network of its own NetHelper learns nothing about any device
      // (own-network.service.js): nobody is pinged, counted or marked offline.
      const paused = () => this.pauseSweep({ startedAt, manual, notPinged: devices.length });
      if (await ownNetwork.check(toPing.map((d) => d.ipAddress))) {
        paused();
        return;
      }

      // The rules for this sweep, tightened while it runs if the devices left
      // won't fit in the time left (ping-sweep-plan.js).
      const plan = createSweepPlan({ config: this.config, devices: toPing, priorMissRate: this.lastMissRate });
      const queue = plan.order;
      const knownOffline = queue.filter((d) => d.pingStatus === 'offline').length;
      this.running = { startedAt: startedAt.toISOString(), total: queue.length, done: 0, mode: plan.mode() };
      let logged = 0;
      const rules = () => {
        const level = plan.level();
        for (const change of plan.changes().slice(logged)) {
          logger.warn(`Ping sweep switched to the ${change.level} rules after ${seconds(change.afterMs)}: ${change.remaining} of ${queue.length} devices left, ${Math.round(change.missRate * 100)}% not answering`);
        }
        logged = plan.changes().length;
        this.running.mode = level.name;
        return level;
      };

      // A pool, not batches: each worker takes the next device as soon as its
      // own finishes, so one that doesn't answer holds up one slot, not 20.
      let next = 0;
      let lost = false;
      const workers = [];
      const worker = async () => {
        while (!lost && next < queue.length) {
          const device = queue[next];
          next += 1;
          try {
            const result = await this.pingDeviceWithRetries(device.ipAddress, {
              attempts: device.pingStatus === 'offline' ? 1 : this.config.retries + 1,
              rules,
              onFirst: (alive) => plan.firstResult(device, alive),
            });
            plan.finished(device);
            // The network went during the sweep: this silence isn't the device's.
            if (!result.alive && (lost || await ownNetwork.recheck())) {
              lost = true;
              return;
            }
            const status = await this.updateDeviceStatus(device.id, device.name, result.alive, result.time, device.consecutiveFailures, device.pingStatus, device);
            // The hourly history (ping-rollup.service.js): in memory, written every few minutes.
            pingRollup.record(device.id, { alive: result.alive, time: result.time, offline: status === 'offline' });

            if (result.alive) {
              this.lastCheckStats.successful++;
            } else {
              this.lastCheckStats.failed++;
            }
          } catch (error) {
            logger.error(`Error checking device ${device.name} (${device.ipAddress}):`, error);
            this.lastCheckStats.failed++;
          }
          this.running.done += 1;
          staff();
        }
      };
      // The tightest level pings more devices at once: workers join mid-sweep.
      const staff = () => {
        const wanted = Math.min(rules().slots, queue.length);
        while (workers.length < wanted) workers.push(worker());
      };
      staff();
      // The list grows while it is awaited; a worker never rejects.
      for (let i = 0; i < workers.length; i += 1) await workers[i];
      if (lost) {
        paused();
        return;
      }
      this.lastCheckStats.durationMs = Date.now() - startedAt.getTime();

      logger.debug(`Ping check completed: ${this.lastCheckStats.successful} successful, ${this.lastCheckStats.failed} failed out of ${this.lastCheckStats.total} devices in ${(this.lastCheckStats.durationMs / 1000).toFixed(1)}s`);

      this.lastMissRate = plan.missRate();
      this.recordSweep({ startedAt, manual, knownOffline, mode: plan.mode() });
    } catch (error) {
      logger.error('Error in checkAllDevices:', error);
      throw error;
    } finally {
      this.running = null;
    }
  }

  /**
   * A sweep not made, or given up, because the server has no network. It counts
   * as a run (the schedule works, so no job.stalled) but not in the sweep
   * history: it says nothing about capacity.
   */
  pauseSweep({ startedAt, manual, notPinged }) {
    const startMs = startedAt.getTime();
    this.lastCheckStats = {
      ...this.lastCheckStats, notPinged, durationMs: Date.now() - startMs, noNetwork: true,
    };
    if (!manual) this.lastScheduledStart = startMs;
    runStats.record(RUN_STATS_JOB, { startedAt: startMs, durationMs: this.lastCheckStats.durationMs, manual, items: 0 });
    logger.debug('Ping sweep paused: NetHelper has no network');
  }

  /**
   * File a finished sweep in the history and report the monitor's own two
   * conditions (never a device's): sweeps that keep outlasting the interval,
   * and a standing load close to it.
   */
  recordSweep({ startedAt, manual, knownOffline, mode }) {
    const stats = this.lastCheckStats;
    const { interval } = this.config;
    const startMs = startedAt.getTime();
    // How long after its slot a scheduled sweep started (the one before it ran long).
    let lateMs = null;
    if (!manual) {
      if (this.lastScheduledStart != null) lateMs = Math.max(0, startMs - this.lastScheduledStart - interval);
      this.lastScheduledStart = startMs;
    }
    const record = {
      at: startedAt.toISOString(),
      durationMs: stats.durationMs,
      utilization: stats.durationMs / interval,
      overrun: stats.durationMs > interval,
      lateMs,
      total: stats.total,
      answered: stats.successful,
      missed: stats.failed,
      knownOffline,
      notPinged: stats.notPinged,
      mode,
      manual,
    };
    this.history.add(record);
    runStats.record(RUN_STATS_JOB, { startedAt: startMs, durationMs: stats.durationMs, manual, items: stats.total });
    if (mode !== 'normal') this.lastFastAt = record.at;
    this.reportConditions(record);
    return record;
  }

  reportConditions(record) {
    const { interval } = this.config;
    const subject = { subjectKey: MONITOR_SUBJECT };

    if (!record.overrun) {
      alertService.clear('ping.sweep-overrun', subject);
    } else if (sweepStats.overrunStreak(this.history.records)) {
      const factor = (record.durationMs / interval).toFixed(1);
      alertService.raise('ping.sweep-overrun', {
        ...subject,
        title: 'Ping sweeps are running long',
        message: `The last ${sweepStats.OVERRUN_STREAK} sweeps each took longer than the ${seconds(interval)} interval (the latest ${seconds(record.durationMs)} for ${record.total} devices, ${record.missed} not answering${record.mode === 'normal' ? '' : `, already on the ${record.mode} rules`}). A device that stops answering is marked offline about ${factor}x later than usual. See System Status for what the sweep is spending its time on.`,
        data: { durationMs: record.durationMs, intervalMs: interval, total: record.total, missed: record.missed, mode: record.mode },
      }, { bump: false });
    }

    const capacity = sweepStats.capacityVerdict(this.history.records, { intervalMs: interval });
    if (capacity.verdict === 'clear') {
      alertService.clear('ping.capacity', subject);
    } else if (capacity.verdict === 'raise') {
      const offlineMs = sweepStats.standingOfflineMs(this.config, record.knownOffline);
      const cause = offlineMs >= record.durationMs / 2
        ? `About ${seconds(offlineMs)} of each sweep goes to ${record.knownOffline} devices that are already offline: remove the ones that are gone for good, or raise PING_MONITOR_BATCH_SIZE.`
        : 'Raise PING_MONITOR_BATCH_SIZE (devices pinged at once) or PING_MONITOR_INTERVAL.';
      alertService.raise('ping.capacity', {
        ...subject,
        title: 'Ping monitor is near capacity',
        message: `Over the last ${sweepStats.CAPACITY_WINDOW_MS / sweepStats.HOUR_MS} hours a typical sweep used ${Math.round(capacity.median * 100)}% of its ${seconds(interval)} interval${capacity.tightened >= 0.01 ? `, and ${Math.round(capacity.tightened * 100)}% of sweeps only finished in time by pinging with fewer attempts or a shorter timeout` : ''}. ${cause}`,
        data: { median: capacity.median, tightened: capacity.tightened, intervalMs: interval, total: record.total, knownOffline: record.knownOffline },
      }, { bump: false });
    }
  }

  /**
   * Update device ping status in database
   * @param {string} deviceId - Device ID
   * @param {string} deviceName - Device name for logging
   * @param {boolean} alive - Ping result
   * @param {number|null} responseTime - Response time in ms
   * @param {number} currentFailures - Current consecutive failures count
   * @param {string|null} currentStatus - Current ping status
   * @param {Object} [cloud] - the device row: { managementMode, cloudStatus,
   *   cloudIntegration: { name }, type, alertWhenOffline, alertDelaySeconds, checkStatus }
   * @returns {Promise<string>} the new ping status
   */
  async updateDeviceStatus(deviceId, deviceName, alive, responseTime, currentFailures, currentStatus, cloud = {}) {
    const prisma = getPrisma();

    try {
      // A watched device (printer, IoT...) has its own offline rule, raised
      // only when the device asks for alerts; its history is recorded either way.
      const watched = !isNetworkGear(cloud);
      const offlineRule = watched ? WATCHED_OFFLINE_RULE : 'device.offline';
      // A watched device whose status a service check decides: ping is context
      // only, and its offline alert is the check's (services/checks/device-status.js).
      const checkDecides = watched && Boolean(cloud.checkStatus);

      // Calculate new consecutive failures count
      const newConsecutiveFailures = alive ? 0 : currentFailures + 1;

      // Calculate new status
      const newStatus = this.calculateStatus(alive, newConsecutiveFailures);

      // Get current ping stats for success rate calculation
      const device = await prisma.device.findUnique({
        where: { id: deviceId },
        select: { pingSuccessRate: true, pingLastSeen: true },
      });

      // Calculate new success rate (exponential moving average)
      let newSuccessRate = device.pingSuccessRate || 50; // Start at 50% if no data
      const weight = 0.2; // Weight for new measurement
      const successValue = alive ? 100 : 0;
      newSuccessRate = (weight * successValue) + ((1 - weight) * newSuccessRate);

      // Update database - include lastSeen when device responds successfully
      const updateData = {
        pingStatus: newStatus,
        pingLastChecked: new Date(),
        pingResponseTime: responseTime,
        pingSuccessRate: Math.round(newSuccessRate * 100) / 100, // Round to 2 decimals
        consecutiveFailures: newConsecutiveFailures,
      };

      // Update lastSeen timestamp when device is alive (successful ping)
      if (alive) {
        updateData.lastSeen = new Date();
        updateData.pingLastSeen = updateData.lastSeen;
      }

      await prisma.device.update({
        where: { id: deviceId },
        data: updateData,
      });

      // Log status transitions
      if (currentStatus !== newStatus) {
        logger.info(`Device ${deviceName} status changed: ${currentStatus || 'unknown'} -> ${newStatus}`);

        // Emit WebSocket event for real-time UI updates
        this.emitStatusUpdate(deviceId, deviceName, newStatus, responseTime, cloud, updateData.pingLastSeen);

        if (newStatus === 'online' && !checkDecides) alertService.clear(offlineRule, { subjectKey: deviceId, deviceId });
        if (newStatus !== 'warning') this.tellLiveMonitor(deviceId, newStatus === 'online');
      }
      await this.recordPingState(deviceId, deviceName, newStatus, currentStatus !== newStatus, device.pingLastSeen);

      // Every offline check, not only the transition, so a device that was
      // already offline when alerting started still gets an alert. Repeats
      // of an open one are no-ops.
      if (newStatus === 'offline' && watched) {
        if (cloud.alertWhenOffline && !checkDecides) {
          alertService.raise(WATCHED_OFFLINE_RULE, {
            subjectKey: deviceId,
            deviceId,
            title: `${deviceName} is offline`,
            message: `Stopped answering ping (${this.config.failureThreshold} or more missed checks in a row).`,
            data: { consecutiveFailures: newConsecutiveFailures },
          }, { bump: currentStatus !== 'offline', settleSeconds: cloud.alertDelaySeconds });
        }
      } else if (newStatus === 'offline') {
        // Its cloud still hearing from it means the device is up and
        // NetHelper can't reach it (no route, ICMP filtered): say so.
        const cloudUp = effectiveStatus({ ...cloud, pingStatus: newStatus }) === 'warning';
        const cloudName = cloud.cloudIntegration?.name || 'Its cloud';
        alertService.raise('device.offline', {
          subjectKey: deviceId,
          deviceId,
          title: cloudUp ? `${deviceName} is not answering ping` : `${deviceName} is offline`,
          message: cloudUp
            ? `Stopped answering ping from NetHelper, but ${cloudName} reports it online. NetHelper probably has no route to it, or ICMP is filtered.`
            : `Stopped answering ping (${this.config.failureThreshold} or more missed checks in a row).`,
          data: { consecutiveFailures: newConsecutiveFailures, ...(cloudUp && { cloudStatus: 'online' }) },
        }, { bump: currentStatus !== 'offline' });
      }
      return newStatus;
    } catch (error) {
      logger.error(`Error updating device status for ${deviceName}:`, error);
      throw error;
    }
  }

  /**
   * A watched device stopped or started answering ping: the live monitor
   * checks its session now (or reconnects now) instead of at its next resync
   * or backoff retry. Best effort; the monitor's own timers are the backstop.
   */
  tellLiveMonitor(deviceId, online) {
    try {
      const stateMonitor = require('./live/state-monitor.service');
      Promise.resolve(stateMonitor.reachabilityChanged(deviceId, online)).catch(() => {});
    } catch (error) {
      logger.debug(`Live monitor not told about ${deviceId}: ${error.message}`);
    }
  }

  /**
   * A device another one holds the address of (splitSharedAddresses): clear
   * its ping result, once, so its displayed status is its cloud's. Its ping
   * alert is moot (the cloud-offline rule covers it), and the History tab's
   * ping lane shows "no data" from here on (`ping.unknown`, naming the device
   * that answers).
   */
  async stepAside(device, answeredBy) {
    await this.clearPingResult(device, { answeredBy }, `${answeredBy.name} holds its address ${device.ipAddress}`);
  }

  /**
   * A device whose ping is turned off (Device.pingEnabled false): clear its
   * ping result and alert the same way, once. Its status is its cloud's (or
   * unknown for a direct device), and the History tab's ping lane shows
   * "not pinged" (`ping.unknown` with `disabled: true`). Also called right
   * away when a user turns ping off, so the device doesn't wait for a sweep.
   */
  async stopPinging(device) {
    await this.clearPingResult(device, { disabled: true }, 'ping is turned off for it');
  }

  /**
   * A device whose IP address was removed: nothing pings it any more, so its
   * last result would stand for good. The ping lane shows "not pinged"
   * (`ping.unknown` with `noAddress: true`).
   */
  async clearNoAddress(device) {
    await this.clearPingResult(device, { noAddress: true }, 'it has no IP address');
  }

  async clearPingResult(device, data, why) {
    if (device.pingStatus === null && !device.consecutiveFailures) return;
    await getPrisma().device.update({
      where: { id: device.id },
      data: { pingStatus: null, pingResponseTime: null, consecutiveFailures: 0, pingLastChecked: new Date() },
    });
    logger.info(`Device ${device.name} not pinged: ${why}`);
    this.emitStatusUpdate(device.id, device.name, null, null, device);
    if (isNetworkGear(device)) alertService.clear('device.offline', { subjectKey: device.id, deviceId: device.id });
    // While a check decides, the watched-offline alert is the check's.
    else if (!device.checkStatus) alertService.clear(WATCHED_OFFLINE_RULE, { subjectKey: device.id, deviceId: device.id });
    await deviceEvents.recordStateIfChanged({ id: device.id, name: device.name }, 'ping.', 'unknown', 'ping', data);
  }

  /**
   * Record a settled ping state (online/offline) as a DeviceEvent for the
   * device's history: on every change, and once per device per process.
   * 'warning' (a missed check or two) is not one, so a blip that recovers
   * records nothing.
   */
  async recordPingState(deviceId, deviceName, status, changed, lastReply) {
    if (status !== 'online' && status !== 'offline') return;
    const device = { id: deviceId, name: deviceName };
    const data = status === 'offline' && lastReply ? { lastReply } : {};
    if (changed) await deviceEvents.recordStateIfChanged(device, 'ping.', status, 'ping', data);
    else await deviceEvents.recordStateOnce(device, 'ping.', status, 'ping', data);
  }

  /**
   * Calculate device status based on ping results
   * @param {boolean} alive - Current ping result
   * @param {number} consecutiveFailures - Current failure count
   * @returns {string} - 'online' | 'offline' | 'warning'
   */
  calculateStatus(alive, consecutiveFailures) {
    if (alive) {
      return 'online';
    }

    if (consecutiveFailures >= this.config.failureThreshold) {
      return 'offline';
    }

    // 1-2 failures = warning
    return 'warning';
  }

  /**
   * Emit WebSocket event for status update
   * @param {string} deviceId - Device ID
   * @param {string} deviceName - Device name
   * @param {string} status - New status
   * @param {number|null} responseTime - Response time
   * @param {Object} [cloud] - { managementMode, cloudStatus }, for the displayed status
   * @param {Date} [pingLastSeen] - set when this check got a reply
   */
  emitStatusUpdate(deviceId, deviceName, status, responseTime, cloud = {}, pingLastSeen = undefined) {
    // Batched when many devices change in one sweep (utils/status-broadcast.js).
    require('../utils/status-broadcast').send({
      deviceId,
      deviceName,
      // What the device list shows (utils/device-status.js); pingStatus is the raw result.
      status: effectiveStatus({ ...cloud, pingStatus: status }),
      pingStatus: status,
      pingResponseTime: responseTime,
      pingLastChecked: new Date(),
      ...(pingLastSeen && { pingLastSeen }),
    });
  }

  /**
   * Get monitoring statistics
   * @returns {Object} Monitoring stats
   */
  getStats() {
    return {
      isMonitoring: process.env.PING_MONITOR_ENABLED !== 'false',
      config: this.config,
      lastCheck: this.lastCheckStats,
    };
  }

  /**
   * The System Status page's ping monitor section: the last sweep and the one
   * running, the last hour of sweeps, how much of the interval sweeps use,
   * what the configuration can take, and where the device count is heading.
   * Reads two grouped counts; everything else is in memory.
   */
  async stats() {
    const enabled = process.env.PING_MONITOR_ENABLED !== 'false';
    const { interval, timeout, retries, concurrency, maxConcurrency, failureThreshold, adaptive } = this.config;
    const config = { intervalMs: interval, timeoutSec: timeout, attempts: retries + 1, slots: concurrency, maxSlots: maxConcurrency, failureThreshold, adaptive };
    if (!enabled) return { enabled, config };

    const prisma = getPrisma();
    // Devices with ping turned off are counted apart: they cost the sweep nothing.
    const where = { ipAddress: { not: null } };
    const since = new Date(Date.now() - sweepStats.TREND_DAYS * 24 * sweepStats.HOUR_MS);
    const [byState, added] = await Promise.all([
      prisma.device.groupBy({ by: ['pingStatus', 'type', 'pingEnabled'], where, _count: { _all: true } }),
      prisma.device.groupBy({ by: ['type'], where: { ...where, pingEnabled: true, createdAt: { gte: since } }, _count: { _all: true } }),
    ]);
    const devices = { total: 0, online: 0, warning: 0, offline: 0, unknown: 0, watched: 0, watchedOffline: 0, turnedOff: 0 };
    for (const row of byState) {
      const n = row._count._all;
      if (row.pingEnabled === false && row.type !== 'endpoint') { devices.turnedOff += n; continue; }
      devices.total += n;
      devices[row.pingStatus in devices ? row.pingStatus : 'unknown'] += n;
      if (row.type === 'endpoint') {
        devices.watched += n;
        if (row.pingStatus === 'offline') devices.watchedOffline += n;
      }
    }
    const addedTotal = added.reduce((sum, row) => sum + row._count._all, 0);
    const addedWatched = added.filter((row) => row.type === 'endpoint').reduce((sum, row) => sum + row._count._all, 0);

    const day = this.history.since(sweepStats.HISTORY_MS);
    const hour = this.history.since(sweepStats.HOUR_MS);
    const capacity = sweepStats.capacityVerdict(this.history.records, { intervalMs: interval });
    return {
      enabled,
      config,
      last: this.history.last(),
      running: this.running && { ...this.running },
      hour: hour.map((r) => ({ at: r.at, durationMs: r.durationMs, mode: r.mode })),
      utilization: { hour: sweepStats.utilization(hour), day: sweepStats.utilization(day) },
      overruns: day.filter((r) => r.overrun).length,
      late: day.filter((r) => r.lateMs > sweepStats.LATE_MS).length,
      tightened: day.filter((r) => r.mode !== 'normal').length,
      lastTightenedAt: this.lastFastAt,
      devices,
      standingOfflineMs: sweepStats.standingOfflineMs(this.config, devices.offline),
      headroom: sweepStats.headroom(this.config),
      trend: sweepStats.trend(this.config, { total: devices.total, offline: devices.offline, added: addedTotal, addedWatched }),
      capacity: { ready: capacity.ready, median: capacity.median, tightened: capacity.tightened, windowMs: sweepStats.CAPACITY_WINDOW_MS, threshold: sweepStats.CAPACITY_RAISE },
    };
  }
}

module.exports = new PingMonitorService();
module.exports.RUN_STATS_JOB = RUN_STATS_JOB;
module.exports.splitSharedAddresses = splitSharedAddresses;
