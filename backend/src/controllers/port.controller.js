/**
 * Port Identity API: a switch's ports (sightings, notes, neighbors, VLANs),
 * port notes, read-now, and the fleet-wide client/note search.
 */
const portView = require('../services/ports/port-view.service');
const portClientService = require('../services/ports/port-client.service');
const portClientConfig = require('../services/ports/port-client-config.service');
const { getQueue } = require('../config/bull');

const { PortError } = portView;

const { ConfigError } = portClientConfig;

function fail(res, next, error) {
  if (error instanceof PortError || error instanceof ConfigError) return res.status(error.statusCode).json({ success: false, error: error.message });
  return next(error);
}

class PortController {
  async getPorts(req, res, next) {
    try {
      res.json({ success: true, data: await portView.getPorts(req.params.deviceId) });
    } catch (error) {
      fail(res, next, error);
    }
  }

  async getPort(req, res, next) {
    try {
      res.json({ success: true, data: await portView.getPort(req.params.deviceId, req.params.port) });
    } catch (error) {
      fail(res, next, error);
    }
  }

  async setNote(req, res, next) {
    try {
      const note = await portView.setNote(req.params.deviceId, req.params.port, req.body || {}, req.user.id);
      res.json({ success: true, data: note });
    } catch (error) {
      fail(res, next, error);
    }
  }

  async clearNote(req, res, next) {
    try {
      const cleared = await portView.clearNote(req.params.deviceId, req.params.port, req.user.id);
      res.json({ success: true, data: { cleared } });
    } catch (error) {
      fail(res, next, error);
    }
  }

  /** Queue a client read of this switch now (202). One manual read at a time per switch. */
  async readNow(req, res, next) {
    try {
      const device = await portView.loadDevice(req.params.deviceId);
      if (!portClientService.collection.enabled) {
        const where = portClientService.collection.reason === 'server' ? 'on the server (PORT_CLIENTS_ENABLED)' : 'in Settings';
        return res.status(400).json({ success: false, error: `Client collection is turned off ${where}` });
      }
      const plan = await portView.sourcePlan(device);
      if (!plan.supported) {
        return res.status(400).json({ success: false, error: `NetHelper can't read connected devices from ${plan.platform || 'this'} switches yet` });
      }
      if (!plan.sources.some((s) => s.ready)) {
        const why = [...new Set(plan.sources.map((s) => s.note).filter(Boolean))].join('; ');
        return res.status(400).json({ success: false, error: `This switch can't be read: ${why}` });
      }
      const queue = getQueue('portClients');
      const pending = [...await queue.getActive(), ...await queue.getWaiting()];
      const busy = pending.some((job) => job.name === 'collect' && !job.opts?.repeat
        && (job.data?.deviceIds || []).includes(req.params.deviceId));
      if (busy) return res.status(409).json({ success: false, error: 'A read of this switch is already queued' });
      const job = await queue.add('collect', { deviceIds: [req.params.deviceId], triggeredBy: req.user.id }, { attempts: 1 });
      return res.status(202).json({ success: true, data: { jobId: job.id } });
    } catch (error) {
      return fail(res, next, error);
    }
  }

  /** Settings -> Data collection (admin): the Port Identity collection settings. */
  async getConfig(req, res, next) {
    try {
      res.json({ success: true, data: await portClientConfig.get() });
    } catch (error) {
      fail(res, next, error);
    }
  }

  async saveConfig(req, res, next) {
    try {
      res.json({ success: true, data: await portClientConfig.save(req.body || {}, req.user.id) });
    } catch (error) {
      fail(res, next, error);
    }
  }

  /** Delete every collected sighting (notes and their history stay). */
  async purgeClients(req, res, next) {
    try {
      res.json({ success: true, data: await portClientConfig.purgeClients() });
    } catch (error) {
      fail(res, next, error);
    }
  }

  async search(req, res, next) {
    try {
      res.json({ success: true, data: await portView.search(req.query.q) });
    } catch (error) {
      fail(res, next, error);
    }
  }
}

module.exports = new PortController();
