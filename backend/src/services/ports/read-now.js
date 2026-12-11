/**
 * Queue a client read of one switch now ("Read now"): the Ports tab's button
 * (port.controller.js) and an approved AI proposal (services/ai/actions.js)
 * go through the same checks. Throws PortError with the status the route
 * returns: 404 no device, 400 collection off or nothing to read, 409 a read
 * of this switch is already queued.
 */

const portView = require('./port-view.service');
const portClientService = require('./port-client.service');
const { getQueue } = require('../../config/bull');

const { PortError } = portView;

async function queueReadNow(deviceId, { triggeredBy = null } = {}) {
  const device = await portView.loadDevice(deviceId);
  if (!portClientService.collection.enabled) {
    const where = portClientService.collection.reason === 'server' ? 'on the server (PORT_CLIENTS_ENABLED)' : 'in Settings';
    throw new PortError(`Client collection is turned off ${where}`, 400);
  }
  const plan = await portView.sourcePlan(device);
  if (!plan.supported) {
    throw new PortError(`NetHelper can't read connected devices from ${plan.platform || 'this'} switches yet`, 400);
  }
  if (!plan.sources.some((s) => s.ready)) {
    const why = [...new Set(plan.sources.map((s) => s.note).filter(Boolean))].join('; ');
    throw new PortError(`This switch can't be read: ${why}`, 400);
  }
  const queue = getQueue('portClients');
  const pending = [...await queue.getActive(), ...await queue.getWaiting()];
  const busy = pending.some((job) => job.name === 'collect' && !job.opts?.repeat
    && (job.data?.deviceIds || []).includes(deviceId));
  if (busy) throw new PortError('A read of this switch is already queued', 409);
  const job = await queue.add('collect', { deviceIds: [deviceId], triggeredBy }, { attempts: 1 });
  return { jobId: job.id, device };
}

module.exports = { queueReadNow };
