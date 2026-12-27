const { execFile } = require('child_process');
const { promisify } = require('util');
const os = require('os');
const { getPrisma } = require('../config/database');
const CloudProviderFactory = require('./cloud-providers/cloud-provider-factory');
const { getIO } = require('../websocket/socket.handler');
const logger = require('../utils/logger');
const { normalizeMac, normalizeSerial } = require('../utils/device-key');
const { VENDORS } = require('../constants/vendors');
const { lookup: ouiLookup } = require('../utils/oui');
const { WATCHED_TYPE } = require('../constants/watched-devices');

const execFileAsync = promisify(execFile);

// Interfaces of container and VM networks on this host (Docker's docker0 and
// br-<id> compose networks with their veth ends, libvirt, Podman, LXC/LXD,
// CNI): never a network to scan, and with host networking the backend sees them.
const VIRTUAL_INTERFACE = /^(docker\d+|br-[0-9a-f]{12}|veth|virbr|podman|cni|lxcbr|lxdbr)/;

// Shown when a scan has no subnets and none can be found on the host.
const BRIDGE_NETWORK_NOTE = "NetHelper runs in Docker's bridge network and can't see the server's own subnets: "
  + 'enter the subnets to scan, or turn on host networking (docs/INSTALL.md, "Network access and discovery").';

const VENDOR_LABELS = Object.fromEntries(Object.values(VENDORS).map((v) => [v.id, v.label]));

// Curated OUI prefixes of the network vendors NetHelper manages, mapped to
// the vendor's label and its Vendor enum value. Extend as new hardware
// generations appear on the network. A cloud inventory match outranks this.
// IEEE registrant names (src/data/oui.tsv, shortened) that name a vendor
// outright, for the prefixes KNOWN_OUIS doesn't list.
const IEEE_VENDOR_IDS = {
  Cisco: 'cisco',
  'Cisco Meraki': 'cisco',
  'Juniper Networks': 'juniper',
};

const KNOWN_OUIS = {
  '00:0b:86': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '00:1a:1e': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '00:24:6c': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '04:bd:88': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '18:64:72': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '20:4c:03': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '24:de:c6': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '38:17:c3': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '40:e3:d6': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '6c:f3:7f': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '70:3a:0e': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '84:d4:7e': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '94:b4:0f': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '9c:1c:12': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  'ac:a3:1e': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  'b4:5d:50': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  'bc:9f:e4': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  'cc:88:c7': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  'd8:c7:c8': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  'f0:5c:19': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  'f4:2e:7f': { label: 'Aruba Networks (HPE)', vendor: 'aruba' },
  '3c:a8:2a': { label: 'Hewlett Packard Enterprise', vendor: 'aruba' },
  '5c:b9:01': { label: 'Hewlett Packard Enterprise', vendor: 'aruba' },
  '94:f1:28': { label: 'Hewlett Packard Enterprise', vendor: 'aruba' },
  '98:f2:b3': { label: 'Hewlett Packard Enterprise', vendor: 'aruba' },
  'ec:eb:b8': { label: 'Hewlett Packard Enterprise', vendor: 'aruba' },
  // Juniper Networks (EX/QFX/SRX). 4c:4a:b4 seen on a live EX4000 (2026-10-19).
  '00:05:85': { label: 'Juniper Networks', vendor: 'juniper' },
  '00:10:db': { label: 'Juniper Networks', vendor: 'juniper' },
  '00:12:1e': { label: 'Juniper Networks', vendor: 'juniper' },
  '00:19:e2': { label: 'Juniper Networks', vendor: 'juniper' },
  '00:1f:12': { label: 'Juniper Networks', vendor: 'juniper' },
  '00:21:59': { label: 'Juniper Networks', vendor: 'juniper' },
  '00:23:9c': { label: 'Juniper Networks', vendor: 'juniper' },
  '00:26:88': { label: 'Juniper Networks', vendor: 'juniper' },
  '28:8a:1c': { label: 'Juniper Networks', vendor: 'juniper' },
  '2c:6b:f5': { label: 'Juniper Networks', vendor: 'juniper' },
  '3c:61:04': { label: 'Juniper Networks', vendor: 'juniper' },
  '40:b4:f0': { label: 'Juniper Networks', vendor: 'juniper' },
  '4c:4a:b4': { label: 'Juniper Networks', vendor: 'juniper' },
  '54:e0:32': { label: 'Juniper Networks', vendor: 'juniper' },
  '5c:5e:ab': { label: 'Juniper Networks', vendor: 'juniper' },
  '64:87:88': { label: 'Juniper Networks', vendor: 'juniper' },
  '78:19:f7': { label: 'Juniper Networks', vendor: 'juniper' },
  '80:71:1f': { label: 'Juniper Networks', vendor: 'juniper' },
  '84:b5:9c': { label: 'Juniper Networks', vendor: 'juniper' },
  '88:e0:f3': { label: 'Juniper Networks', vendor: 'juniper' },
  'a8:d0:e5': { label: 'Juniper Networks', vendor: 'juniper' },
  'b0:c6:9a': { label: 'Juniper Networks', vendor: 'juniper' },
  'cc:e1:7f': { label: 'Juniper Networks', vendor: 'juniper' },
  'f0:1c:2d': { label: 'Juniper Networks', vendor: 'juniper' },
  'f4:a7:39': { label: 'Juniper Networks', vendor: 'juniper' },
  // Mist Systems (Juniper Mist APs). a8:f7:d9 seen on a live AP33 (2026-10-19).
  '5c:5b:35': { label: 'Juniper Mist', vendor: 'juniper' },
  'a8:f7:d9': { label: 'Juniper Mist', vendor: 'juniper' },
  'd4:20:b0': { label: 'Juniper Mist', vendor: 'juniper' },
};

