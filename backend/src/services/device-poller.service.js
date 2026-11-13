const CXSwitchAPI = require('./device-api/cx-switch-api');
const settingsService = require('./settings.service');
const sshDeviceService = require('./ssh-device.service');
const JunosAPI = require('./device-api/junos-api');
const NetconfClient = require('./device-api/netconf-client');
const { isCxRestCapable, detectPlatform } = require('../utils/device-platform');
const { resolveTransport } = require('../utils/transport-router');
const { getPrisma } = require('../config/database');
const { cxFirmwareImages, runningVersion } = require('../utils/firmware-images');
const { debugLog, Services } = require('../utils/debug-logger');
const { parseShowVersion } = require('../utils/ios-cli');
const { normalizeMac, normalizeSerial } = require('../utils/device-key');
const deviceGate = require('../utils/device-gate');
const { mapPool } = require('../utils/pool');

// Devices polled at once by one POST /devices/poll.
const POLL_CONCURRENCY = 4;

// Create service-specific logger
const logger = debugLog.createLogger(Services.DEVICE);

/**
 * Device Poller Service
 *
 * A modular service for polling device-specific information directly from devices.
 * This is separate from Aruba Central APIs and uses device-specific credentials.
 *
 * Architecture:
 * - Base service handles common operations (authentication, HTTP requests, error handling)
 * - Poller modules implement specific data collection (firmware, config, stats, etc.)
 * - Supports bulk device polling with parallel execution
 */
class DevicePollerService {
  constructor() {
    // Registry of available pollers
    this.pollers = new Map();

    // Register built-in pollers
    this.registerPoller('firmware', this.firmwarePoller.bind(this));
    this.registerPoller('system', this.systemPoller.bind(this));
    this.registerPoller('backup', this.backupPoller.bind(this));
    this.registerPoller('login-sessions', this.loginSessionsPoller.bind(this));
    this.registerPoller('central-status', this.centralStatusPoller.bind(this));
  }

  /**
   * Register a new poller module
   * @param {string} name - Poller name
   * @param {Function} pollerFunction - Async function that polls device
   */
  registerPoller(name, pollerFunction) {
    this.pollers.set(name, pollerFunction);
    logger.info(`Registered poller: ${name}`);
  }

  /**
   * Poll multiple devices using a specific poller
   * @param {string} pollerName - Name of the poller to use
   * @param {Array<string>} deviceIds - Array of device IDs to poll
   * @returns {Promise<Array>} Array of poll results
   */
  async pollDevices(pollerName, deviceIds) {
    try {
      const poller = this.pollers.get(pollerName);

      if (!poller) {
        throw new Error(`Poller '${pollerName}' not found. Available pollers: ${Array.from(this.pollers.keys()).join(', ')}`);
      }

      logger.progress(`Polling ${deviceIds.length} device(s) with ${pollerName} poller`);

      // A few devices at a time: every poll is a login to a switch plus
      // database reads, and the request may name the whole fleet.
      const results = await mapPool(deviceIds, POLL_CONCURRENCY, (deviceId) => this.pollDevice(poller, deviceId));

      // Transform results
      const pollResults = results.map((result, index) => {
        if (result.status === 'fulfilled') {
          return {
            deviceId: deviceIds[index],
            success: true,
            data: result.value,
            timestamp: new Date().toISOString(),
          };
        } else {
          return {
            deviceId: deviceIds[index],
            success: false,
            error: result.reason.message || 'Unknown error',
            timestamp: new Date().toISOString(),
          };
        }
      });

      const successCount = pollResults.filter(r => r.success).length;
      const failureCount = pollResults.filter(r => !r.success).length;

      logger.success(`Polling completed: ${successCount} succeeded, ${failureCount} failed`);

      return pollResults;
    } catch (error) {
      logger.error('Poll devices error', { error: error.message, pollerName });
      throw error;
    }
  }

