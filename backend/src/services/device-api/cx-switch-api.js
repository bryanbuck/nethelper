const axios = require('axios');
const https = require('https');
const WebSocket = require('ws');
const BaseDeviceAPI = require('./base-device-api');
const cxLive = require('./cx-live');
const cxStp = require('./cx-stp');
const { rejectedMessage } = require('../../utils/credential-errors');
const { normalizePortName } = require('../topology/neighbor');
const cxTopology = require('../topology/parsers/aos-cx');
const { parseCxVlans } = require('../topology/parsers/aos-cx-vlans');
const { parseCxVxlan, vxlanInterfaceNames } = require('../topology/parsers/aos-cx-vxlan');
const { parseCxDefaultRoutes } = require('../topology/parsers/aos-cx-routes');
const logger = require('../../utils/logger');

// One REST version for every call (login, requests, logout, notifications).
// 10.10 is served by AOS-CX 10.10 and later; checked against ML.10.16.
const CX_REST_VERSION = '10.10';
// Login and logout answer at once on a healthy switch; never wait the full request timeout.
const LOGIN_TIMEOUT_MS = 15000;

/**
 * Aruba CX Switch API Implementation
 *
 * Implements the BaseDeviceAPI interface for Aruba CX switches running AOS-CX.
 * Handles cookie-based authentication with CSRF token support.
 *
 * API Documentation: https://developer.arubanetworks.com/aoscx/docs/introduction
 *
 * Authentication:
 * - Uses session cookies for state management
 * - Requires CSRF token for firmware v10.09+
 * - Login endpoint: /rest/v{version}/login
 * - Logout endpoint: /rest/v{version}/logout
 *
 * Sessions are a scarce resource on AOS-CX (a handful per user), so
 * long-lived callers (services/live/) keep one instance per device and reuse
 * its session rather than logging in per request.
 */
class CXSwitchAPI extends BaseDeviceAPI {
  constructor(device, credentials) {
    super('cx_switch', device, credentials);

    // API version to use (can be overridden)
    this.apiVersion = CX_REST_VERSION;

    // HTTP agent that ignores self-signed certificates (typical in network devices)
    this.httpsAgent = new https.Agent({
      rejectUnauthorized: false,
    });

    // No answer within this long fails the request. Without it a switch that
    // went silent held its caller (a monitor's resync, a collection worker)
    // until TCP gave up, which can take many minutes.
    const configured = parseInt(process.env.CX_REST_TIMEOUT, 10);
    this.requestTimeout = configured > 0 ? configured : 30000;

    // Session storage
    this.sessionCookie = null;
    this.csrfToken = null;
  }

  /**
   * Login to CX switch
   * @returns {Promise<Object>} Login result with session info
   */
  async login() {
    try {
      this.validateCredentials();

      const baseUrl = this.getBaseUrl();
      const loginUrl = `${baseUrl}/rest/v${this.apiVersion}/login`;

      logger.debug('Attempting CX switch login', {
        device: this.device.name,
        ipAddress: this.device.ipAddress,
        username: this.credentials.username,
        apiVersion: this.apiVersion,
      });

      // Form body, not query string: a password in the URL ends up in the
      // switch's (and any proxy's) access logs.
      const params = new URLSearchParams({
        username: this.credentials.username,
        password: this.credentials.password,
      });

      // Make login request
      const response = await axios.post(
        loginUrl,
        params.toString(),
        {
          headers: {
            'accept': '*/*',
            'Content-Type': 'application/x-www-form-urlencoded',
            'x-use-csrf-token': 'true', // Request CSRF token for v10.09+
          },
          httpsAgent: this.httpsAgent,
          timeout: Math.min(this.requestTimeout, LOGIN_TIMEOUT_MS),
          validateStatus: (status) => status < 500, // Don't throw on 4xx errors
        }
      );

      // Check if login was successful
      if (response.status !== 200) {
        // The switch's own words (e.g. "Login failed."), so a session limit
        // can be told apart from a bad password.
        const reply = typeof response.data === 'string' ? response.data.trim().slice(0, 200) : '';
        const error = new Error(response.status === 401
          ? rejectedMessage('The switch', `HTTP 401${reply ? `: ${reply}` : ''}`)
          : `Login failed with status ${response.status}: ${reply || response.statusText}`);
        error.code = response.status === 401 ? 'AUTH_REJECTED' : undefined;
        throw error;
      }

      // Extract session cookie from Set-Cookie header
      const setCookieHeader = response.headers['set-cookie'];
      if (setCookieHeader && setCookieHeader.length > 0) {
        this.sessionCookie = setCookieHeader.map((c) => c.split(';')[0]).join('; ');
        logger.debug('Session cookie extracted', {
          cookieLength: this.sessionCookie.length,
        });
      }

      // Extract CSRF token if present in response headers
      if (response.headers['x-csrf-token']) {
        this.csrfToken = response.headers['x-csrf-token'];
        logger.debug('CSRF token extracted', {
          tokenLength: this.csrfToken.length,
        });
      }

      // Store session info
      this.session = {
        cookie: this.sessionCookie,
        csrfToken: this.csrfToken,
        loginTime: new Date(),
      };

      logger.debug('CX switch login successful', {
        device: this.device.name,
        hasCookie: !!this.sessionCookie,
        hasCsrfToken: !!this.csrfToken,
      });

      return {
        success: true,
        message: 'Login successful',
        sessionCookie: !!this.sessionCookie,
        csrfToken: !!this.csrfToken,
      };
    } catch (error) {
      // The caller reports it (and says when it is only the same switch again).
      logger.debug('CX switch login failed', {
        device: this.device.name,
        error: error.message,
      });

      // Clear any partial session data
      this.clearSession();

      throw new Error(`CX login failed: ${error.message}`);
    }
  }