// Ports probed on responsive hosts for best-effort type detection
const FINGERPRINT_PORTS = '22,80,443,4343,8080,8443';

const CIDR_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/;

const ipToNumber = (ip) => ip.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;

/** Whether an IPv4 address lies inside a CIDR (`10.1.2.0/24`). */
function ipInCidr(ip, cidr) {
  const [base, prefixStr] = String(cidr).split('/');
  const prefix = Number(prefixStr);
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip || '') || !base || !(prefix >= 0 && prefix <= 32)) return false;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return ((ipToNumber(ip) & mask) >>> 0) === ((ipToNumber(base) & mask) >>> 0);
}

/** Why bulk Watch couldn't add one host, in words for the result list. */
function watchFailure(error) {
  if (error.code === 'device-exists') return 'Already in the inventory';
  // importDevice's other 409: the scan entry was already ignored or imported.
  if (error.statusCode === 409) return error.message.replace(/^Discovered device already /, 'Already ') + ' in this scan';
  return error.message;
}

/**
 * How a scanned host relates to the inventory device it matched, read now
 * (the device may have changed since the scan, e.g. a watched device that
 * followed its MAC to a new address). null when it matched nothing or the
 * device is gone.
 *   same          the device you already have (same MAC, or same IP with no
 *                 MAC to tell them apart, or its cloud serial)
 *   moved         same MAC, but the inventory has it at another address
 *   address-taken same IP, but a different MAC: something else may hold it
 */
function inventoryMatch(row, device, normalizeMac) {
  if (!row.existingDeviceId || !device) return null;
  const mine = normalizeMac(row.macAddress);
  const theirs = normalizeMac(device.macAddress);
  let match = 'same';
  if (mine && theirs && mine === theirs) {
    if (device.ipAddress && device.ipAddress !== row.ipAddress) match = 'moved';
  } else if (row.conflictType === 'ip_conflict' && mine && theirs && mine !== theirs) {
    match = 'address-taken';
  } else if (row.conflictType === 'serial_conflict' && device.ipAddress && device.ipAddress !== row.ipAddress) {
    match = 'moved';
  }
  return {
    id: device.id, name: device.name, type: device.type, watched: device.type === WATCHED_TYPE,
    ipAddress: device.ipAddress, macAddress: device.macAddress, match,
  };
}

class DiscoveryService {
  constructor() {
    this.scanTimeout = parseInt(process.env.DISCOVERY_SCAN_TIMEOUT) || 300000; // 5 min per nmap run
  }

  /**
   * Validate a CIDR string strictly (also guards the value passed to nmap).
   * Prefixes below /16 are rejected to keep sweep times reasonable.
   */
  isValidCidr(cidr) {
    const match = CIDR_REGEX.exec(cidr);
    if (!match) return false;
    const octets = match.slice(1, 5).map(Number);
    const prefix = Number(match[5]);
    return octets.every((o) => o >= 0 && o <= 255) && prefix >= 16 && prefix <= 32;
  }

