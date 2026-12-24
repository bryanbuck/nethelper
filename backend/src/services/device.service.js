const { getPrisma } = require('../config/database');
const { chooseListings } = require('../utils/cloud-listing');
const { normalizeSerial, normalizeMac } = require('../utils/device-key');
const { effectiveStatus, statusWhere } = require('../utils/device-status');
const { localPollAvailability, imagePollAvailability } = require('../utils/transport-router');
const { isNetworkGear } = require('../utils/device-platform');
const { classWhere, deviceListWhere } = require('../utils/device-filters');
const { WATCHED_TYPE, WATCHED_CATEGORIES, WATCHED_OFFLINE_RULE } = require('../constants/watched-devices');
const CloudProviderFactory = require('./cloud-providers/cloud-provider-factory');
const { ENV_ARUBA_INTEGRATION_ID } = require('./cloud-providers/cloud-provider-factory');
const alertService = require('./alert.service');
const deviceEvents = require('./device-events.service');
const watchedDevices = require('./watched-device.service');
const deviceHistory = require('./device-history.service');
const { withoutConfig } = require('./automation/run-privacy');
const { debugLog, Services } = require('../utils/debug-logger');

// Create service-specific logger
const logger = debugLog.createLogger(Services.DEVICE);

// What a person may set through POST/PUT /devices. Every other column is
// system-owned: written by cloud sync, the Central probe, the ping monitor,
// connection tests or the live monitor.
const EDITABLE_FIELDS = [
  'name', 'type', 'vendor', 'platform', 'model', 'ipAddress', 'macAddress', 'location',
  'serial', 'managementMode', 'cloudIntegrationId', 'apiCredentialId',
  'category', 'alertWhenOffline', 'alertDelaySeconds', 'sshClientReads', 'sshConfigBackup', 'pingEnabled',
];

/**
 * The columns a watched device (type endpoint) must and must not carry,
 * whatever the caller sent: it is only pinged, so no vendor/platform (a model
 * string must never be read as a switch family), no credential, no cloud. For
 * network gear, the watched-only columns are cleared instead.
 */
function applyDeviceClass(data, type) {
  if (type === WATCHED_TYPE) {
    Object.assign(data, {
      vendor: 'other', platform: null, managementMode: 'direct', cloudIntegrationId: null, apiCredentialId: null,
      // No serial: cloud sync matches by serial and would turn the row back into
      // network gear. Nothing is live-monitored on a device that is only pinged.
      serial: null, liveMonitoring: false, sshClientReads: false, sshConfigBackup: false,
      // Ping is all a watched device has.
      pingEnabled: true,
    });
    if ('category' in data && !WATCHED_CATEGORIES.includes(data.category)) data.category = 'other';
  } else if (type) {
    Object.assign(data, { category: null, alertWhenOffline: false, alertDelaySeconds: null });
  }
  return data;
}
/** The listed keys of obj whose values are defined. */
const pickDefined = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

// Optional columns where a blank form field means "none".
const BLANK_AS_NULL = ['ipAddress', 'macAddress', 'location', 'platform', 'cloudIntegrationId', 'apiCredentialId', 'category'];

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Device table sort keys → orderBy. `status` is derived (effectiveStatus), so
// it sorts by ping then cloud status, which is close but not exact.
const SORT_FIELDS = {
  name: (dir) => [{ name: dir }],
  type: (dir) => [{ type: dir }],
  managementMode: (dir) => [{ managementMode: dir }],
  ipAddress: (dir) => [{ ipAddress: { sort: dir, nulls: 'last' } }],
  location: (dir) => [{ location: { sort: dir, nulls: 'last' } }],
  cloudStatus: (dir) => [{ cloudStatus: dir }],
  lastSeen: (dir) => [{ lastSeen: { sort: dir, nulls: 'last' } }],
  status: (dir) => [{ pingStatus: { sort: dir, nulls: 'last' } }, { cloudStatus: dir }],
};
const DEFAULT_ORDER = [{ name: 'asc' }];

// Without a chosen sort the list shows what needs attention first: offline
// nobody has acknowledged, then warning, then offline that is expected
// (acknowledged), then everything else. Prisma can't order by a derived rank,
// so the page is cut from these groups in turn. Every group is a positive
// match: pingStatus is nullable, and in SQL `NOT (pingStatus = 'offline' …)`
// is NULL, not true, for a device with ping off, so a "NOT offline or warning"
// group dropped those devices from the list while the summary counted them.
const OTHER_STATUSES = ['online', 'maintenance', 'unknown'];

function defaultOrderGroups() {
  const offline = statusWhere('offline');
  const warning = statusWhere('warning');
  return [
    { AND: [offline, { offlineAckedAt: null }] },
    warning,
    { AND: [offline, { offlineAckedAt: { not: null } }] },
    { OR: OTHER_STATUSES.map(statusWhere) },
  ];
}

// Why an active integration couldn't be loaded, in words an admin can act on.
function skippedReason(error) {
  if (/decrypt|encrypted text|ENCRYPTION_KEY/i.test(error || '')) {
    return `its credentials can't be decrypted (${error}). If ENCRYPTION_KEY changed, run npm run key:rotate, or re-enter the credentials in Settings.`;
  }
  return `it can't be loaded: ${error}`;
}

function deviceOrderBy(sortBy, sortOrder) {
  const dir = sortOrder === 'desc' ? 'desc' : 'asc';
  // Own keys only: sortBy comes from the query string, and SORT_FIELDS['constructor'] is a function too.
  const order = Object.hasOwn(SORT_FIELDS, sortBy) ? SORT_FIELDS[sortBy](dir) : DEFAULT_ORDER;
  // Ties broken by id so pages don't shuffle rows between requests
  return [...order, { id: 'asc' }];
}

/** A duplicate group name as a 409 that names it, instead of Prisma's generic one. */
function groupNameTaken(error, name) {
  if (error?.code !== 'P2002') return error;
  const conflict = new Error(`A group named "${name}" already exists`);
  conflict.statusCode = 409;
  return conflict;
}