  /**
   * Logout from CX switch
   * @returns {Promise<void>}
   */
  async logout() {
    try {
      if (!this.hasValidSession()) {
        logger.debug('No active session to logout from');
        return;
      }

      const baseUrl = this.getBaseUrl();
      const logoutUrl = `${baseUrl}/rest/v${this.apiVersion}/logout`;

      logger.debug('Attempting CX switch logout', {
        device: this.device.name,
      });

      await axios.post(logoutUrl, '', {
        headers: {
          'Cookie': this.sessionCookie,
          ...(this.csrfToken && { 'X-CSRF-Token': this.csrfToken }),
        },
        httpsAgent: this.httpsAgent,
        timeout: Math.min(this.requestTimeout, LOGIN_TIMEOUT_MS),
        validateStatus: (status) => status < 500,
      });

      this.clearSession();

      logger.debug('CX switch logout successful', {
        device: this.device.name,
      });
    } catch (error) {
      logger.error('CX switch logout failed', {
        device: this.device.name,
        error: error.message,
      });

      // Clear session anyway
      this.clearSession();
    }
  }

  /**
   * Test connection to CX switch
   * @returns {Promise<Object>} Connection test result
   */
  async testConnection() {
    const startTime = Date.now();

    try {
      // Attempt login
      await this.login();

      // Get device info to verify connection
      const deviceInfo = await this.getDeviceInfo();

      // Logout
      await this.logout();

      const responseTime = Date.now() - startTime;

      return {
        success: true,
        message: 'Connection successful',
        testedAt: new Date().toISOString(),
        responseTime,
        deviceInfo: {
          hostname: deviceInfo.hostname || 'Unknown',
          model: deviceInfo.platform_name || this.device.model,
          version: deviceInfo.software_version || 'Unknown',
        },
      };
    } catch (error) {
      const responseTime = Date.now() - startTime;

      return {
        success: false,
        message: `Connection failed: ${error.message}`,
        testedAt: new Date().toISOString(),
        responseTime,
      };
    }
  }

  /**
   * Get device information from CX switch
   * @returns {Promise<Object>} Device information
   */
  async getDeviceInfo() {
    try {
      const response = await this.makeAuthenticatedRequest('GET', '/system');
      // /system carries no serial number; it lives on the chassis subsystem.
      const identity = await this.getIdentity().catch(() => null);

      return {
        hostname: response.hostname,
        model: response.platform_name,
        version: response.software_version,
        serialNumber: identity?.serial || null,
        macAddress: response.system_mac,
        uptime: response.boot_time,
        timezone: response.timezone,
        fullData: response,
      };
    } catch (error) {
      logger.error('Failed to get CX device info', {
        device: this.device.name,
        error: error.message,
      });
      throw error;
    }
  }

  /**
   * Serial and base MAC from the chassis subsystem's product_info (verified on
   * a 6200F, ML.10.16: /system has system_mac but no serial). Needs a session.
   */
  async getIdentity() {
    const chassis = await this.makeAuthenticatedRequest('GET', '/system/subsystems/chassis,1?attributes=product_info');
    const info = chassis?.product_info || {};
    return {
      serial: info.serial_number || null,
      macAddress: info.base_mac_address || null,
    };
  }