  /**
   * Whether this process sees the host's own interfaces. False in Docker's
   * bridge network (deploy/docker-compose.yml sets HOST_NETWORK=false, the
   * host-network override true): there the only interface is the container's,
   * on a Docker network that is nobody's LAN.
   */
  seesHostNetwork() {
    return String(process.env.HOST_NETWORK ?? 'true').toLowerCase() !== 'false';
  }

  /**
   * Suggest subnets to scan based on the host's own non-loopback IPv4
   * interfaces, VLAN subinterfaces included. Leaves out container/VM bridges
   * and link-local addresses, and returns nothing in Docker's bridge network.
   */
  getLocalSubnets() {
    if (!this.seesHostNetwork()) return [];
    const subnets = [];
    const interfaces = os.networkInterfaces();
    for (const [name, addrs] of Object.entries(interfaces)) {
      if (VIRTUAL_INTERFACE.test(name)) continue;
      for (const addr of addrs || []) {
        if (addr.family !== 'IPv4' || addr.internal || !addr.cidr) continue;
        if (addr.address.startsWith('169.254.')) continue;
        // Normalize host CIDR to the network base (e.g. 192.168.0.169/24 -> 192.168.0.0/24)
        const [ip, prefixStr] = addr.cidr.split('/');
        const prefix = Number(prefixStr);
        const ipNum = ip.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
        const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
        const network = (ipNum & mask) >>> 0;
        const base = [24, 16, 8, 0].map((shift) => (network >>> shift) & 255).join('.');
        subnets.push({ interface: name, subnet: `${base}/${prefix}` });
      }
    }
    return subnets;
  }

  normalizeMac(mac) {
    return normalizeMac(mac);
  }

  /**
   * The MAC's vendor name: the curated label for the vendors NetHelper
   * manages, else the IEEE registry's organization (utils/oui.js), else null.
   * A random (locally administered) MAC has none.
   */
  lookupVendor(mac) {
    const normalized = this.normalizeMac(mac);
    if (!normalized) return null;
    return KNOWN_OUIS[normalized.slice(0, 8)]?.label || ouiLookup(normalized);
  }

  /**
   * The Vendor enum value a MAC's OUI belongs to, or null: the curated list,
   * else the IEEE registrant for vendors with hundreds of prefixes (Cisco
   * alone has over a thousand). Cisco-Linksys and Cisco SPVTG are consumer
   * and set-top hardware, not Cisco network gear, and stay unmatched.
   */
  lookupVendorId(mac) {
    const normalized = this.normalizeMac(mac);
    if (!normalized) return null;
    return KNOWN_OUIS[normalized.slice(0, 8)]?.vendor || IEEE_VENDOR_IDS[ouiLookup(normalized)] || null;
  }

  /**
   * The platform an imported switch most likely runs, from its vendor: a
   * Cisco switch outside Meraki is IOS / IOS-XE, a Juniper switch outside
   * Mist runs Junos. Aruba has two (AOS-CX, AOS-S) and gets none. Without a
   * platform a switch falls to the unclassified transports (a CX REST
   * connection test), so a likely one beats none; Edit Device changes it.
   */
  suggestPlatform(discovered, type) {
    if (type !== 'switch') return null;
    const label = discovered.vendor || '';
    if (discovered.matchedVendor === 'cisco' && !/meraki/i.test(label)) return 'ios-xe';
    if (discovered.matchedVendor === 'juniper' && !/mist/i.test(label)) return 'junos';
    return null;
  }

  emitProgress(scanId, progress, phase, message) {
    try {
      getIO().emit('discovery:progress', { scanId, progress, phase, message });
    } catch (error) {
      // Socket not initialized (e.g. during tests) - progress still lands in the DB
    }
  }

  /**
   * Create a scan record and return it. The actual scan runs via the Bull queue.
   */
  async createScan(subnets, userId) {
    const prisma = getPrisma();

    let targets = Array.isArray(subnets) ? subnets.filter(Boolean) : [];
    if (targets.length === 0) {
      targets = this.getLocalSubnets().map((s) => s.subnet);
    }
    if (targets.length === 0) {
      const error = new Error(this.seesHostNetwork()
        ? 'No subnets to scan: none provided and no local subnets detected'
        : BRIDGE_NETWORK_NOTE);
      error.statusCode = 400;
      throw error;
    }
    const invalid = targets.filter((s) => !this.isValidCidr(s));
    if (invalid.length > 0) {
      const error = new Error(`Invalid subnet(s): ${invalid.join(', ')} (expected CIDR between /16 and /32)`);
      error.statusCode = 400;
      throw error;
    }

    const running = await prisma.discoveryScan.findFirst({
      where: { status: { in: ['pending', 'running'] } },
    });
    if (running) {
      const error = new Error('A discovery scan is already in progress');
      error.statusCode = 409;
      throw error;
    }

    return prisma.discoveryScan.create({
      data: { subnets: targets, triggeredBy: userId || null },
    });
  }