class DeviceService {
  /**
   * List devices. Without options.limit, returns every matching row (an
   * array). With it, returns one page: { devices, total, summary }, where
   * total counts the matching rows and summary counts the fleet by effective
   * status. filters.class ('network' | 'watched') keeps network gear or
   * watched devices only; the summary then counts that class. The other
   * filters are utils/device-filters.js deviceListWhere()'s.
   */
  async getDevices(filters = {}, options = {}) {
    try {
      const prisma = getPrisma();
      // Each filter may hold several values (any matches); filters are ANDed (utils/device-filters.js)
      const where = deviceListWhere(filters);

      const { page, limit, sortBy, sortOrder } = options;
      const paged = Number.isInteger(limit) && limit > 0;

      const query = {
        include: {
          apiCredential: {
            select: {
              id: true,
              name: true,
              type: true,
              lastTested: true,
              lastTestStatus: true,
            },
          },
          deviceGroups: {
            select: {
              id: true,
              name: true,
            },
          },
          // The table and device page label the cloud plane ("Central", "Mist").
          cloudIntegration: {
            select: { id: true, name: true, provider: true },
          },
          _count: {
            select: {
              executions: true,
            },
          },
        },
        orderBy: deviceOrderBy(sortBy, sortOrder),
      };
      const skip = paged ? (Math.max(page || 1, 1) - 1) * limit : 0;
      const devices = Object.hasOwn(SORT_FIELDS, sortBy)
        ? await prisma.device.findMany({ where, ...query, ...(paged && { skip, take: limit }) })
        : await this.findInDefaultOrder(where, query, paged ? { skip, take: limit } : null);

      // Map pingStatus to status field for frontend compatibility
      const rows = (await this.withCloudChecks(devices)).map(device => ({
        ...device,
        // Ping first, then the cloud; warning when only ping says it's down
        status: effectiveStatus(device),
        // Include both statuses for frontend display
        pingStatus: device.pingStatus,
        cloudStatus: device.cloudStatus,
      }));
      if (filters.class === 'watched') await this.withWatchedContext(rows);
      if (!paged) return rows;

      const [total, summary] = await Promise.all([
        prisma.device.count({ where }),
        this.getStatusSummary(filters.class),
      ]);
      return { devices: rows, total, summary };
    } catch (error) {
      logger.error('Get devices error', { error: error.message, stack: error.stack });
      throw error;
    }
  }

  /** The rows in the default attention order (see defaultOrderGroups), one page of them when `page` is given. */
  async findInDefaultOrder(where, query, page) {
    const prisma = getPrisma();
    const groups = defaultOrderGroups().map((group) => ({ AND: [where, group] }));
    if (!page) {
      const all = [];
      for (const group of groups) all.push(...await prisma.device.findMany({ where: group, ...query }));
      return all;
    }
    const counts = await Promise.all(groups.map((g) => prisma.device.count({ where: g })));
    const rows = [];
    let offset = 0; // rows before this group
    for (let i = 0; i < groups.length; i += 1) {
      const from = Math.max(page.skip - offset, 0);
      const room = page.take - rows.length;
      if (counts[i] > from && room > 0) {
        rows.push(...await prisma.device.findMany({
          where: groups[i],
          ...query,
          skip: from,
          take: room,
        }));
      }
      offset += counts[i];
      if (rows.length >= page.take) break;
    }
    return rows;
  }

  /**
   * Watched-device rows with what the table shows beside them: `connectedTo`
   * (the switch port Port Identity last saw the MAC on) and `availability`
   * for the last 7 days. Best effort: the list still loads without them.
   */
  async withWatchedContext(rows) {
    if (!rows.length) return rows;
    try {
      const [connections, availability] = await Promise.all([
        watchedDevices.connections(rows),
        deviceHistory.availability(rows.map((d) => d.id), ['7d']),
      ]);
      for (const row of rows) {
        row.connectedTo = connections.get(row.id) || null;
        row.availability = availability.get(row.id) || null;
      }
    } catch (error) {
      logger.warn(`Could not read watched-device context: ${error.message}`);
    }
    return rows;
  }

  /**
   * Rows with cloudCheckedAt brought up to their integration's last status
   * refresh (CloudStatusCheck) while the cloud reports them online: the
   * refresh stamps the integration once instead of every row. The env-var
   * Central fallback's devices have no integration id.
   */
  async withCloudChecks(devices) {
    const keyOf = (device) => device.cloudIntegrationId || ENV_ARUBA_INTEGRATION_ID;
    const online = devices.filter((d) => d.managementMode === 'cloud' && d.cloudStatus === 'online');
    if (!online.length) return devices;
    let checks;
    try {
      checks = await getPrisma().cloudStatusCheck.findMany({
        where: { integrationId: { in: [...new Set(online.map(keyOf))] } },
      });
    } catch (error) {
      logger.warn(`Could not read cloud status checks: ${error.message}`);
      return devices;
    }
    const checkedAt = new Map(checks.map((c) => [c.integrationId, c.checkedAt]));
    return devices.map((device) => {
      const stamp = device.managementMode === 'cloud' && device.cloudStatus === 'online' && checkedAt.get(keyOf(device));
      if (!stamp || (device.cloudCheckedAt && new Date(device.cloudCheckedAt) >= stamp)) return device;
      return { ...device, cloudCheckedAt: stamp };
    });
  }

  /**
   * Device counts by effective status (utils/device-status.js): the whole
   * fleet, or one class ('network' | 'watched').
   */
  async getStatusSummary(deviceClass) {
    const prisma = getPrisma();
    const scope = classWhere(deviceClass);
    const whereOf = (status) => {
      if (!deviceClass || !Object.keys(scope).length) return status ? statusWhere(status) : undefined;
      return status ? { AND: [scope, statusWhere(status)] } : scope;
    };
    const count = (status) => (whereOf(status) ? prisma.device.count({ where: whereOf(status) }) : prisma.device.count());
    const [total, online, offline, warning, unknown] = await Promise.all([count(), count('online'), count('offline'), count('warning'), count('unknown')]);
    return {
      total, online, offline, warning, unknown,
    };
  }

  /** Every distinct non-empty location (one class's when given), sorted. */
  async getLocations(deviceClass) {
    const rows = await getPrisma().device.findMany({
      where: { ...classWhere(deviceClass), location: { not: null } },
      select: { location: true },
      distinct: ['location'],
      take: 1000,
    });
    const names = rows.map((r) => r.location?.trim()).filter(Boolean);
    return [...new Set(names)].sort((a, b) => a.localeCompare(b));
  }