  /**
   * Get firmware information
   * @returns {Promise<Object>} Firmware information
   */
  async getFirmwareInfo() {
    try {
      const response = await this.makeAuthenticatedRequest('GET', '/firmware');

      return {
        currentVersion: response.current_version,
        primaryVersion: response.primary_version,
        secondaryVersion: response.secondary_version,
        bootedImage: response.booted_image,
        fullData: response,
      };
    } catch (error) {
      logger.error('Failed to get CX firmware info', {
        device: this.device.name,
        error: error.message,
      });
      throw error;
    }
  }

  /**
   * Get the switch's own view of its Aruba Central relationship.
   * Real 10.10-era payload: { disable: false, central_source, location,
   * status: { central_connection: 'connected', ... }, ... }
   * AOS-CX 10.15+ renames the resource to hpe_anw_central; fall back to it.
   * @returns {Promise<Object>} Raw aruba_central / hpe_anw_central resource
   */
  async getCentralStatus() {
    try {
      try {
        return await this.makeAuthenticatedRequest('GET', '/system/aruba_central');
      } catch (error) {
        if (!error.message.includes('404')) throw error;
        return await this.makeAuthenticatedRequest('GET', '/system/hpe_anw_central');
      }
    } catch (error) {
      logger.error('Failed to get CX Aruba Central status', {
        device: this.device.name,
        error: error.message,
      });
      throw error;
    }
  }

  /**
   * Get interface information
   * @returns {Promise<Object>} Interface information
   */
  async getInterfaces() {
    try {
      const response = await this.makeAuthenticatedRequest('GET', '/system/interfaces');
      return response;
    } catch (error) {
      logger.error('Failed to get CX interfaces', {
        device: this.device.name,
        error: error.message,
      });
      throw error;
    }
  }

  /**
   * Make an authenticated request to the CX switch API
   * @param {string} method - HTTP method (GET, POST, PUT, DELETE)
   *   (options.accept: Accept header; 'text/plain' on /configs/running-config
   *   returns the CLI form of the config — verified on ML.10.16)
   * @param {string} endpoint - API endpoint (without /rest/vX.XX prefix)
   * @param {Object} data - Request body data (optional)
   * @returns {Promise<Object>} Response data
   */
  async makeAuthenticatedRequest(method, endpoint, data = null, { retried = false, accept = 'application/json', expected = [] } = {}) {
    try {
      // Ensure we have a valid session
      if (!this.hasValidSession()) {
        await this.login();
      }

      const baseUrl = this.getBaseUrl();
      const url = `${baseUrl}/rest/v${this.apiVersion}${endpoint}`;

      const config = {
        method,
        url,
        headers: {
          'Cookie': this.sessionCookie,
          'Content-Type': 'application/json',
          'Accept': accept,
        },
        httpsAgent: this.httpsAgent,
        timeout: this.requestTimeout,
        validateStatus: (status) => status < 500,
      };

      // Add CSRF token if available
      if (this.csrfToken) {
        config.headers['X-CSRF-Token'] = this.csrfToken;
      }

      // Add request body if provided
      if (data) {
        config.data = data;
      }

      logger.debug('Making CX API request', {
        method,
        endpoint,
        url,
      });

      const response = await axios(config);

      // Expired or revoked session: log in again and retry once.
      if (response.status === 401 && !retried) {
        logger.warn('CX session expired, re-authenticating', { device: this.device.name });
        this.clearSession();
        return this.makeAuthenticatedRequest(method, endpoint, data, { retried: true, accept, expected });
      }

      if (response.status >= 400) {
        const error = new Error(`API request failed with status ${response.status}: ${response.statusText}`);
        error.status = response.status;
        throw error;
      }

      return response.data;
    } catch (error) {
      // `expected`: statuses the caller treats as an answer (e.g. 404 where a
      // model has no such resource), logged at debug rather than as errors.
      const log = expected.includes(error.status) ? logger.debug : logger.error;
      log.call(logger, 'CX API request failed', {
        method,
        endpoint,
        error: error.message,
      });
      throw error;
    }
  }

  // ---------------------------------------------------------------------
  // Live state (services/live/). Parsing lives in cx-live.js.
  // ---------------------------------------------------------------------