  /**
   * Execute a full discovery scan (called from the Bull job processor).
   */
  async runScan(scanId) {
    const prisma = getPrisma();
    const scan = await prisma.discoveryScan.findUnique({ where: { id: scanId } });
    if (!scan) throw new Error(`Discovery scan ${scanId} not found`);

    await prisma.discoveryScan.update({
      where: { id: scanId },
      data: { status: 'running', startedAt: new Date(), progress: 5 },
    });
    this.emitProgress(scanId, 5, 'sweep', 'Starting network sweep');

    try {
      const subnets = scan.subnets;
      const hosts = new Map(); // ip -> { ipAddress, hostname, macAddress, vendor }

      // Phase 1: ping/ARP sweep per subnet (0-50%)
      for (let i = 0; i < subnets.length; i++) {
        const subnet = subnets[i];
        this.emitProgress(scanId, 5 + Math.round((i / subnets.length) * 45), 'sweep', `Sweeping ${subnet}`);
        const swept = await this.sweepSubnet(subnet);
        for (const host of swept) hosts.set(host.ipAddress, { ...host, subnet });
        const progress = 5 + Math.round(((i + 1) / subnets.length) * 45);
        await prisma.discoveryScan.update({ where: { id: scanId }, data: { progress } });
      }

      // Phase 2: fill missing MACs from the kernel neighbor table (no root needed)
      await this.enrichFromNeighborTable(hosts);
      // A routed host has no neighbor entry: take the one MAC a switch sees on its IP (Port Identity)
      await this.enrichFromPortClients(hosts);
      for (const host of hosts.values()) {
        host.vendor = host.vendor || this.lookupVendor(host.macAddress);
        host.matchedVendor = this.lookupVendorId(host.macAddress);
      }

      // Phase 3: port fingerprint responsive hosts (50-70%)
      this.emitProgress(scanId, 55, 'fingerprint', `Fingerprinting ${hosts.size} hosts`);
      await this.fingerprintHosts(hosts);
      await prisma.discoveryScan.update({ where: { id: scanId }, data: { progress: 70 } });

      // Phase 4: cross-check every cloud's inventory by MAC, or by IP for a
      // routed host that came back without one (70-85%)
      this.emitProgress(scanId, 75, 'central', 'Cross-checking cloud inventories');
      const { byMac: cloudByMac, byIp: cloudByIp } = await this.getCloudInventory();
      await prisma.discoveryScan.update({ where: { id: scanId }, data: { progress: 85 } });

      // Phase 5: conflict detection against local inventory and persistence (85-100%)
      this.emitProgress(scanId, 90, 'save', 'Resolving conflicts and saving results');
      const localDevices = await prisma.device.findMany({
        select: { id: true, serial: true, ipAddress: true, macAddress: true },
      });
      const localByIp = new Map(localDevices.filter((d) => d.ipAddress).map((d) => [d.ipAddress, d]));
      const localByMac = new Map(
        localDevices
          .map((d) => [this.normalizeMac(d.macAddress), d])
          .filter(([mac]) => mac)
      );
      const localBySerial = new Map(localDevices.map((d) => [d.serial, d]));

      const missingContext = {
        localSubnets: this.getLocalSubnets().map((s) => s.subnet),
        collectionOn: [...hosts.values()].some((h) => !h.macAddress) ? await this.portCollectionOn() : true,
      };

      let vendorCount = 0;
      const records = [];
      for (const host of hosts.values()) {
        let mac = this.normalizeMac(host.macAddress);
        const central = mac ? cloudByMac.get(mac) : cloudByIp.get(host.ipAddress) || null;
        // A routed host matched by IP takes the MAC the cloud reports for it
        if (!mac && central?.macAddress) {
          mac = central.macAddress;
          host.macAddress = mac;
          host.macSource = 'cloud';
        }
        // A cloud's inventory names the vendor outright; the OUI is a guess.
        const matchedVendor = central?.vendor || host.matchedVendor || null;
        if (matchedVendor) vendorCount++;

        let existing = null;
        let conflictType = null;
        if (mac && localByMac.has(mac)) {
          existing = localByMac.get(mac);
          conflictType = 'mac_conflict';
        } else if (central && localBySerial.has(central.serial)) {
          existing = localBySerial.get(central.serial);
          conflictType = 'serial_conflict';
        } else if (localByIp.has(host.ipAddress)) {
          existing = localByIp.get(host.ipAddress);
          conflictType = 'ip_conflict';
        }

        records.push({
          scanId,
          ipAddress: host.ipAddress,
          subnet: host.subnet || null,
          macAddress: mac,
          macSource: mac ? host.macSource || null : null,
          macMissing: this.macMissingReason(host, missingContext),
          vendor: (central && VENDOR_LABELS[central.vendor]) || host.vendor || this.lookupVendor(mac),
          hostname: host.hostname || null,
          matchedVendor,
          openPorts: host.openPorts || [],
          suggestedType: this.suggestType(host, central),
          suggestedName: central?.deviceName || host.hostname || null,
          centralSerial: central?.serial || null,
          centralMatch: central || null,
          existingDeviceId: existing?.id || null,
          conflictType,
        });
      }

      if (records.length > 0) {
        await prisma.discoveredDevice.createMany({ data: records });
      }

      // A watched device whose MAC answered on another address follows it
      await require('./watched-device.service').followFromScan(hosts.values());

      const completed = await prisma.discoveryScan.update({
        where: { id: scanId },
        data: {
          status: 'completed',
          completedAt: new Date(),
          progress: 100,
          totalHosts: hosts.size,
          vendorHosts: vendorCount,
        },
      });

      try {
        getIO().emit('discovery:completed', {
          scanId,
          totalHosts: completed.totalHosts,
          vendorHosts: completed.vendorHosts,
        });
      } catch (e) { /* socket not initialized */ }

      logger.info(`Discovery scan ${scanId} completed`, {
        totalHosts: hosts.size,
        vendorHosts: vendorCount,
      });
      return completed;
    } catch (error) {
      logger.error(`Discovery scan ${scanId} failed:`, error);
      await prisma.discoveryScan.update({
        where: { id: scanId },
        data: { status: 'failed', completedAt: new Date(), error: error.message },
      });
      try {
        getIO().emit('discovery:failed', { scanId, error: error.message });
      } catch (e) { /* socket not initialized */ }
      throw error;
    }
  }