  async getDevice(deviceId) {
    try {
      const prisma = getPrisma();

      const device = await prisma.device.findUnique({
        where: { id: deviceId },
        include: {
          apiCredential: {
            select: {
              id: true,
              name: true,
              type: true,
              lastTested: true,
              lastTestStatus: true,
            },
          },
          deviceGroups: {
            select: {
              id: true,
              name: true,
              description: true,
            },
          },
          cloudIntegration: {
            select: { id: true, name: true, provider: true },
          },
          executions: {
            take: 10,
            orderBy: { createdAt: 'desc' },
            include: {
              automation: {
                select: {
                  id: true,
                  name: true,
                  category: true,
                },
              },
            },
          },
        },
      });

      if (!device) return null;
      device.executions = device.executions?.map(withoutConfig);
      // Same status mapping as getDevices(), so a fetched row matches a listed one.
      // systemPoll tells the device page whether polling the device can work,
      // imagePoll whether a poll can read its boot images.
      const [checked] = await this.withCloudChecks([device]);
      // A watched device: where Port Identity last saw it, its newest port move, and its ping availability.
      const watched = isNetworkGear(device) ? {} : {
        connectedTo: await watchedDevices.connectedTo(device).catch(() => null),
        lastMove: await watchedDevices.lastMove(device).catch(() => null),
        availability: (await deviceHistory.availability([device.id]).catch(() => new Map())).get(device.id) || null,
      };
      return {
        ...checked,
        ...watched,
        status: effectiveStatus(device),
        systemPoll: localPollAvailability(device),
        imagePoll: imagePollAvailability(device),
        sameIpDevices: await this.findSameIpDevices(device),
      };
    } catch (error) {
      logger.error('Get device error', { error: error.message, stack: error.stack });
      throw error;
    }
  }

  /**
   * Other devices with this device's IP address. When the cloud reports this
   * device offline but its address answers ping, a device here that its cloud
   * reports online with the same IP is what answers (a cloud keeps an offline
   * device's last IP after another device took it). Rows with the same IP and
   * no serial are duplicates instead (findDuplicateGroups).
   */
  async findSameIpDevices(device) {
    if (!device.ipAddress) return [];
    const rows = await getPrisma().device.findMany({
      where: { ipAddress: device.ipAddress, id: { not: device.id } },
      select: {
        id: true, name: true, serial: true, managementMode: true, pingStatus: true, checkStatus: true, cloudStatus: true,
        cloudIntegration: { select: { name: true, provider: true } },
      },
      orderBy: { name: 'asc' },
      take: 10,
    });
    return rows.map((row) => ({ ...row, status: effectiveStatus(row) }));
  }

  /**
   * The fields of a request body a person may write (EDITABLE_FIELDS), with
   * blanks stored as null and a blank model left unchanged. Used by the
   * create/update routes; internal writers (sync) call createDevice and
   * updateDevice with system-owned fields directly.
   */
  editableFields(body = {}) {
    const data = {};
    for (const field of EDITABLE_FIELDS) {
      if (!(field in body) || body[field] === undefined) continue;
      const value = typeof body[field] === 'string' ? body[field].trim() : body[field];
      if (field === 'model' && !value) continue;
      data[field] = BLANK_AS_NULL.includes(field) && !value ? null : value;
    }
    return data;
  }

  async createDevice(deviceData) {
    try {
      const prisma = getPrisma();

      deviceData = applyDeviceClass({ ...deviceData }, deviceData.type);
      const watched = deviceData.type === WATCHED_TYPE;
      const device = await prisma.device.create({
        data: {
          serial: watched ? null : normalizeSerial(deviceData.serial) ?? null,
          name: deviceData.name,
          type: deviceData.type,
          vendor: deviceData.vendor || 'aruba',
          platform: deviceData.platform || null,
          // Required column; the API treats it as optional (same default as a
          // discovery import). A watched device's model is free text, blank when unknown.
          model: deviceData.model || (watched ? '' : 'Unknown'),
          ipAddress: deviceData.ipAddress,
          macAddress: deviceData.macAddress,
          location: deviceData.location,
          cloudStatus: deviceData.cloudStatus || 'offline',
          managementMode: deviceData.managementMode || 'direct',
          cloudIntegrationId: deviceData.cloudIntegrationId || null,
          firmwareVersion: deviceData.firmwareVersion,
          apiCredentialId: deviceData.apiCredentialId || null,
          metadata: deviceData.metadata || {},
          ...(!watched && deviceData.pingEnabled === false && { pingEnabled: false }),
          ...(watched && {
            category: deviceData.category || 'other',
            alertWhenOffline: deviceData.alertWhenOffline === true,
            alertDelaySeconds: deviceData.alertDelaySeconds ?? null,
          }),
          // From cloud sync only (the routes pass editableFields()), which
          // reports these for a new device as it does for a known one.
          ...(deviceData.lastSeen && { lastSeen: deviceData.lastSeen }),
          ...pickDefined(deviceData, ['cloudConnectionStatus', 'cloudManaged', 'cloudManagedSource', 'cloudManagedCheckedAt']),
        },
      });

      logger.success('Device created', { deviceId: device.id, serial: device.serial });
      // A watched device added without a MAC takes the one a switch sees on its IP.
      if (watched && !device.macAddress && device.ipAddress && await watchedDevices.learnMacs([device.id])) {
        return prisma.device.findUnique({ where: { id: device.id } });
      }
      return device;
    } catch (error) {
      logger.error('Create device error', { error: error.message, stack: error.stack });
      throw error;
    }
  }