  /**
   * Normalized state of every physical port, including PoE where the port
   * has it. Two GETs; used as the baseline before subscribing and to resync.
   * Also keeps the raw VLAN attributes (this.liveVlanContext) that the
   * notification stream's partial VLAN updates are applied to.
   */
  async getPortState() {
    const interfaces = await this.makeAuthenticatedRequest(
      'GET',
      `/system/interfaces?depth=2&attributes=name,type,description,link_state,link_speed,duplex,user_config,interfaces,${cxLive.VLAN_ATTRIBUTES.join(',')}`
    );
    this.liveVlanContext = cxLive.makeVlanContext(interfaces);
    let poe = {};
    try {
      poe = await this.makeAuthenticatedRequest(
        'GET',
        '/system/interfaces/*/poe_interface?depth=1&attributes=status,pd_type,power_mgmt,measurements',
        null,
        { expected: [404] }
      );
    } catch (error) {
      // Non-PoE models have no poe_interface resources.
      if (error.status !== 404) throw error;
    }
    // Spanning tree: the interface says forwarding while STP blocks it. A
    // failed STP read leaves `stp` off the rows, so the caller keeps what it had.
    const { stp, stpError } = await this.getStpTables();
    const rows = cxLive.normalizePortState(interfaces, poe, this.liveVlanContext);
    if (stpError) return rows;
    // The raw tables the notification stream's partial STP updates apply to.
    this.liveStpContext = { raw: JSON.parse(JSON.stringify(stp || {})) };
    const stpPorts = cxStp.parseCxStp(stp);
    return rows.map((row) => ({ ...row, stp: stpPorts.get(normalizePortName(row.port)) || null }));
  }

  /** Current PoE draw per port, { "1/1/4": 4.24, ... }; empty on non-PoE models. */
  async getPoePower() {
    try {
      const poe = await this.makeAuthenticatedRequest(
        'GET',
        '/system/interfaces/*/poe_interface?depth=1&attributes=measurements',
        null,
        { expected: [404] }
      );
      const out = {};
      for (const [port, entry] of Object.entries(poe || {})) {
        const { powerW } = cxLive.normalizePoe(cxLive.unwrapPoe(entry) || {});
        if (powerW !== undefined) out[port] = powerW;
      }
      return out;
    } catch (error) {
      if (error.status === 404) return {};
      throw error;
    }
  }

  /** Cumulative per-port counters (bytes, packets, errors) for rate math. */
  async getInterfaceCounters() {
    const interfaces = await this.makeAuthenticatedRequest(
      'GET',
      '/system/interfaces?depth=2&attributes=name,type,statistics'
    );
    return cxLive.normalizeCounters(interfaces);
  }

  // ---------------------------------------------------------------------
  // Topology (services/topology/). Parsing lives in topology/parsers/aos-cx.js.
  // ---------------------------------------------------------------------

  /**
   * Port Identity: the switch's MAC table, ARP table and the port facts
   * needed to read them (type, link, LAG members, untagged VLAN). Three GETs
   * on the caller's session. A switch that routes nothing answers ARP with
   * an empty table; an ARP failure leaves `arp` empty rather than failing
   * the read.
   * @returns {Promise<{ interfaces: Object, macs: Object, arp: Object, arpError?: string }>} raw replies
   *   (parsed by services/ports/parsers/aos-cx-clients.js)
   */
  async getClientTables() {
    const interfaces = await this.makeAuthenticatedRequest(
      'GET',
      '/system/interfaces?depth=2&attributes=name,type,description,link_state,admin_state,user_config,interfaces,applied_vlan_tag'
    );
    const macs = await this.makeAuthenticatedRequest('GET', '/system/vlans/*/macs?depth=2');
    let arp = {};
    let arpError;
    try {
      arp = await this.makeAuthenticatedRequest('GET', '/system/vrfs/*/neighbors?depth=2');
    } catch (error) {
      arpError = error.message;
    }
    // PoE per port; non-PoE models have no poe_interface resources (404).
    let poe = {};
    try {
      poe = await this.makeAuthenticatedRequest(
        'GET',
        '/system/interfaces/*/poe_interface?depth=1&attributes=status,power_mgmt,measurements',
        null,
        { expected: [404] }
      );
    } catch (error) {
      poe = {};
    }
    const { stp, stpError } = await this.getStpTables();
    return {
      interfaces, macs, arp, poe, stp, ...(arpError && { arpError }), ...(stpError && { stpError }),
    };
  }