  /**
   * Poll a single device with a specific poller
   * @param {Function} poller - Poller function
   * @param {string} deviceId - Device ID
   * @returns {Promise<Object>} Poll result
   */
  async pollDevice(poller, deviceId) {
    try {
      // Get device information
      const prisma = getPrisma();
      const device = await prisma.device.findUnique({
        where: { id: deviceId },
      });

      if (!device) {
        throw new Error(`Device not found: ${deviceId}`);
      }

      if (!device.ipAddress) {
        throw new Error(`Device ${device.name} has no IP address configured`);
      }

      // Get device credentials
      const credentials = await settingsService.getDeviceCredentialsForUse(deviceId);

      if (!credentials) {
        throw new Error(`No credentials found for device ${device.name}`);
      }

      // Execute the poller
      const result = await poller(device, credentials);

      return result;
    } catch (error) {
      logger.error('Poll device error', { deviceId, error: error.message });
      throw error;
    }
  }

  /**
   * Run fn(api) inside one AOS-CX REST session, then log out. AOS-CX REST
   * only accepts cookie sessions (HTTP Basic is refused with 401 on 10.16),
   * and sessions per user are few, so every call logs out when done.
   * @param {Object} device - Device row
   * @param {Object} credentials - Decrypted credentials
   * @param {Function} fn - async (api: CXSwitchAPI) => result
   */
  async withCxSession(device, credentials, fn) {
    // One of the device's few session slots (utils/device-gate.js).
    return deviceGate.run(device, async () => {
      const api = new CXSwitchAPI(device, credentials);
      try {
        await api.login();
        return await fn(api);
      } finally {
        await api.logout().catch(() => {});
      }
    });
  }

  /**
   * Where a firmware/system poll reads from, per the transport router's
   * 'poll' order: { transport: 'cx-rest' } (the caller reads over its CX
   * session), { transport: 'netconf', info } (Junos), or { transport: 'ssh',
   * text } (`show version`). A cloud-managed device is never SSHed; when no
   * local read is possible its versions come from cloud sync instead.
   */
  async readVersion(device, credentials) {
    const tried = [];
    for (const transport of resolveTransport(device, 'poll')) {
      if (transport === 'device-rest') {
        if (isCxRestCapable(device)) return { transport: 'cx-rest' };
        if (detectPlatform(device) === 'junos') {
          try {
            return { transport: 'netconf', info: await new JunosAPI(device, credentials).getDeviceInfo() };
          } catch (error) {
            if (error.code !== NetconfClient.NETCONF_UNAVAILABLE) throw error;
            tried.push('NETCONF (not enabled on the device)');
            continue;
          }
        }
        tried.push(`device API (no client for platform "${detectPlatform(device)}")`);
      } else if (transport === 'ssh') {
        return { transport: 'ssh', text: await sshDeviceService.getVersion(device, credentials) };
      } else if (transport === 'cloud') {
        tried.push('cloud (versions come from cloud sync)');
      }
    }
    throw new Error(`No local transport can poll "${device.name}"${tried.length ? `: ${tried.join('; ')}` : ''}`);
  }

  /**
   * Firmware Poller Module
   * Polls firmware information from AOS-CX switches (REST) or other direct
   * devices via SSH `show version`.
   * @param {Object} device - Device object from database
   * @param {Object} credentials - Decrypted credentials
   * @returns {Promise<Object>} Firmware information
   */
  async firmwarePoller(device, credentials) {
    try {
      logger.progress(`Polling firmware info from ${device.name} (${device.ipAddress})`);

      const version = await this.readVersion(device, credentials);
      if (version.transport === 'netconf') {
        const { info } = version;
        await this.recordFirmware(device, { version: info.version });
        return { transport: 'netconf', primary_version: info.version, model: info.model, hostname: info.hostname };
      }
      if (version.transport === 'ssh') {
        // The raw `show version` text for CLI-only devices.
        const parsed = this.parseVersionFromText(version.text);
        await this.recordFirmware(device, { version: parsed });
        const identity = await this.recordIdentity(device, version.text);
        return {
          transport: 'ssh',
          raw_version: version.text,
          primary_version: parsed,
          ...(identity ? { model: identity.model, hostname: identity.hostname } : {}),
        };
      }

      const firmwareData = await this.withCxSession(device, credentials,
        (api) => api.makeAuthenticatedRequest('GET', '/firmware'));

      // AOS-CX names the running version current_version (live capture:
      // tests/fixtures/aos-cx-live/firmware.json).
      const images = cxFirmwareImages(firmwareData);
      const result = {
        booted_image: firmwareData.booted_image || null,
        default_image: firmwareData.default_image || null,
        current_version: firmwareData.current_version || null,
        primary_version: firmwareData.primary_version || null,
        secondary_version: firmwareData.secondary_version || null,
        images,
        firmwareVersion: runningVersion(images),
      };
      await this.recordFirmware(device, { images, version: result.firmwareVersion });

      logger.success(`Firmware info retrieved from ${device.name}`, {
        primary: result.primary_version,
        secondary: result.secondary_version,
        booted: result.booted_image,
      });

      return result;
    } catch (error) {
      logger.error(`Firmware polling failed for ${device.name}`, { error: error.message });
      throw error;
    }
  }