  async updateDevice(deviceId, updateData) {
    try {
      const prisma = getPrisma();

      const data = { ...updateData };
      if ('serial' in data) data.serial = normalizeSerial(data.serial);
      // Toggled only via PATCH /devices/:id/live-monitoring, which checks the
      // device can actually be watched and starts/stops the monitor.
      delete data.liveMonitoring;
      // Written only by connection tests; a new credential makes the last one stale.
      for (const field of ['apiTestStatus', 'apiLastTested', 'apiResponseTime', 'apiError']) delete data[field];
      if ('apiCredentialId' in data) {
        const current = await prisma.device.findUnique({ where: { id: deviceId }, select: { apiCredentialId: true } });
        if (current && current.apiCredentialId !== (data.apiCredentialId || null)) {
          Object.assign(data, { apiTestStatus: null, apiLastTested: null, apiResponseTime: null, apiError: null });
        }
      }

      // A watched device stays ping-only whatever the edit carries; changing
      // the type moves the row to the other class and drops what that class
      // doesn't have.
      const before = await prisma.device.findUnique({ where: { id: deviceId }, select: { type: true, alertWhenOffline: true, pingEnabled: true, ipAddress: true } });
      const type = data.type || before?.type;
      const becameWatched = type === WATCHED_TYPE && before?.type !== WATCHED_TYPE;
      if (type === WATCHED_TYPE) {
        applyDeviceClass(data, type);
        if (becameWatched && !data.category) data.category = 'other';
        // Its credential is gone, so its last connection test no longer says anything.
        if (becameWatched) Object.assign(data, { apiTestStatus: null, apiLastTested: null, apiResponseTime: null, apiError: null });
      } else if (before?.type === WATCHED_TYPE) {
        applyDeviceClass(data, type);
      } else {
        delete data.category;
        delete data.alertWhenOffline;
        delete data.alertDelaySeconds;
      }

      let device = await prisma.device.update({
        where: { id: deviceId },
        data: {
          ...data,
          updatedAt: new Date(),
        },
      });
      this.syncOfflineAlert(before, device);
      // Only a watched device's status can come from a check: one that changed
      // class takes its own status back (or its check's) now, not at the check's next run.
      if (before && (before.type === WATCHED_TYPE) !== (device.type === WATCHED_TYPE)) {
        const checkStatus = await require('./checks/device-status').syncDevice(device.id);
        if (checkStatus !== undefined) device = { ...device, checkStatus };
      }
      if (before?.pingEnabled !== false && device.pingEnabled === false && device.type !== WATCHED_TYPE) {
        await this.stopPinging([device]);
      } else if ('ipAddress' in data && !data.ipAddress && before?.ipAddress) {
        await require('./ping-monitor.service').clearNoAddress(device).catch((error) => {
          logger.warn('Clearing the ping result failed', { deviceId, error: error.message });
        });
        // As cleared, or the caller would show the old status again.
        device = { ...device, pingStatus: null, pingResponseTime: null, consecutiveFailures: 0 };
      }

      logger.debug('Device updated', { deviceId, changes: Object.keys(updateData) });
      // A watched device may have a new IP, platform, or credential.
      require('./live/state-monitor.service').refresh(device).catch((error) => {
        logger.warn('Live monitor refresh failed', { deviceId, error: error.message });
      });
      // A watched device left without a MAC takes the one a switch sees on its IP.
      if (device.type === WATCHED_TYPE && !device.macAddress && device.ipAddress && await watchedDevices.learnMacs([device.id])) {
        return prisma.device.findUnique({ where: { id: device.id } });
      }
      return device;
    } catch (error) {
      logger.error('Update device error', { error: error.message, stack: error.stack });
      throw error;
    }
  }

  /**
   * Keep the offline alerts in step with an edit: turning a watched device's
   * "alert when offline" off resolves its open alert, and a row that changed
   * class gives up the other class's ping alert (the ping monitor raises the
   * right one on its next sweep).
   */
  syncOfflineAlert(before, device) {
    if (!before) return;
    const watched = !isNetworkGear(device);
    if (watched && before.type !== WATCHED_TYPE) alertService.clear('device.offline', { subjectKey: device.id, deviceId: device.id });
    if (!watched && before.type === WATCHED_TYPE) alertService.clear(WATCHED_OFFLINE_RULE, { subjectKey: device.id, deviceId: device.id });
    if (watched && before.alertWhenOffline && !device.alertWhenOffline) {
      alertService.clear(WATCHED_OFFLINE_RULE, { subjectKey: device.id, deviceId: device.id });
    }
  }

  /**
   * Set "alert when offline" and/or the alert delay for many watched devices
   * at once (rows of another class are left alone). `enabled` or
   * `delaySeconds` may be left undefined to keep each device's own; a
   * delaySeconds of null means the rule's settle time. Returns { updated }.
   * A new delay applies from the next outage: one already counting down
   * keeps its deadline.
   */
  async setOfflineAlerts(ids, enabled, delaySeconds) {
    const prisma = getPrisma();
    const setEnabled = typeof enabled === 'boolean';
    const setDelay = delaySeconds !== undefined;
    if (!setEnabled && !setDelay) return { updated: 0 };
    const differs = [
      ...(setEnabled ? [{ alertWhenOffline: !enabled }] : []),
      ...(setDelay ? [{ alertDelaySeconds: delaySeconds === null ? { not: null } : { not: delaySeconds } }, ...(delaySeconds === null ? [] : [{ alertDelaySeconds: null }])] : []),
    ];
    const rows = await prisma.device.findMany({
      where: { id: { in: ids }, type: WATCHED_TYPE, OR: differs },
      select: { id: true },
    });
    if (!rows.length) return { updated: 0 };
    const changed = rows.map((r) => r.id);
    await prisma.device.updateMany({
      where: { id: { in: changed } },
      data: { ...(setEnabled && { alertWhenOffline: enabled }), ...(setDelay && { alertDelaySeconds: delaySeconds }) },
    });
    if (setEnabled && !enabled) for (const id of changed) alertService.clear(WATCHED_OFFLINE_RULE, { subjectKey: id, deviceId: id });
    return { updated: changed.length };
  }

  /**
   * Set the category of many watched devices at once (rows of another class,
   * and rows already in that category, are left alone). Returns { updated }.
   */
  async setWatchedCategory(ids, category) {
    const prisma = getPrisma();
    const { count } = await prisma.device.updateMany({
      where: { id: { in: ids }, type: WATCHED_TYPE, OR: [{ category: { not: category } }, { category: null }] },
      data: { category, updatedAt: new Date() },
    });
    return { updated: count };
  }