  /**
   * Every STP instance's port table (cx-stp.js), best effort: `{ stp }` keyed
   * by instance, empty with STP off, or `{ stp: {}, stpError }` when the read
   * failed. Never throws: STP state only adds to the reads that call it.
   */
  async getStpTables() {
    try {
      const instances = await this.makeAuthenticatedRequest('GET', '/system/stp_instances?depth=1', null, { expected: [404] });
      const stp = {};
      for (const key of Object.keys(instances || {}).slice(0, cxStp.STP_INSTANCE_LIMIT)) {
        // The key goes in as listed: the switch refuses an encoded comma.
        stp[key] = await this.makeAuthenticatedRequest(
          'GET',
          `/system/stp_instances/${key}/stp_instance_ports?depth=2&attributes=${cxStp.STP_PORT_ATTRIBUTES}`
        );
      }
      return { stp };
    } catch (error) {
      if (error.status === 404) return { stp: {} };
      return { stp: {}, stpError: error.message };
    }
  }

  /** LLDP neighbors on every port, normalized (see topology/neighbor.js). */
  async getLldpNeighbors() {
    try {
      const response = await this.makeAuthenticatedRequest('GET', '/system/interfaces/*/lldp_neighbors?depth=2');
      return cxTopology.parseLldpNeighbors(response);
    } catch (error) {
      // No neighbor resources anywhere: an empty table, not a failure.
      if (error.status === 404) return [];
      throw error;
    }
  }

  /** This switch's LLDP chassis id (system MAC) and hostname. */
  async getLldpIdentity() {
    const system = await this.makeAuthenticatedRequest('GET', '/system?attributes=hostname,system_mac');
    return cxTopology.parseIdentity(system);
  }

  /**
   * VLAN membership per port, the VLAN table and the SVIs, for the Network
   * Map's VLAN overlay (topology/vlan-membership.js). Two GETs.
   */
  async getVlanMembership() {
    const vlans = await this.makeAuthenticatedRequest('GET', '/system/vlans?depth=2&attributes=id,name');
    const interfaces = await this.makeAuthenticatedRequest(
      'GET',
      '/system/interfaces?depth=2&attributes=name,type,vlan_mode,vlan_tag,vlan_trunks,'
      + 'applied_vlan_mode,applied_vlan_tag,applied_vlan_trunks,interfaces,routing,ip4_address'
    );
    return parseCxVlans({ interfaces, vlans });
  }

  /**
   * VXLAN state (VTEP source, VNIs, remote VTEPs) for the Network Map's VXLAN
   * overlay (topology/vxlan-membership.js), or null for a switch with no
   * VXLAN interface: one GET then, two more plus one per VXLAN interface
   * otherwise. Interfaces are filtered here rather than with `filter=`, which
   * older firmware may not take.
   */
  async getVxlanState() {
    const interfaces = await this.makeAuthenticatedRequest(
      'GET',
      '/system/interfaces?depth=2&attributes=name,type,admin,options'
    );
    const names = vxlanInterfaceNames(interfaces);
    if (!names.length) return null;
    const vnis = await this.makeAuthenticatedRequest(
      'GET',
      '/system/virtual_network_ids?depth=2&attributes=id,type,state,vlan,vrf,routing,interface'
    );
    const tunnelEndpoints = {};
    for (const name of names) {
      tunnelEndpoints[name] = await this.makeAuthenticatedRequest(
        'GET',
        `/system/interfaces/${encodeURIComponent(name)}/tunnel_endpoints?depth=2&attributes=destination,origin,state,network_id,vrf`
      );
    }
    return parseCxVxlan({ interfaces, vnis, tunnelEndpoints });
  }

  /**
   * The default route's next hops in every VRF, for the way out on the Network
   * Map (topology/wan-snapshot.js). One small GET; [] when there is no default route.
   */
  async getDefaultRoutes() {
    try {
      return parseCxDefaultRoutes(await this.makeAuthenticatedRequest(
        'GET',
        '/system/vrfs/*/routes/0.0.0.0%2F0/nexthops?depth=1&attributes=ip_address,port',
        null,
        { expected: [404] }
      ));
    } catch (error) {
      if (error.status === 404) return [];
      throw error;
    }
  }

  /** CPU and memory percentages from the management module. */
  async getResourceUtilization() {
    const mm = await this.makeAuthenticatedRequest(
      'GET',
      '/system/subsystems/management_module,1%2F1?attributes=resource_utilization'
    );
    const ru = mm?.resource_utilization || {};
    return {
      cpu: typeof ru.cpu === 'number' ? ru.cpu : null,
      memory: typeof ru.memory === 'number' ? ru.memory : null,
    };
  }