  /**
   * Keep what a poll read on the device row: the boot images (when the
   * platform reports them) and the running version, so the device page and
   * the Firmware page's recorded versions don't need a live poll. Best
   * effort: a failed write is logged and never fails the poll.
   * @param {Object} device - Device row
   * @param {{ images?: Object|null, version?: string|null }} read
   */
  async recordFirmware(device, { images, version } = {}) {
    const data = {};
    if (images) data.firmwareImages = images;
    if (version && version !== device.firmwareVersion) data.firmwareVersion = version;
    if (!Object.keys(data).length) return;
    try {
      await getPrisma().device.update({ where: { id: device.id }, data });
    } catch (error) {
      logger.warn(`Could not store firmware read for ${device.name}`, { error: error.message });
    }
  }

  /**
   * Fill in what `show version` says about the switch itself (Cisco IOS /
   * IOS-XE): model, serial and base MAC, each only where the row has none, so
   * a hand-added switch gets them on its first poll and nothing a user or a
   * cloud set is overwritten. Best effort, like recordFirmware.
   * @returns {Promise<Object|null>} the parsed identity, or null for other platforms
   */
  async recordIdentity(device, versionText) {
    if (detectPlatform(device) !== 'ios-xe') return null;
    const info = parseShowVersion(versionText);
    const data = {};
    if (info.model && (!device.model || /^unknown$/i.test(device.model.trim()))) data.model = info.model;
    const mac = normalizeMac(info.mac);
    if (mac && !device.macAddress) data.macAddress = mac;
    const serial = normalizeSerial(info.serial);
    if (serial && !device.serial) data.serial = serial;
    if (!Object.keys(data).length) return info;
    const prisma = getPrisma();
    try {
      await prisma.device.update({ where: { id: device.id }, data });
    } catch (error) {
      // Most likely the serial is already another row's (it is unique): keep
      // the rest. The shared MAC then shows the pair as possible duplicates.
      logger.warn(`Could not store identity read for ${device.name}`, { error: error.message });
      delete data.serial;
      if (Object.keys(data).length) {
        await prisma.device.update({ where: { id: device.id }, data }).catch(() => {});
      }
    }
    return info;
  }