  /**
   * Turn ping monitoring on or off for many network devices at once (watched
   * devices are always pinged and are left alone). Turning it off clears each
   * device's ping result and ping alert now rather than at the next sweep;
   * turning it on lets the next sweep ping it. Returns { updated }.
   */
  async setPingEnabled(ids, enabled) {
    const prisma = getPrisma();
    const rows = await prisma.device.findMany({
      where: { id: { in: ids }, type: { not: WATCHED_TYPE }, pingEnabled: !enabled },
      select: { id: true },
    });
    if (!rows.length) return { updated: 0 };
    const changed = rows.map((r) => r.id);
    await prisma.device.updateMany({ where: { id: { in: changed } }, data: { pingEnabled: enabled, updatedAt: new Date() } });
    if (!enabled) {
      await this.stopPinging(await prisma.device.findMany({ where: { id: { in: changed } } }));
    }
    logger.info(`Ping ${enabled ? 'turned on' : 'turned off'} for ${changed.length} device(s)`);
    return { updated: changed.length };
  }

  /** Clear the ping result and alert of devices whose ping was just turned off. */
  async stopPinging(devices) {
    const pingMonitor = require('./ping-monitor.service');
    for (const device of devices) {
      await pingMonitor.stopPinging(device).catch((error) => {
        logger.warn('Clearing the ping result failed', { deviceId: device.id, error: error.message });
      });
    }
  }

  async deleteDevice(deviceId) {
    try {
      const prisma = getPrisma();

      await require('./live/state-monitor.service').forget(deviceId);
      alertService.forgetDevice(deviceId);
      await prisma.device.delete({
        where: { id: deviceId },
      });
      // Its alerts cascaded with it; refresh everyone's counts.
      alertService.emitUpdated([]).catch(() => {});

      logger.success('Device deleted', { deviceId });
    } catch (error) {
      logger.error('Delete device error', { error: error.message, stack: error.stack });
      throw error;
    }
  }

  /**
   * Sync device inventory from every active cloud integration (or a single
   * one when integrationId is given). Multiple integrations — including
   * several tenants of the same provider — sync side by side; each device is
   * attributed to its owning integration via cloudIntegrationId. Upserts are
   * serial-keyed. A device that several integrations list is taken from one
   * of them (utils/cloud-listing.js): the one that sees it online, else its
   * owner. So all inventories are read before anything is written.
   *
   * @param {string} [integrationId] - CloudIntegration id to sync alone
   * Devices an integration no longer lists are released (releaseRemovedDevices).
   *
   * @returns {Promise<{created, updated, adopted, released, total, integrations: Array}>}
   */
  async syncDevicesFromCloud(integrationId = null) {
    const { providers, skipped } = integrationId
      ? { providers: [await CloudProviderFactory.forIntegration(integrationId)], skipped: [] }
      : await CloudProviderFactory.activeIntegrations();

    // An active integration that can't be loaded (credentials that won't
    // decrypt, an unimplemented provider) hasn't recovered: alert on it.
    for (const integration of skipped) {
      alertService.raise('sync.failed', {
        subjectKey: integration.id,
        title: `Device sync failed for ${integration.name}`,
        message: skippedReason(integration.error),
        data: { integrationId: integration.id },
      });
      await this.recordSyncResult(integration.id, { error: skippedReason(integration.error) });
    }

    if (providers.length === 0) {
      if (skipped.length) {
        throw new Error(`No cloud integration could be loaded: ${skipped.map((s) => `${s.name} (${skippedReason(s.error)})`).join('; ')}`);
      }
      throw new Error('No active cloud integrations configured. Add one in Settings.');
    }

    const totals = { created: 0, updated: 0, adopted: 0, released: 0, total: 0, integrations: [] };
    // Integrations whose whole inventory was read, and every serial any of
    // them reported: what releaseRemovedDevices() compares against.
    const read = [];
    const seenSerials = new Set();

    for (const provider of providers) {
      const summary = { integrationId: provider.id, name: provider.label, created: 0, updated: 0, adopted: 0, released: 0, elsewhere: 0, total: 0, error: null };
      try {
        const devices = await provider.listInventory();
        summary.total = devices.length;
        read.push({ provider, summary, devices });
        for (const normalized of devices) if (normalized.serial) seenSerials.add(normalized.serial);
        alertService.clear('sync.failed', { subjectKey: provider.id });
      } catch (error) {
        summary.error = error.message;
        logger.error(`Device sync failed for ${provider.label}`, { error: error.message });
        alertService.raise('sync.failed', {
          subjectKey: provider.id,
          title: `Device sync failed for ${provider.label}`,
          message: error.message,
          data: { integrationId: provider.id },
        });
        // Keep syncing the remaining integrations; report per-integration errors.
      }
      totals.integrations.push(summary);
    }

    const chosen = await this.chooseCloudListings(read);
    for (const { provider, summary, devices } of read) {
      // The env-var fallback integration has no DB row to reference.
      const ownerId = provider.id === ENV_ARUBA_INTEGRATION_ID ? null : provider.id;
      for (const normalized of devices) {
        if (normalized.serial && chosen.get(normalized.serial) !== provider.id) {
          summary.elsewhere++;
          continue;
        }
        try {
          const result = await this.upsertCloudDevice(normalized, ownerId);
          if (result === 'created') summary.created++;
          else summary.updated++;
          if (result === 'adopted') summary.adopted++;
        } catch (deviceError) {
          logger.error('Error processing device', { error: deviceError.message, serial: normalized.serial });
        }
      }
      logger.success(`Device sync completed for ${provider.label}`, summary);
    }

    for (const summary of totals.integrations) {
      await this.recordSyncResult(summary.integrationId, { error: summary.error, devices: summary.total });
      totals.created += summary.created;
      totals.updated += summary.updated;
      totals.adopted += summary.adopted;
      totals.total += summary.total;
    }

    for (const { provider, summary, devices } of read) {
      summary.released = await this.releaseRemovedDevices(provider, seenSerials, devices.length);
      totals.released += summary.released;
    }

    // A full sync runs every integration that can sync, so a sync.failed
    // alert for any other (deleted, deactivated, or the env fallback once a
    // real integration exists) would never be cleared by a later success.
    if (!integrationId) {
      await alertService.clearExcept('sync.failed', [...providers.map((p) => p.id), ...skipped.map((s) => s.id)]);
    }

    // Preserve the historical all-or-nothing error for the single-tenant
    // case: if every integration failed, surface the first failure.
    if (totals.integrations.length > 0 && totals.integrations.every((s) => s.error)) {
      throw new Error(totals.integrations[0].error);
    }

    // Rows sync couldn't prove are the same device (IP match only, or an
    // ambiguous MAC) are left for a person to merge; tell the UI how many.
    try {
      const deviceMerge = require('./device-merge.service');
      totals.possibleDuplicates = (await deviceMerge.findDuplicateGroups()).length;
    } catch (error) {
      logger.warn('Duplicate check after sync failed', { error: error.message });
    }

    return totals;
  }

