import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import {
  WATCHED_TYPE, WATCHED_CATEGORIES, DEVICE_CLASSES, WATCHED_OFFLINE_RULE, WATCHED_CATEGORY_INFO,
  categoryInfo, guessCategory, uptimeInfo, isWatched, connectedText, announcedAs, moveInfo, addressUnknownInfo,
  ALERT_DELAYS, ALERT_DELAY_OPTIONS, RULE_DELAY, delayToPicker, pickerToDelay, alertDelayInfo
} from '@/models/watched-devices'
import { isNetworkGear, deviceTypeInfo, DeviceType, DeviceTypeInfo } from '@/models/Device'
import { ALERT_RULE_LABELS } from '@/models/alerts'
import { eventInfo } from '@/models/device-events'
import { activityInfo } from '@/models/activity'

const require = createRequire(import.meta.url)
const backend = require('../../../backend/src/constants/watched-devices.js')

describe('watched devices: parity with the backend', () => {
  it('has the same type, categories, classes and alert rule', () => {
    expect(WATCHED_TYPE).toBe(backend.WATCHED_TYPE)
    expect(WATCHED_CATEGORIES).toEqual(backend.WATCHED_CATEGORIES)
    expect(DEVICE_CLASSES).toEqual(backend.DEVICE_CLASSES)
    expect(WATCHED_OFFLINE_RULE).toBe(backend.WATCHED_OFFLINE_RULE)
    expect(DeviceType.ENDPOINT).toBe(backend.WATCHED_TYPE)
    expect(ALERT_DELAYS).toEqual(backend.ALERT_DELAYS)
  })

  it('offers every alert delay plus the rule default, and maps null to the rule', () => {
    expect(ALERT_DELAY_OPTIONS.map((o) => o.value)).toEqual([RULE_DELAY, ...ALERT_DELAYS])
    expect(delayToPicker(null)).toBe(RULE_DELAY)
    expect(delayToPicker(undefined)).toBe(RULE_DELAY)
    expect(delayToPicker(0)).toBe(0)
    expect(delayToPicker(42)).toBe(RULE_DELAY)
    expect(pickerToDelay(RULE_DELAY)).toBeNull()
    expect(pickerToDelay(900)).toBe(900)
    expect(alertDelayInfo(0).short).toBe('at once')
    expect(alertDelayInfo(null).short).toBe('')
  })

  it('labels every category and the alert rule', () => {
    for (const c of WATCHED_CATEGORIES) expect(WATCHED_CATEGORY_INFO[c].label).toBeTruthy()
    expect(categoryInfo('nope')).toBe(WATCHED_CATEGORY_INFO.other)
    expect(ALERT_RULE_LABELS[WATCHED_OFFLINE_RULE]).toBeTruthy()
  })
})

describe('watched devices: the class', () => {
  it('a watched device is not network gear, and is not offered as a network type', () => {
    expect(isWatched({ type: 'endpoint' })).toBe(true)
    expect(isNetworkGear({ type: 'endpoint' })).toBe(false)
    expect(isNetworkGear({ type: 'other' })).toBe(true)
    expect(Object.keys(DeviceTypeInfo)).not.toContain('endpoint')
    expect(deviceTypeInfo('endpoint').label).toBe('Watched device')
  })
})

describe('guessCategory', () => {
  it('reads a MAC vendor, hostname or cloud profile; other when nothing says', () => {
    expect(guessCategory({ vendor: 'Brother Industries' })).toBe('printer')
    expect(guessCategory({ hostname: 'cam-lobby', vendor: 'Axis Communications' })).toBe('camera')
    expect(guessCategory({ profile: { category: 'VoIP Phone' } })).toBe('phone')
    expect(guessCategory({ vendor: 'Synology' })).toBe('server')
    expect(guessCategory({ vendor: 'Acme', hostname: 'thing' })).toBe('other')
    expect(guessCategory()).toBe('other')
  })
})

describe('uptimeInfo', () => {
  it('no data is said, never shown as 100%', () => {
    expect(uptimeInfo(null).text).toBe('No data')
    expect(uptimeInfo({ uptimePct: null, outages: 0 }).text).toBe('No data')
  })
  it('colors by availability and counts outages', () => {
    expect(uptimeInfo({ uptimePct: 100, outages: 0 })).toMatchObject({ text: '100%', color: 'success', detail: 'No outages' })
    expect(uptimeInfo({ uptimePct: 97.2, outages: 2 })).toMatchObject({ text: '97.2%', color: 'warning', detail: '2 outages' })
    expect(uptimeInfo({ uptimePct: 80, outages: 1 })).toMatchObject({ color: 'error', detail: '1 outage' })
  })
  it('a rounded 100% with an outage is not shown as 100%', () => {
    expect(uptimeInfo({ uptimePct: 100, outages: 1 }).text).toBe('99.9%')
  })
})