  /**
   * Ping sweep a subnet with nmap. Parses host/MAC pairs from output.
   * Works unprivileged; MAC lines only appear when running as root, so
   * enrichFromNeighborTable() covers the unprivileged case.
   */
  async sweepSubnet(subnet) {
    if (!this.isValidCidr(subnet)) throw new Error(`Invalid subnet: ${subnet}`);

    const { stdout } = await execFileAsync(
      'nmap',
      ['-sn', '-T4', '--max-retries', '1', subnet],
      { timeout: this.scanTimeout, maxBuffer: 10 * 1024 * 1024 }
    );

    const hosts = [];
    let current = null;
    for (const line of stdout.split('\n')) {
      const reportMatch = /^Nmap scan report for (?:(.+) \((\d+\.\d+\.\d+\.\d+)\)|(\d+\.\d+\.\d+\.\d+))/.exec(line);
      if (reportMatch) {
        current = {
          ipAddress: reportMatch[2] || reportMatch[3],
          hostname: reportMatch[1] || null,
          macAddress: null,
          vendor: null,
        };
        hosts.push(current);
        continue;
      }
      const macMatch = /^MAC Address: ([0-9A-Fa-f:]{17})(?: \((.+)\))?/.exec(line);
      if (macMatch && current) {
        current.macAddress = macMatch[1];
        current.macSource = 'nmap';
        if (macMatch[2] && macMatch[2] !== 'Unknown') current.vendor = macMatch[2];
      }
    }
    return hosts;
  }