  /** Which integration each listed device is taken from (chooseListings), given who owns it now. */
  async chooseCloudListings(read) {
    const reads = read.map(({ provider, devices }) => ({ id: provider.id, devices }));
    // Only these can be contested: listed twice, or not online where it is listed.
    const times = new Map();
    for (const { devices } of reads) for (const { serial } of devices) if (serial) times.set(serial, (times.get(serial) || 0) + 1);
    const contested = new Set(reads.flatMap(({ devices }) => devices)
      .filter((d) => d.serial && (times.get(d.serial) > 1 || d.status !== 'online')).map((d) => d.serial));
    if (!contested.size) return chooseListings(reads, new Map());

    const prisma = getPrisma();
    const rows = await prisma.device.findMany({
      where: { serial: { in: [...contested] }, cloudIntegrationId: { not: null } },
      select: { serial: true, cloudIntegrationId: true },
    });
    const ownerOf = new Map((rows || []).map((d) => [d.serial, d.cloudIntegrationId]));
    const readIds = new Set(reads.map((r) => r.id));
    const others = [...new Set(ownerOf.values())].filter((id) => !readIds.has(id));
    // An integration that was turned off reports nothing more, so it holds on to nothing.
    const unread = others.length
      ? await prisma.cloudIntegration.findMany({ where: { id: { in: others }, isActive: true }, select: { id: true } }) : [];
    return chooseListings(reads, ownerOf, new Set((unread || []).map((i) => i.id)));
  }

  /**
   * Store an integration's last sync on its CloudStatusCheck row (beside the
   * status refresh's stamp; not on CloudIntegration, whose updatedAt the event
   * stream fingerprints). A failure keeps the device count and time of the
   * last success. Never throws.
   * @param {string} integrationId - incl. the env-var Central fallback's id
   * @param {{ error?: string|null, devices?: number }} result
   */
  async recordSyncResult(integrationId, { error = null, devices = 0 } = {}) {
    const now = new Date();
    const data = error
      ? { syncedAt: now, syncStatus: 'failed', syncError: String(error).slice(0, 500) }
      : { syncedAt: now, syncStatus: 'success', syncError: null, syncDevices: devices, syncSucceededAt: now };
    try {
      await getPrisma().cloudStatusCheck.upsert({
        where: { integrationId },
        create: { integrationId, ...data },
        update: data,
      });
    } catch (writeError) {
      logger.warn(`Could not record the sync result of integration ${integrationId}: ${writeError.message}`);
    }
  }

  /**
   * Devices an integration owns that its inventory no longer lists (removed
   * from the cloud) are released: they become direct devices with no cloud,
   * so ping alone decides their status and the cloud's last word ("online")
   * doesn't stick. Only after that integration's whole inventory was read; a
   * serial another integration reported in the same sync is left for that
   * integration's upsert (a move, not a removal). An empty inventory releases
   * nothing: it is more likely a token or scope problem than an emptied
   * cloud. A released device that comes back is matched by serial again.
   * @param {object} provider - the integration's provider
   * @param {Set<string>} seenSerials - every serial this sync's reads reported
   * @param {number} inventoryCount - devices in this integration's inventory
   * @returns {Promise<number>} devices released
   */
  async releaseRemovedDevices(provider, seenSerials, inventoryCount) {
    const ownerId = provider.id === ENV_ARUBA_INTEGRATION_ID ? null : provider.id;
    const prisma = getPrisma();
    let owned;
    try {
      owned = await prisma.device.findMany({
        where: { managementMode: 'cloud', cloudIntegrationId: ownerId },
        select: { id: true, name: true, serial: true, cloudStatus: true, cloudManagedSource: true },
      });
    } catch (error) {
      logger.warn(`Could not check ${provider.label} for removed devices: ${error.message}`);
      return 0;
    }
    const gone = (owned || []).filter((device) => device.serial && !seenSerials.has(device.serial));
    if (!gone.length) return 0;
    if (inventoryCount === 0) {
      logger.warn(`${provider.label} returned an empty inventory; keeping its ${gone.length} device(s) as they are`);
      return 0;
    }

    return this.releaseDevices(gone, ownerId, { label: provider.label, providerType: provider.providerType, via: 'sync' });
  }

  /**
   * A cloud integration is about to be deleted: nothing will report on its
   * devices again, so they are released like ones removed from the cloud.
   * Adding the integration again takes them back by serial.
   * @param {{ id: string, name: string, provider: string }} integration
   * @returns {Promise<number>} devices released
   */
  async releaseIntegrationDevices(integration) {
    const owned = await getPrisma().device.findMany({
      where: { managementMode: 'cloud', cloudIntegrationId: integration.id },
      select: { id: true, name: true, serial: true, cloudStatus: true, cloudManagedSource: true },
    });
    return this.releaseDevices(owned, integration.id, {
      label: `${integration.name} (${integration.provider})`, providerType: integration.provider, via: 'integration-deleted',
    });
  }

