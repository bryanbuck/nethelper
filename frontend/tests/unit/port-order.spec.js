// Port order (utils/port-order.js) against the backend's (src/utils/port-order.js).
import { createRequire } from 'node:module'
import { comparePorts, portSortKey } from '@/utils/port-order'

const require = createRequire(import.meta.url)
const backend = require('../../../backend/src/utils/port-order.js')

const NAMES = [
  'mge-0/0/0', 'mge-0/0/3', 'ge-0/0/4', 'ge-0/0/10', 'xe-0/2/0', 'ge-1/0/0', 'et-0/0/1:1', 'ge-0/0/2.0',
  'ae0', 'irb', 'vme', 'em0', 'lo0',
  'Gi0/1', 'Gi0/10', 'Te0/1', 'Gi1/0/2', 'Te1/1/1', 'Po1', 'Port-channel2', 'Vlan10',
  '1/1/1', '1/1/2', '1/1/10', 'lag1', 'vlan1', 'loopback0', 'mgmt',
  '1', '2', '10', 'A1', 'Trk1', 'h1', '', null
]

describe('utils/port-order', () => {
  test('a Junos switch with mixed media types sorts by position', () => {
    expect(['ge-0/0/10', 'mge-0/0/1', 'ge-0/0/4', 'mge-0/0/0', 'xe-0/2/0', 'ae0', 'irb'].sort(comparePorts))
      .toEqual(['mge-0/0/0', 'mge-0/0/1', 'ge-0/0/4', 'ge-0/0/10', 'xe-0/2/0', 'ae0', 'irb'])
  })

  test('mirrors the backend: same keys, same order, every pair', () => {
    for (const a of NAMES) {
      expect(portSortKey(a)).toEqual(backend.portSortKey(a))
      for (const b of NAMES) expect(Math.sign(comparePorts(a, b))).toBe(Math.sign(backend.comparePorts(a, b)))
    }
    expect([...NAMES].sort(comparePorts)).toEqual([...NAMES].sort(backend.comparePorts))
  })
})