  /**
   * Fill in MAC addresses from the kernel ARP/neighbor table, which the
   * sweep just populated. Avoids needing root for nmap ARP scans. The
   * server's own addresses are never in it: those come from its interfaces.
   */
  async enrichFromNeighborTable(hosts) {
    for (const addr of Object.values(os.networkInterfaces()).flat()) {
      const host = !addr.internal && hosts.get(addr.address);
      if (host && !host.macAddress && addr.mac && addr.mac !== '00:00:00:00:00:00') {
        host.macAddress = addr.mac;
        host.macSource = 'this-server';
      }
    }
    try {
      const { stdout } = await execFileAsync('ip', ['neigh', 'show'], { timeout: 10000 });
      for (const line of stdout.split('\n')) {
        const match = /^(\d+\.\d+\.\d+\.\d+)\s.*lladdr\s+([0-9a-f:]{17})/i.exec(line);
        if (!match) continue;
        const host = hosts.get(match[1]);
        if (host && !host.macAddress) {
          host.macAddress = match[2];
          host.macSource = 'neighbor-table';
        }
      }
    } catch (error) {
      logger.warn('Could not read neighbor table for MAC enrichment:', error.message);
    }
  }

  /**
   * Fill MACs the neighbor table couldn't (hosts on another subnet) from Port
   * Identity: the MAC a switch sees on the host's IP right now, when only one
   * does (watched-device.service macCandidatesByIp). A host several MACs
   * answer for is marked `macShared` and left without one. Best effort.
   */
  async enrichFromPortClients(hosts) {
    try {
      const missing = [...hosts.values()].filter((h) => !h.macAddress).map((h) => h.ipAddress);
      if (!missing.length) return;
      const byIp = await require('./watched-device.service').macCandidatesByIp(missing);
      for (const [ip, macs] of byIp) {
        const host = hosts.get(ip);
        if (!host) continue;
        if (macs.size === 1) {
          host.macAddress = [...macs][0];
          host.macSource = 'port-identity';
        } else if (macs.size > 1) {
          host.macShared = true;
        }
      }
    } catch (error) {
      logger.warn('Could not read Port Identity for MAC enrichment:', error.message);
    }
  }

  /**
   * Whether Port Identity collection runs (Settings → Data collection and
   * PORT_CLIENTS_ENABLED). Assumed on when the setting can't be read.
   */
  async portCollectionOn() {
    try {
      const config = require('./ports/port-client-config.service');
      return config.effective(await config.getRow()).enabled;
    } catch (error) {
      logger.debug('Could not read the Port Identity setting:', error.message);
      return true;
    }
  }

  /**
   * Why a host came back without a MAC (constants/discovery.js
   * MAC_MISSING_REASONS), or null when it has one.
   * @param {object} host  the scan's host entry
   * @param {{ localSubnets: string[], collectionOn: boolean }} context
   */
  macMissingReason(host, { localSubnets, collectionOn }) {
    if (host.macAddress) return null;
    if (host.macShared) return 'several-macs';
    if (!this.seesHostNetwork()) return 'bridge-network';
    if (localSubnets.some((cidr) => ipInCidr(host.ipAddress, cidr))) return 'no-arp-entry';
    return collectionOn ? 'routed' : 'collection-off';
  }

  /**
   * Probe a fixed set of TCP ports on all responsive hosts for type hints.
   */
  async fingerprintHosts(hosts) {
    const ips = [...hosts.keys()];
    if (ips.length === 0) return;

    try {
      const { stdout } = await execFileAsync(
        'nmap',
        ['-p', FINGERPRINT_PORTS, '-T4', '--open', '-Pn', '--max-retries', '1', ...ips],
        { timeout: this.scanTimeout, maxBuffer: 10 * 1024 * 1024 }
      );

      let current = null;
      for (const line of stdout.split('\n')) {
        const reportMatch = /^Nmap scan report for (?:.+ \((\d+\.\d+\.\d+\.\d+)\)|(\d+\.\d+\.\d+\.\d+))/.exec(line);
        if (reportMatch) {
          current = hosts.get(reportMatch[1] || reportMatch[2]) || null;
          if (current) current.openPorts = [];
          continue;
        }
        const portMatch = /^(\d+)\/tcp\s+open/.exec(line);
        if (portMatch && current) {
          current.openPorts.push(Number(portMatch[1]));
        }
      }
    } catch (error) {
      logger.warn('Port fingerprinting failed, continuing without port data:', error.message);
    }
  }

  /**
   * Best-effort device type suggestion. A Central inventory match is
   * authoritative; otherwise fall back to port heuristics.
   */
  suggestType(host, central) {
    // Cloud inventories are already normalized to DeviceType values.
    if (central?.deviceType) return central.deviceType;
    // The port heuristics below are Aruba's (4343 is its AP/controller UI).
    if (host.matchedVendor !== 'aruba') return null;
    const ports = host.openPorts || [];
    if (ports.includes(4343)) return 'access_point'; // Aruba AP/controller web UI
    if (ports.includes(22) && ports.includes(443)) return 'switch';
    return null;
  }