  /**
   * System Poller Module
   * Polls system information from AOS-CX switches
   * @param {Object} device - Device object from database
   * @param {Object} credentials - Decrypted credentials
   * @returns {Promise<Object>} System information
   */
  async systemPoller(device, credentials) {
    try {
      logger.progress(`Polling system info from ${device.name} (${device.ipAddress})`);

      const version = await this.readVersion(device, credentials);
      if (version.transport === 'netconf') {
        const { info } = version;
        await this.recordFirmware(device, { version: info.version });
        return { transport: 'netconf', hostname: info.hostname, platform_name: info.model, software_version: info.version };
      }
      if (version.transport === 'ssh') {
        // CLI-only devices: the raw `show version` text.
        const parsed = this.parseVersionFromText(version.text);
        await this.recordFirmware(device, { version: parsed });
        const identity = await this.recordIdentity(device, version.text);
        return {
          transport: 'ssh',
          hostname: identity?.hostname || null,
          platform_name: identity?.model || null,
          software_version: parsed,
          raw_version: version.text,
        };
      }

      // The boot images ride along in the same session (best effort), so the
      // device page's Image Information card stays current without a second
      // session; CX allows only a few per user.
      let firmwareData = null;
      const systemData = await this.withCxSession(device, credentials, async (api) => {
        const system = await api.makeAuthenticatedRequest('GET', '/system?depth=1');
        try {
          firmwareData = await api.makeAuthenticatedRequest('GET', '/firmware');
        } catch (error) {
          logger.warn(`Firmware read failed for ${device.name}`, { error: error.message });
        }
        return system;
      });
      const images = cxFirmwareImages(firmwareData);

      // Extract relevant fields (common fields returned by /system endpoint)
      const result = {
        hostname: systemData.hostname || null,
        platform_name: systemData.platform_name || null,
        software_version: systemData.software_version || null,
        software_info: systemData.software_info || null,
        mgmt_intf_status: systemData.mgmt_intf_status || null,
        boot_time: systemData.boot_time || null,
        usb_status: systemData.usb_status || null,
        timezone: systemData.timezone || null,
        contact: systemData.contact || null,
        location: systemData.location || null,
        description: systemData.description || null,
        firmware_images: images,
      };
      await this.recordFirmware(device, { images, version: runningVersion(images) || result.software_version });

      logger.success(`System info retrieved from ${device.name}`, {
        hostname: result.hostname,
        platform: result.platform_name,
        version: result.software_version,
      });

      return result;
    } catch (error) {
      logger.error(`System polling failed for ${device.name}`, { error: error.message });
      throw error;
    }
  }

  /**
   * Backup Poller Module
   * Retrieves configuration backup from AOS-CX switches
   * @param {Object} device - Device object from database
   * @param {Object} credentials - Decrypted credentials
   * @returns {Promise<Object>} Configuration data
   */
  async backupPoller(device, credentials) {
    try {
      logger.progress(`Polling configuration backup from ${device.name} (${device.ipAddress})`);

      if (!this.isCxRestSwitch(device)) {
        throw new Error(`Backup polling reads AOS-CX switches over REST only; use a config backup for ${device.name}`);
      }

      // The REST config database (running + startup JSON), and the running
      // config as CLI text: /configs/running-config with Accept: text/plain
      // returns exactly what `show running-config` prints (verified on
      // ML.10.16). The CLI form is what a person can paste back; the JSON is
      // what REST can restore. The CLI read is best-effort so a firmware that
      // lacks it still yields the JSON backup.
      const [runningConfig, startupConfig, cli] = await this.withCxSession(device, credentials, (api) => Promise.all([
        api.makeAuthenticatedRequest('GET', '/fullconfigs/running-config'),
        api.makeAuthenticatedRequest('GET', '/fullconfigs/startup-config'),
        api.makeAuthenticatedRequest('GET', '/configs/running-config', null, { accept: 'text/plain' })
          .then((text) => ({ text }), (error) => ({ error })),
      ]));

      let runningConfigCli = null;
      let runningConfigCliError = null;
      if (cli.error) {
        runningConfigCliError = cli.error.message;
      } else if (typeof cli.text === 'string' && cli.text.trim()) {
        runningConfigCli = cli.text;
      } else {
        runningConfigCliError = 'the switch did not return CLI text';
      }
      if (runningConfigCliError) {
        logger.warn(`CLI running-config unavailable from ${device.name}: ${runningConfigCliError}`);
      }

      const result = {
        running_config: runningConfig,
        running_config_cli: runningConfigCli,
        running_config_cli_error: runningConfigCliError,
        startup_config: startupConfig,
        backed_up_at: new Date().toISOString(),
      };

      logger.success(`Configuration backup retrieved from ${device.name}`, {
        running_config_size: JSON.stringify(runningConfig).length,
        running_config_cli_size: runningConfigCli ? runningConfigCli.length : 0,
        startup_config_size: JSON.stringify(startupConfig).length,
      });

      return result;
    } catch (error) {
      logger.error(`Backup polling failed for ${device.name}`, { error: error.message });
      throw error;
    }
  }