describe('display', () => {
  it('names the switch and port a device is connected to', () => {
    expect(connectedText({ deviceName: 'sw-1', port: '1/1/5', portLabel: '1/1/5' })).toBe('sw-1 · 1/1/5')
    expect(connectedText(null)).toBe('')
  })
  it('what a device announces over LLDP/CDP, and nothing for an empty entry', () => {
    expect(announcedAs({ sysName: 'SEP001F9EABFA00.Buck.local', portDesc: 'SW PORT', capabilities: ['bridge', 'telephone'] }))
      .toEqual({ name: 'SEP001F9EABFA00.Buck.local', detail: 'bridge, phone · its port SW PORT' })
    expect(announcedAs({ sysName: 'Basement', portDesc: null, capabilities: ['station'] })).toEqual({ name: 'Basement', detail: 'end station' })
    expect(announcedAs({ sysName: null, portDesc: null, capabilities: [] })).toBeNull()
    expect(announcedAs(null)).toBeNull()
  })
  it('an address change reads with the new address, in Activity too', () => {
    const e = { type: 'address.changed', data: { previous: '10.0.0.5', address: '10.0.0.9' } }
    expect(eventInfo(e).label).toBe('Address changed to 10.0.0.9')
    const item = { kind: 'event', category: 'watched', at: new Date().toISOString(), device: { id: 'd1', name: 'Printer' }, ...e }
    expect(activityInfo(item)).toMatchObject({ label: 'Address changed to 10.0.0.9', detail: 'was 10.0.0.5' })
  })
  it('a port move reads with the new switch port and the old one', () => {
    const e = {
      type: 'connection.moved',
      data: { previous: 'Sw-CoreA 1/1/10', from: { switchName: 'Sw-CoreA', port: '1/1/10' }, to: { switchName: 'Sw-Studio', port: '1/1/5' } },
    }
    expect(eventInfo(e).label).toBe('Moved to Sw-Studio 1/1/5')
    const item = { kind: 'event', category: 'watched', at: new Date().toISOString(), device: { id: 'd1', name: 'Pi' }, ...e }
    expect(activityInfo(item)).toMatchObject({ label: 'Moved to Sw-Studio 1/1/5', detail: 'was Sw-CoreA 1/1/10' })
  })
})

describe('displayStatus', () => {
  test('an offline device with an acknowledged alert reads acknowledged', async () => {
    const { displayStatus } = await import('@/models/Device')
    expect(displayStatus({ pingStatus: 'offline', offlineAckedAt: '2026-11-30T10:00:00Z' })).toBe('acknowledged')
    expect(displayStatus({ pingStatus: 'offline' })).toBe('offline')
    expect(displayStatus({ pingStatus: 'online', offlineAckedAt: '2026-11-30T10:00:00Z' })).toBe('online')
  })
})

describe('moveInfo', () => {
  const sw1 = { switchId: 's1', switchName: 'Sw-CoreA' }
  const sw2 = { switchId: 's2', switchName: 'Sw-Studio' }
  const at = '2026-11-29T22:20:51Z'
  const here = { deviceId: 's1', port: '1/1/24', state: 'present' }

  it('names only the port on the same switch, the switch too on another', () => {
    const same = { at, from: { ...sw1, port: '1/1/23', vlan: 21 }, to: { ...sw1, port: '1/1/24', vlan: 20 } }
    expect(moveInfo(same, here)).toEqual({ from: 'port 1/1/23', vlan: 21, at })
    const other = { at, from: { ...sw2, port: 'ge-0/0/3', vlan: null }, to: { ...sw1, port: '1/1/24' } }
    expect(moveInfo(other, here)).toEqual({ from: 'Sw-Studio ge-0/0/3', vlan: null, at })
  })

  it('says nothing once the device is no longer where it moved to', () => {
    const move = { at, from: { ...sw1, port: '1/1/23' }, to: { ...sw1, port: '1/1/24' } }
    expect(moveInfo(move, { ...here, port: '1/1/30' })).toBeNull()
    expect(moveInfo(move, { ...here, deviceId: 's2' })).toBeNull()
    expect(moveInfo(move, { ...here, state: 'gone' })).toBeNull()
    expect(moveInfo(move, null)).toBeNull()
    expect(moveInfo(null, here)).toBeNull()
  })
})

describe('addressUnknownInfo', () => {
  const here = { deviceId: 's2', deviceName: 'JNEX-01', port: 'ge-0/0/4', state: 'present', ip: null }
  const laptop = { ipAddress: '192.168.20.172', pingStatus: 'offline' }

  it('names the port and the address still pinged when the port gave no IP and ping fails', () => {
    const info = addressUnknownInfo(laptop, here)
    expect(info.title).toBe("Its address on JNEX-01 ge-0/0/4 isn't known")
    expect(info.text).toContain('keeps pinging 192.168.20.172')
    expect(info.text).toContain('Also read its own tables over SSH')
  })

  it('says nothing while it answers, once the port has an IP, or when it left the port', () => {
    expect(addressUnknownInfo({ ...laptop, pingStatus: 'online' }, here)).toBeNull()
    expect(addressUnknownInfo(laptop, { ...here, ip: '172.16.10.101' })).toBeNull()
    // Its own dead address on the port (a stale ARP entry) still says so
    expect(addressUnknownInfo(laptop, { ...here, ip: '192.168.20.172' })).not.toBeNull()
    expect(addressUnknownInfo(laptop, { ...here, state: 'gone' })).toBeNull()
    expect(addressUnknownInfo(laptop, null)).toBeNull()
  })
})