  /**
   * Fetch the inventory of every active cloud integration and index it by
   * normalized MAC, and by IP for hosts on routed subnets (no MAC). An IP two
   * cloud devices report (a stale address, e.g. Central keeping an offline
   * switch's old IP) matches neither. An integration that is unconfigured or
   * unreachable is skipped so the scan still completes with whatever data is
   * available.
   * @returns {Promise<{byMac: Map, byIp: Map}>}
   */
  async getCloudInventory() {
    const byMac = new Map();
    const byIp = new Map();
    const sharedIps = new Set();
    const providers = await CloudProviderFactory.activeProviders().catch((error) => {
      logger.warn('Cloud inventory cross-check skipped:', error.message);
      return [];
    });

    for (const provider of providers) {
      try {
        for (const device of await provider.listInventory()) {
          const mac = this.normalizeMac(device.macAddress);
          const entry = {
            serial: device.serial,
            macAddress: mac,
            deviceName: device.name,
            deviceType: device.type,
            model: device.model,
            status: device.status,
            vendor: device.vendor,
            platform: device.platform || null,
            provider: provider.providerType,
            integrationId: provider.id,
            integrationName: provider.integration?.name || provider.label,
          };
          if (mac) byMac.set(mac, entry);
          if (device.ipAddress) {
            if (byIp.has(device.ipAddress)) sharedIps.add(device.ipAddress);
            else byIp.set(device.ipAddress, entry);
          }
        }
      } catch (error) {
        logger.warn(`Cloud inventory cross-check skipped for ${provider.label}:`, error.message);
      }
    }
    for (const ip of sharedIps) byIp.delete(ip);
    return { byMac, byIp };
  }