  /**
   * Login Sessions Poller Module
   * Polls active login sessions from AOS-CX switches
   * @param {Object} device - Device object from database
   * @param {Object} credentials - Decrypted credentials
   * @returns {Promise<Object>} Active login sessions
   */
  async loginSessionsPoller(device, credentials) {
    try {
      logger.progress(`Polling login sessions from ${device.name} (${device.ipAddress})`);

      if (!this.isCxRestSwitch(device)) {
        throw new Error(`Login sessions polling reads AOS-CX switches over REST only (${device.name} is not one)`);
      }

      try {
        // Try to get login sessions - the exact endpoint may vary by firmware version
        const sessionsData = await this.withCxSession(device, credentials,
          (api) => api.makeAuthenticatedRequest('GET', '/system/users?depth=2'));

        const result = {
          users: sessionsData,
          session_count: Object.keys(sessionsData || {}).length,
          polled_at: new Date().toISOString(),
        };

        logger.success(`Login sessions retrieved from ${device.name}`, {
          session_count: result.session_count,
        });

        return result;
      } catch (apiError) {
        // If the endpoint doesn't exist, provide informative error
        if (apiError.message.includes('404')) {
          throw new Error('Login sessions endpoint not available on this device/firmware version. Try using CLI command "show users" instead.');
        }
        throw apiError;
      }
    } catch (error) {
      logger.error(`Login sessions polling failed for ${device.name}`, { error: error.message });
      throw error;
    }
  }

  /**
   * Central Status Poller Module
   * Reads the switch's own view of its Aruba Central relationship from the
   * AOS-CX `system/aruba_central` REST resource (the data behind
   * `show aruba-central`). AOS-CX 10.15+ also exposes an equivalent
   * `hpe_anw_central` resource, which we fall back to.
   * @param {Object} device - Device object from database
   * @param {Object} credentials - Decrypted credentials
   * @returns {Promise<Object>} Normalized Central state (see normalizeCentralStatus)
   */
  async centralStatusPoller(device, credentials) {
    if (!this.canProbeCentralStatus(device)) {
      throw new Error('Central status is only readable from AOS-CX switches via REST');
    }

    logger.progress(`Polling Aruba Central status from ${device.name} (${device.ipAddress})`);
    // getCentralStatus() tries aruba_central, then the 10.15+ hpe_anw_central.
    const raw = await this.withCxSession(device, credentials, (api) => api.getCentralStatus());

    const result = this.normalizeCentralStatus(raw);
    logger.success(`Central status retrieved from ${device.name}`, {
      enabled: result.enabled,
      connectionStatus: result.connectionStatus,
      centralManaged: result.centralManaged,
    });
    return result;
  }

  /**
   * Can we read Central status from this device over CX REST? Same test as
   * isCxRestSwitch.
   */
  canProbeCentralStatus(device) {
    return this.isCxRestSwitch(device);
  }

  /**
   * Is this a switch we may log in to over AOS-CX REST? True for classified
   * AOS-CX switches and for unclassified Aruba switches (which this codebase
   * keeps on REST transport by default); false for AOS-S, other vendors'
   * switches, and non-switch devices.
   */
  isCxRestSwitch(device) {
    if (device?.type !== 'switch') return false;
    // Vendor-aware: a Junos or IOS-XE switch never gets a CX REST login,
    // whatever its model string looks like.
    const platform = detectPlatform(device);
    return platform === 'aos-cx' || (platform === 'unknown' && (device.vendor || 'aruba') === 'aruba');
  }

