// Display metadata for DeviceEvent rows (models/device-events.js).
import { DEVICE_EVENTS, eventInfo } from '@/models/device-events'

describe('device event labels', () => {
  test('every event type the backend records has a label', () => {
    const recorded = [
      // live/port-state.js and live/state-monitor.service.js
      'port.link.up', 'port.link.down', 'port.admin.up', 'port.admin.down',
      'port.poe.up', 'port.poe.down', 'port.poe.fault', 'monitor.connected', 'monitor.disconnected',
      // cloud/mist-stream.js
      'device.restarted',
      // cloud-status.service.js: cloud.<DeviceStatus>
      'cloud.online', 'cloud.offline', 'cloud.warning', 'cloud.maintenance',
      // device.service.js releaseRemovedDevices(): gone from the cloud's inventory
      'cloud.removed',
      // ping-monitor.service.js: ping.online|offline
      'ping.online', 'ping.offline',
    ]
    expect(recorded.filter((type) => !DEVICE_EVENTS[type])).toEqual([])
  })

  test('a cloud status change names the provider', () => {
    expect(eventInfo({ type: 'cloud.offline', data: { provider: 'juniper_mist', previous: 'online' } }))
      .toMatchObject({ label: 'Mist reports offline', color: 'error' })
    expect(eventInfo({ type: 'cloud.online', data: {} }).label).toBe('Cloud reports online')
  })

  test('not pinged says why: ping turned off, no address, else another device has the address', () => {
    expect(eventInfo({ type: 'ping.unknown', data: { disabled: true } }).label).toBe('Not pinged: ping turned off')
    expect(eventInfo({ type: 'ping.unknown', data: { noAddress: true } }).label).toBe('Not pinged: no IP address')
    expect(eventInfo({ type: 'ping.unknown', data: { answeredBy: { id: 'x', name: 'X' } } }).label).toBe('Not pinged: another device has its address')
  })

  test('a removal names the integration, else the provider', () => {
    expect(eventInfo({ type: 'cloud.removed', data: { integrationName: 'Lab Central', provider: 'aruba_central' } }).label)
      .toBe('Removed from Lab Central')
    expect(eventInfo({ type: 'cloud.removed', data: { provider: 'juniper_mist' } }).label).toBe('Removed from Mist')
    expect(eventInfo({ type: 'cloud.removed', data: {} }).label).toBe('Removed from the cloud')
  })

  test('details fold into the label; an unknown type still shows', () => {
    expect(eventInfo({ type: 'port.link.up', data: { speedMbps: 2500 } }).label).toBe('link up at 2.5G')
    expect(eventInfo({ type: 'something.new', data: {} })).toMatchObject({ label: 'something.new' })
  })
})
