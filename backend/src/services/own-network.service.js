/**
 * Does the NetHelper server itself have a network?
 *
 * When its adapter, cable or virtual switch is gone, every ping and check
 * fails at once, and none of that says anything about the devices. Recorded as
 * usual it would mark the whole inventory offline and count an outage each in
 * the reports.
 *
 * The question is put to this host's own routing table, never to a device: a
 * UDP socket is connected to a device's address, which sends no packet and
 * fails with ENETUNREACH when there is no route. The address the route would
 * leave from must also belong to an interface that is running (a static
 * address keeps its routes when the cable is out). Only when that holds for no
 * device at all is the network "lost". One switch or router failing further
 * away is not: each device is judged by its own checks then, as always.
 *
 * Not seen from a Docker bridge network: the container's own interface stays
 * up whatever happens to the host's.
 *
 * Asked by every ping sweep and by the status recorder, each with the
 * addresses it reads anyway. In memory, single instance.
 */
const dgram = require('dgram');
const net = require('net');
const os = require('os');
const alertService = require('./alert.service');
const logger = require('../utils/logger');

const RULE = 'system.network-lost';
const SUBJECT = { subjectKey: 'own-network' };
// recheck() is asked after every ping without a reply; one answer serves those of the same moment.
const RECHECK_MS = 1000;

const bare = (ip) => String(ip).replace(/%.*$/, '');
const isLoopback = (ip) => /^127\./.test(ip) || bare(ip) === '::1';

/** The local address a packet to `ip` would leave from, or null when there is no route. Sends nothing. */
function sourceFor(ip) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket(net.isIPv6(ip) ? 'udp6' : 'udp4');
    const done = (answer) => {
      socket.removeAllListeners();
      socket.on('error', () => {});
      socket.close();
      resolve(answer);
    };
    // Anything but "no route" (a firewall's refusal, say) proves nothing: undefined.
    const failed = (error) => done(error.code === 'ENETUNREACH' ? null : undefined);
    socket.once('error', failed);
    socket.connect(9, ip, (error) => (error ? failed(error) : done(socket.address().address)));
  });
}

/** Node lists only interfaces that are up and running. */
const runningAddresses = () => new Set(Object.values(os.networkInterfaces()).flat().map((a) => bare(a.address)));

async function hasRoute(ip) {
  const source = await sourceFor(ip);
  return source === undefined || (source !== null && runningAddresses().has(bare(source)));
}

class OwnNetworkService {
  constructor() {
    this.hasRoute = hasRoute;
    this.now = () => Date.now();
    this.reset();
  }

  reset() {
    this.addresses = [];
    this.lostSince = null;
    this.known = false; // asked at least once since the start
    this.last = null; // { at, answer: Promise<boolean> }
  }

  isLost() {
    return this.lostSince !== null;
  }

  /**
   * Is there no way out to any of these addresses? Reports the change, and the
   * alert. Without a usable address (none, names, this host) it can't tell: false.
   * @param {string[]} addresses - device IP addresses
   * @returns {Promise<boolean>}
   */
  check(addresses) {
    this.addresses = [...new Set(addresses)].filter((ip) => net.isIP(bare(ip || '')) && !isLoopback(ip));
    return this.ask();
  }

  /** The same question again, for whoever just got no reply. */
  recheck() {
    if (this.last && this.now() - this.last.at < RECHECK_MS) return this.last.answer;
    return this.ask();
  }

  ask() {
    const answer = this.read().catch((error) => {
      logger.warn(`Could not check NetHelper's own network: ${error.message}`);
      return false;
    });
    this.last = { at: this.now(), answer };
    return answer;
  }

  async read() {
    const { addresses } = this;
    let lost = addresses.length > 0;
    // The first device with a route settles it: normally one socket.
    for (const ip of addresses) {
      if (await this.hasRoute(ip)) {
        lost = false;
        break;
      }
    }
    if (lost) this.reportLost(addresses.length);
    else if (addresses.length) this.reportBack();
    return lost;
  }

  reportLost(count) {
    if (!this.lostSince) {
      this.lostSince = this.now();
      logger.warn('NetHelper has no network: no route to any device. Pings and checks are paused until it is back.');
    }
    this.known = true;
    alertService.raise(RULE, {
      ...SUBJECT,
      title: 'NetHelper has no network connection',
      message: `The NetHelper server has no network route to any of its devices (${count} addresses), so it can't tell how they are. They keep the status they had, and this time counts as not measured in the reports. Check the server's network adapter, cable or virtual switch, and its IP settings.`,
      data: { since: new Date(this.lostSince).toISOString() },
    }, { bump: false });
  }

  reportBack() {
    if (this.lostSince) {
      logger.info(`NetHelper's network is back after ${Math.max(1, Math.round((this.now() - this.lostSince) / 60000))} min`);
    } else if (this.known) return;
    this.lostSince = null;
    this.known = true;
    // Also once after a start: the server may have been restarted to fix it.
    alertService.clear(RULE, SUBJECT);
  }
}

module.exports = new OwnNetworkService();
module.exports.OwnNetworkService = OwnNetworkService;
module.exports.hasRoute = hasRoute;
module.exports.RECHECK_MS = RECHECK_MS;