  /**
   * Open the REST notification WebSocket and subscribe to changes for the
   * given ports (link, description, VLANs) plus PoE status on all ports, and
   * to each LAG known from the last getPortState() (its VLANs and members;
   * the member ports carry the LAG's VLANs). Uses this instance's session, so
   * it does not consume another REST session.
   *
   * @param {string[]} ports - physical port names, e.g. ['1/1/1', ...]
   * @param {Object} handlers
   * @param {Function} handlers.onUpdate - ({ updates, sequences }) for each notification
   * @param {Function} handlers.onClose - (code, reason) when the socket closes
   * @param {Function} [handlers.onError] - (error)
   * @returns {Promise<{ close: Function }>} resolves once the subscription is acknowledged
   */
  async openNotificationStream(ports, handlers = {}) {
    if (!this.hasValidSession()) await this.login();

    const prefix = `/rest/v${this.apiVersion}`;
    const vlanAttributes = cxLive.VLAN_ATTRIBUTES.join(',');
    const lags = [...(this.liveVlanContext?.lagMembers.keys() || [])];
    const topics = [
      ...ports.map((port) => (
        `${prefix}/system/interfaces/${encodeURIComponent(port)}?attributes=link_state,link_speed,duplex,user_config,description,${vlanAttributes}`
      )),
      ...lags.map((lag) => (
        `${prefix}/system/interfaces/${encodeURIComponent(lag)}?attributes=interfaces,${vlanAttributes}`
      )),
      `${prefix}/system/interfaces/*/poe_interface?attributes=status,pd_type`,
    ];
    // Spanning tree, one wildcard topic per instance, so the Live tab follows a
    // port STP blocks or a guard holds without waiting for a resync. A switch
    // that refuses them (the whole subscribe fails) is asked again without.
    const stpTopics = this.stpTopicsRefused ? []
      : Object.keys(this.liveStpContext?.raw || {}).slice(0, cxStp.STP_INSTANCE_LIMIT).map((key) => `${prefix}${cxLive.stpTopic(key)}`);
    if (!stpTopics.length) return this.subscribeNotifications(topics, handlers);
    try {
      return await this.subscribeNotifications([...topics, ...stpTopics], handlers);
    } catch (error) {
      if (!/subscribe failed/.test(error.message)) throw error;
      this.stpTopicsRefused = true;
      logger.warn(`CX notification: ${this.device?.name || 'switch'} refused the spanning-tree topics; live STP follows resyncs only`);
      return this.subscribeNotifications(topics, handlers);
    }
  }

  /** Open the notification socket and subscribe to `topics` (full names). */
  subscribeNotifications(topics, { onUpdate, onClose, onError } = {}) {
    const prefix = `/rest/v${this.apiVersion}`;
    const url = `${this.getBaseUrl().replace(/^https:/, 'wss:')}${prefix}/notification`;
    const headers = { Cookie: this.sessionCookie };
    if (this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken;

    const ws = new WebSocket(url, { headers, rejectUnauthorized: false, handshakeTimeout: 15000 });

    return new Promise((resolve, reject) => {
      let subscribed = false;

      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'subscribe', topics: topics.map((name) => ({ name })) }));
      });

      ws.on('message', (raw) => {
        let message;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (!subscribed) {
          if (message.type === 'success') {
            subscribed = true;
            resolve({ close: () => ws.close() });
            // The ack's sequence numbers are each topic's starting point.
            onUpdate?.({ ...cxLive.parseNotification(message), initial: true });
          } else {
            ws.close();
            reject(new Error(`CX notification subscribe failed: ${JSON.stringify(message).slice(0, 200)}`));
          }
          return;
        }
        // VLAN and STP changes apply to the context of the latest
        // getPortState() (a resync replaces it); the ack above is left out
        // like the rest of its values.
        if (message.type === 'notification') {
          onUpdate?.(cxLive.parseNotification(message, this.liveVlanContext, this.liveStpContext));
        }
      });

      ws.on('unexpected-response', (_req, res) => {
        if (res.statusCode === 401) this.clearSession();
        reject(new Error(`CX notification socket refused (HTTP ${res.statusCode})`));
      });

      ws.on('error', (error) => {
        if (!subscribed) reject(error);
        else onError?.(error);
      });

      ws.on('close', (code, reason) => {
        if (subscribed) onClose?.(code, reason?.toString());
      });
    });
  }

  /**
   * Clear session data
   */
  clearSession() {
    super.clearSession();
    this.sessionCookie = null;
    this.csrfToken = null;
  }
}

module.exports = CXSwitchAPI;
module.exports.CX_REST_VERSION = CX_REST_VERSION;