  /** Turn these cloud devices into direct ones and close their cloud alerts. @returns {Promise<number>} how many */
  async releaseDevices(devices, ownerId, { label, providerType, via }) {
    const prisma = getPrisma();
    let released = 0;
    for (const device of devices) {
      // The switch's own answer about its cloud (switch-rest) stays; what the
      // cloud told us about ownership no longer applies.
      const fromCloud = device.cloudManagedSource !== 'switch-rest';
      try {
        const { count } = await prisma.device.updateMany({
          where: { id: device.id, managementMode: 'cloud', cloudIntegrationId: ownerId },
          data: {
            managementMode: 'direct',
            cloudIntegrationId: null,
            // Not null-able; with no ping status the display falls back to it.
            cloudStatus: 'offline',
            ...(fromCloud && {
              cloudConnectionStatus: null, cloudManaged: null, cloudManagedSource: null, cloudManagedCheckedAt: null,
            }),
          },
        });
        if (!count) continue; // changed by someone else meanwhile
      } catch (error) {
        logger.warn(`Could not release ${device.name} from ${label}: ${error.message}`);
        continue;
      }
      released++;
      await deviceEvents.recordStateIfChanged(device, 'cloud.', 'removed', 'cloud', {
        previous: device.cloudStatus,
        via,
        provider: providerType || null,
        integrationName: label,
      });
      const subject = { subjectKey: device.id, deviceId: device.id };
      alertService.clear('device.cloud-offline', subject);
      alertService.clear('device.cloud-config', subject);
      logger.info(`${device.name} is no longer in ${label}; now a direct device`, { deviceId: device.id, serial: device.serial });
    }
    return released;
  }

  /** @deprecated Use syncDevicesFromCloud(); kept as an alias for one release. */
  async syncDevicesFromAruba() {
    return this.syncDevicesFromCloud();
  }

  /**
   * A cloud status change sync saw first (the status refresh usually does)
   * becomes a `cloud.<status>` DeviceEvent, like the refresh's, so the
   * device's history has no gap. A new device records its first status.
   */
  recordCloudTransition(device, normalized) {
    if (!normalized.status || normalized.status === device.cloudStatus) return;
    deviceEvents.recordStateIfChanged(device, 'cloud.', normalized.status, 'cloud', { via: 'sync' });
  }

  /** Upsert one NormalizedCloudDevice, stamping its owning integration. */
  async upsertCloudDevice(normalized, cloudIntegrationId) {
    if (!normalized.serial) {
      // Cloud devices are matched by serial; without one there is nothing to key on.
      throw new Error(`Cloud device "${normalized.name || 'unnamed'}" has no serial; skipped`);
    }
    const prisma = getPrisma();
    const existingDevice = await prisma.device.findUnique({
      where: { serial: normalized.serial },
    });
    // A device added by hand (no serial) that this cloud now reports: adopt
    // it rather than create a duplicate, but only on proof, i.e. exactly one
    // serial-less row with the same MAC. Weaker matches (IP, name) are left
    // to findDuplicateGroups() and a person.
    const adoptable = existingDevice ? null : await this.findAdoptableDevice(normalized.macAddress);

    const current = existingDevice || adoptable;
    const deviceData = {
      name: normalized.name,
      type: normalized.type,
      vendor: normalized.vendor,
      platform: normalized.platform,
      model: normalized.model,
      macAddress: normalized.macAddress,
      location: normalized.site || null,
      cloudStatus: normalized.status,
      managementMode: 'cloud',
      cloudIntegrationId,
      // A provider that couldn't read live stats this time reports no IP or
      // firmware; keep the known values (losing the IP would also cut off
      // local reads such as NETCONF backups).
      ...(normalized.ipAddress && { ipAddress: normalized.ipAddress }),
      ...(normalized.firmwareVersion && { firmwareVersion: normalized.firmwareVersion }),
      // Never clear a lastSeen that ping or the live monitor recorded.
      ...(normalized.lastSeen && { lastSeen: normalized.lastSeen }),
      cloudCheckedAt: new Date(),
      ...((normalized.status === 'online' || normalized.lastSeen) && {
        cloudLastSeen: normalized.lastSeen || new Date(),
      }),
      ...this.cloudManagedFields(normalized, current),
      // Merged, so keys other writers keep in metadata survive a sync.
      metadata: { ...(isPlainObject(current?.metadata) ? current.metadata : {}), ...(normalized.metadata || {}) },
    };

    if (existingDevice) {
      await this.updateDevice(existingDevice.id, deviceData);
      this.recordCloudTransition(existingDevice, normalized);
      this.alertCloudStatus(existingDevice.id, existingDevice.name, normalized);
      this.alertCloudConfig(existingDevice.id, existingDevice.name, normalized);
      return 'updated';
    }
    if (adoptable) {
      // Keep the name the user gave it; everything else comes from the cloud.
      const { name: _cloudName, ...adopted } = deviceData;
      await this.updateDevice(adoptable.id, { serial: normalized.serial, ...adopted });
      this.recordCloudTransition(adoptable, normalized);
      this.alertCloudStatus(adoptable.id, adoptable.name, normalized);
      this.alertCloudConfig(adoptable.id, adoptable.name, normalized);
      logger.info('Cloud sync adopted an existing device by MAC', {
        deviceId: adoptable.id, serial: normalized.serial, mac: normalizeMac(normalized.macAddress),
      });
      return 'adopted';
    }
    const created = await this.createDevice({ serial: normalized.serial, ...deviceData });
    if (created?.id) {
      this.recordCloudTransition({ ...created, cloudStatus: null }, normalized);
      this.alertCloudStatus(created.id, created.name, normalized);
      this.alertCloudConfig(created.id, created.name, normalized);
    }
    return 'created';
  }

  /**
   * Cloud-ownership fields a provider reported, if any. A switch's own answer
   * (the AOS-CX Central probe, source switch-rest) outranks the cloud's
   * inventory, so sync never overwrites it.
   */
  cloudManagedFields(normalized, current) {
    const fields = {};
    if (normalized.cloudConnectionStatus && current?.cloudManagedSource !== 'switch-rest') {
      fields.cloudConnectionStatus = normalized.cloudConnectionStatus;
    }
    if (typeof normalized.cloudManaged === 'boolean' && current?.cloudManagedSource !== 'switch-rest') {
      fields.cloudManaged = normalized.cloudManaged;
      fields.cloudManagedSource = normalized.cloudManagedSource || 'cloud-inventory';
      fields.cloudManagedCheckedAt = new Date();
    }
    return fields;
  }