  async getScans(limit = 20) {
    const prisma = getPrisma();
    return prisma.discoveryScan.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 100),
      include: { _count: { select: { discoveredDevices: true } } },
    });
  }

  async getScan(scanId) {
    const prisma = getPrisma();
    const scan = await prisma.discoveryScan.findUnique({
      where: { id: scanId },
      include: {
        discoveredDevices: {
          orderBy: [{ matchedVendor: { sort: 'asc', nulls: 'last' } }, { ipAddress: 'asc' }],
        },
      },
    });
    if (!scan) {
      const error = new Error('Discovery scan not found');
      error.statusCode = 404;
      throw error;
    }
    const ids = [...new Set(scan.discoveredDevices.map((d) => d.existingDeviceId).filter(Boolean))];
    const devices = ids.length
      ? await prisma.device.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, type: true, ipAddress: true, macAddress: true } })
      : [];
    const byId = new Map(devices.map((d) => [d.id, d]));
    for (const row of scan.discoveredDevices) {
      row.inventory = inventoryMatch(row, byId.get(row.existingDeviceId), this.normalizeMac.bind(this));
    }
    return scan;
  }

  async deleteScan(scanId) {
    const prisma = getPrisma();
    await prisma.discoveryScan.delete({ where: { id: scanId } });
  }

  /**
   * Import a discovered device into the inventory. Refuses when the device
   * conflicts with an existing one unless the caller resolves it by passing
   * updateExisting=true (merges IP/MAC into the conflicting device instead).
   */
  async importDevice(discoveredId, overrides = {}, userId) {
    const prisma = getPrisma();
    const discovered = await prisma.discoveredDevice.findUnique({ where: { id: discoveredId } });
    if (!discovered) {
      const error = new Error('Discovered device not found');
      error.statusCode = 404;
      throw error;
    }
    if (discovered.status !== 'new') {
      const error = new Error(`Discovered device already ${discovered.status}`);
      error.statusCode = 409;
      throw error;
    }

    if (discovered.existingDeviceId) {
      if (!overrides.updateExisting) {
        const error = new Error(
          `Conflicts with existing device (${discovered.conflictType}). Pass updateExisting=true to merge scan data into it.`
        );
        error.statusCode = 409;
        error.code = 'device-exists';
        throw error;
      }
      const updated = await prisma.device.update({
        where: { id: discovered.existingDeviceId },
        data: {
          ipAddress: discovered.ipAddress,
          macAddress: discovered.macAddress || undefined,
          lastSeen: new Date(),
        },
      });
      await prisma.discoveredDevice.update({
        where: { id: discoveredId },
        data: { status: 'imported' },
      });
      return { device: updated, merged: true };
    }

    // No serial when none is known (serials are optional): using the MAC here
    // made a later cloud sync, which knows the real serial, add a duplicate.
    const serial = normalizeSerial(overrides.serial) || normalizeSerial(discovered.centralSerial) || null;
    const type = overrides.type || discovered.suggestedType;
    if (type === WATCHED_TYPE) return this.watchDiscovered(discovered, overrides, userId);
    if (!type) {
      const error = new Error('A device type is required to import this device (none detected)');
      error.statusCode = 400;
      throw error;
    }

    const device = await prisma.device.create({
      data: {
        serial,
        name: overrides.name || discovered.suggestedName || discovered.ipAddress,
        type,
        vendor: overrides.vendor || discovered.centralMatch?.vendor || discovered.matchedVendor || 'aruba',
        platform: overrides.platform || discovered.centralMatch?.platform || this.suggestPlatform(discovered, type),
        model: overrides.model || discovered.centralMatch?.model || 'Unknown',
        ipAddress: discovered.ipAddress,
        macAddress: discovered.macAddress,
        location: overrides.location || null,
        // Discovered devices are reached on the local network, regardless of
        // whether a cloud plane also knows about them.
        managementMode: 'direct',
        apiCredentialId: overrides.apiCredentialId || null,
        metadata: {
          discoveredByScan: discovered.scanId,
          importedBy: userId || null,
          openPorts: discovered.openPorts,
        },
      },
    });
    await prisma.discoveredDevice.update({
      where: { id: discoveredId },
      data: { status: 'imported' },
    });
    return { device, merged: false };
  }

  /**
   * Add a discovered host as a watched device (Device.type 'endpoint': ping
   * only). Needs no detected type; what the scan saw (MAC vendor, hostname,
   * open ports) is kept in metadata.
   */
  async watchDiscovered(discovered, overrides = {}, userId) {
    const device = await require('./device.service').createDevice({
      name: overrides.name || discovered.hostname || discovered.suggestedName || discovered.ipAddress,
      type: WATCHED_TYPE,
      category: overrides.category || 'other',
      alertWhenOffline: overrides.alertWhenOffline === true,
      alertDelaySeconds: overrides.alertDelaySeconds ?? null,
      model: overrides.model || '',
      ipAddress: discovered.ipAddress,
      macAddress: discovered.macAddress,
      location: overrides.location || null,
      metadata: {
        discoveredByScan: discovered.scanId,
        importedBy: userId || null,
        openPorts: discovered.openPorts,
        ...(discovered.vendor && { macVendor: discovered.vendor }),
        ...(discovered.hostname && { hostname: discovered.hostname }),
      },
    });
    await getPrisma().discoveredDevice.update({ where: { id: discovered.id }, data: { status: 'imported' } });
    return { device, merged: false };
  }

  /**
   * Watch several discovered hosts at once. A host that can't be added (it is
   * already in the inventory, already imported, gone) is reported, not fatal.
   * @returns {Promise<{ watched: object[], failed: Array<{ id, ipAddress, error }> }>}
   */
  async watchDevices(ids, { category, alertWhenOffline, alertDelaySeconds, location } = {}, userId) {
    const watched = [];
    const failed = [];
    for (const id of ids) {
      try {
        const { device } = await this.importDevice(id, { type: WATCHED_TYPE, category, alertWhenOffline, alertDelaySeconds, location }, userId);
        watched.push({ id: device.id, name: device.name, ipAddress: device.ipAddress });
      } catch (error) {
        if (!error.statusCode) logger.error(`Could not watch discovered device ${id}:`, error);
        failed.push({ id, error: watchFailure(error) });
      }
    }
    return { watched, failed };
  }

  async ignoreDevice(discoveredId) {
    const prisma = getPrisma();
    const discovered = await prisma.discoveredDevice.findUnique({ where: { id: discoveredId } });
    if (!discovered) {
      const error = new Error('Discovered device not found');
      error.statusCode = 404;
      throw error;
    }
    return prisma.discoveredDevice.update({
      where: { id: discoveredId },
      data: { status: 'ignored' },
    });
  }
}

module.exports = new DiscoveryService();
module.exports.inventoryMatch = inventoryMatch;