  /**
   * Normalize the aruba_central / hpe_anw_central resource into the fields we
   * persist. Attribute names vary across firmware - a real 10.10-era payload
   * uses an inverted `disable` flag and nests connection state:
   *   { disable: false, central_source: 'activate', location: 'device-...',
   *     status: { central_connection: 'connected', ... } }
   * Newer firmware may expose enable/connection_status/mode directly.
   *
   * centralManaged semantics (config-write ownership):
   *   false - Central disabled on the switch, or connected in monitor mode
   *   true  - Central enabled and connected (conservative: treat as managed
   *           unless the switch explicitly reports monitor mode)
   *   null  - Central enabled but not currently connected, or undeterminable
   */
  normalizeCentralStatus(raw = {}) {
    const status = (raw.status && typeof raw.status === 'object') ? raw.status : {};
    const pick = (...keys) => {
      for (const key of keys) {
        if (raw[key] !== undefined && raw[key] !== null) return raw[key];
        if (status[key] !== undefined && status[key] !== null) return status[key];
      }
      return null;
    };

    let enableValue = pick('enable', 'enabled', 'admin_state');
    if (enableValue === null && typeof raw.disable === 'boolean') {
      enableValue = !raw.disable; // 10.10-era inverted flag
    }
    const enableKnown = enableValue !== null;
    const enabled = enableValue === true || enableValue === 'enabled' || enableValue === 'true';
    const connectionStatus = pick('central_connection', 'connection_status', 'central_connection_status') ||
      (enableKnown && !enabled ? 'disabled' : 'unknown');
    const connected = String(connectionStatus).toLowerCase() === 'connected';
    const mode = pick('mode', 'management_mode', 'config_mode');
    const monitorOnly = mode !== null && String(mode).toLowerCase().includes('monitor');

    let centralManaged;
    if (monitorOnly || (enableKnown && !enabled)) {
      centralManaged = false;
    } else if (connected) {
      centralManaged = true;
    } else {
      // Enabled but not connected, or the resource had no recognizable
      // enable attribute (firmware variation) - can't tell.
      centralManaged = null;
    }

    return {
      enabled,
      connectionStatus,
      mode,
      centralManaged,
      location: pick('central_location', 'location'),
      source: pick('source', 'central_source'),
      raw,
    };
  }

  /**
   * Probe a CX switch's Central status and persist it onto the Device row.
   * Best-effort by design: callers piggyback this on other operations
   * (connection tests, config backups), so failures are logged, not thrown.
   * @param {Object} device - Device row (needs id, name, ipAddress, type, model, metadata)
   * @param {Object} credentials - Decrypted credentials
   * @returns {Promise<Object|null>} Normalized status, or null if the probe failed
   */
  async refreshCentralStatus(device, credentials) {
    if (!this.canProbeCentralStatus(device) || !device.ipAddress || !credentials) return null;

    try {
      const status = await this.centralStatusPoller(device, credentials);
      const prisma = getPrisma();
      const data = {
        cloudConnectionStatus: status.connectionStatus,
        cloudManagedSource: 'switch-rest',
        cloudManagedCheckedAt: new Date(),
      };
      // An inconclusive probe (enabled but not connected right now) shouldn't
      // erase a previously determined ownership state - keep the old value.
      if (status.centralManaged !== null) {
        data.cloudManaged = status.centralManaged;
      }
      await prisma.device.update({ where: { id: device.id }, data });
      return status;
    } catch (error) {
      logger.warn(`Central status probe failed for ${device.name}`, { error: error.message });
      return null;
    }
  }

  /**
   * Best-effort extraction of a version string from `show version` output
   * across AOS-S / AOS-CX / IOS-like formats. Boot ROM lines are skipped: a
   * real 2930F prints "Boot ROM Version: WC.16.01.0010" after its firmware.
   */
  parseVersionFromText(text) {
    if (!text) return null;
    const body = text.split('\n').filter((line) => !/boot\s*rom/i.test(line)).join('\n');
    const patterns = [
      /Cisco IOS[^\n]*?Version\s+([^,\s]+)/i,  // Cisco: 15.0(1)SE2, 16.12.04
      /\b([A-Z]{2}\.\d{2}\.\d{2}\.\d{4})\b/,   // HPE: WC.16.11.0015, FL.10.16.1006
      /Version[:\s]+([A-Za-z0-9._-]+)/i,
      /revision\s*:\s*([A-Za-z0-9._-]+)/i,
      /\b(\d+\.\d+\.\d+[A-Za-z0-9._-]*)\b/,   // generic semver-ish
    ];
    for (const re of patterns) {
      const match = re.exec(body);
      if (match) return match[1];
    }
    return null;
  }

  /**
   * Get list of available pollers
   * @returns {Array<string>} Array of poller names
   */
  getAvailablePollers() {
    return Array.from(this.pollers.keys());
  }
}

module.exports = new DevicePollerService();