  /**
   * Open or clear device.cloud-offline from the status sync just saw. Called
   * on every sync, so a device that stays offline doesn't count again.
   */
  alertCloudStatus(deviceId, name, normalized) {
    const subject = { subjectKey: deviceId, deviceId };
    if (normalized.status === 'offline') {
      alertService.raise('device.cloud-offline', {
        ...subject,
        title: `${name || normalized.name} is offline in the cloud`,
        message: 'Its cloud management plane reports the device offline.',
        data: { serial: normalized.serial },
      }, { bump: false });
    } else {
      alertService.clear('device.cloud-offline', subject);
    }
  }

  /**
   * Open or clear device.cloud-config from the cloud's config sync state.
   * Only an online device opens one (an offline device's config can't be in
   * sync); a state that means neither (`configInSync: null`) changes nothing.
   * @param {{ status, configInSync, configStatus?, metadata?, serial? }} report
   */
  alertCloudConfig(deviceId, name, report) {
    const subject = { subjectKey: deviceId, deviceId };
    if (report.configInSync === true) {
      alertService.clear('device.cloud-config', subject);
    } else if (report.configInSync === false && report.status === 'online') {
      const state = report.configStatus ?? report.metadata?.configStatus;
      alertService.raise('device.cloud-config', {
        ...subject,
        title: `${name || report.name} config is out of sync`,
        message: `Its cloud reports the device is not running the config the cloud intends${state ? ` ("${state}")` : ''}.`,
        data: { serial: report.serial, configStatus: state || null },
      }, { bump: false });
    }
  }

  /** The single serial-less device with this MAC, or null (none, or ambiguous). */
  async findAdoptableDevice(macAddress) {
    const mac = normalizeMac(macAddress);
    if (!mac) return null;
    const candidates = await getPrisma().device.findMany({
      // Never a watched device: it is only pinged, and adopting it would make it cloud gear again.
      where: { serial: null, macAddress: { not: null }, type: { not: WATCHED_TYPE } },
      select: { id: true, name: true, macAddress: true, metadata: true, cloudManagedSource: true },
    });
    const matches = candidates.filter((d) => normalizeMac(d.macAddress) === mac);
    return matches.length === 1 ? matches[0] : null;
  }

  /**
   * @param {string} [integrationId] - sync only this cloud integration;
   *   omit to sync every active one.
   */
  async queueDeviceSync(integrationId = null) {
    try {
      const { getQueue } = require('../config/bull');
      const deviceSyncQueue = getQueue('deviceSync');

      const job = await deviceSyncQueue.add('syncDevices', { integrationId }, {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 5000,
        },
      });

      logger.success('Device sync job queued', { jobId: job.id });
      return job;
    } catch (error) {
      logger.error('Queue device sync error', { error: error.message, stack: error.stack });
      throw error;
    }
  }

  async getDeviceGroups() {
    try {
      const prisma = getPrisma();

      const groups = await prisma.deviceGroup.findMany({
        include: {
          devices: {
            select: {
              id: true,
              name: true,
              serial: true,
              type: true,
              pingStatus: true, checkStatus: true,
              cloudStatus: true,
              managementMode: true,
            },
          },
          _count: {
            select: {
              devices: true,
              automations: true,
            },
          },
        },
        orderBy: { name: 'asc' },
      });

      // Map pingStatus to status for each device in the groups
      return groups.map(group => ({
        ...group,
        devices: group.devices.map(device => ({
          ...device,
          status: effectiveStatus(device),
        })),
      }));
    } catch (error) {
      logger.error('Get device groups error', { error: error.message, stack: error.stack });
      throw error;
    }
  }

  async createDeviceGroup(groupData) {
    try {
      const prisma = getPrisma();

      const group = await prisma.deviceGroup.create({
        data: {
          name: groupData.name,
          description: groupData.description,
          devices: {
            connect: (groupData.deviceIds || []).map(id => ({ id })),
          },
        },
        include: {
          devices: {
            select: {
              id: true,
              name: true,
              serial: true,
              type: true,
            },
          },
        },
      });

      logger.success('Device group created', { groupId: group.id, name: group.name });
      return group;
    } catch (error) {
      logger.error('Create device group error', { error: error.message, stack: error.stack });
      throw groupNameTaken(error, groupData.name);
    }
  }

  async updateDeviceGroup(groupId, updateData) {
    try {
      const prisma = getPrisma();

      const updatePayload = {
        name: updateData.name,
        description: updateData.description,
      };

      if (updateData.deviceIds !== undefined) {
        updatePayload.devices = {
          set: updateData.deviceIds.map(id => ({ id })),
        };
      }

      const group = await prisma.deviceGroup.update({
        where: { id: groupId },
        data: updatePayload,
        include: {
          devices: {
            select: {
              id: true,
              name: true,
              serial: true,
              type: true,
            },
          },
        },
      });

      logger.success('Device group updated', { groupId, changes: Object.keys(updateData) });
      return group;
    } catch (error) {
      logger.error('Update device group error', { error: error.message, stack: error.stack });
      throw groupNameTaken(error, updateData.name);
    }
  }

  /**
   * Add devices to a group and take others out, leaving the other members as
   * they are (the Devices table's bulk action). Unknown device ids are a 404.
   * @returns {Promise<{ id, name, deviceCount }>}
   */
  async updateGroupMembers(groupId, { add = [], remove = [] } = {}) {
    const group = await getPrisma().deviceGroup.update({
      where: { id: groupId },
      data: {
        devices: {
          ...(add.length && { connect: add.map((id) => ({ id })) }),
          ...(remove.length && { disconnect: remove.map((id) => ({ id })) }),
        },
      },
      select: { id: true, name: true, _count: { select: { devices: true } } },
    });
    logger.success('Device group members changed', { groupId, added: add.length, removed: remove.length });
    return { id: group.id, name: group.name, deviceCount: group._count.devices };
  }

  async deleteDeviceGroup(groupId) {
    try {
      const prisma = getPrisma();

      await prisma.deviceGroup.delete({
        where: { id: groupId },
      });

      logger.success('Device group deleted', { groupId });
    } catch (error) {
      logger.error('Delete device group error', { error: error.message, stack: error.stack });
      throw error;
    }
  }
}

module.exports = new DeviceService();
// Kept equal to constants/device-view.js SORT_KEYS (tested).
module.exports.SORT_KEYS = Object.keys(SORT_FIELDS);