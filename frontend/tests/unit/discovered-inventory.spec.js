// Discovery's In inventory column: a host you already have is named and
// linked, not called a conflict; only a disagreement (a known MAC on another
// address, a known address with another MAC) is a warning.
import { inventoryInfo } from '@/models/discovered-inventory'

const item = (inventory) => ({ ipAddress: '10.0.0.5', inventory })
const inv = (over = {}) => ({ id: 'd1', name: 'Pi', type: 'endpoint', watched: true, ipAddress: '10.0.0.5', macAddress: 'b8:27:eb:12:08:41', match: 'same', ...over })

describe('inventoryInfo', () => {
  test('a device you already have: its name, not a warning', () => {
    expect(inventoryInfo(item(inv()))).toMatchObject({ label: 'Pi', color: undefined, icon: 'mdi-eye-outline', known: true })
    expect(inventoryInfo(item(inv({ watched: false, type: 'switch' }))).icon).toBe('mdi-lan')
  })
  test('the same MAC at another address is worth a look', () => {
    expect(inventoryInfo(item(inv({ match: 'moved', ipAddress: '10.0.0.9' })))).toMatchObject({ label: 'Pi, at 10.0.0.9', color: 'warning', known: false })
  })
  test('another MAC on a known address is worth a look', () => {
    const info = inventoryInfo(item(inv({ match: 'address-taken' })))
    expect(info).toMatchObject({ label: 'Address of Pi', color: 'warning', known: false })
    expect(info.tooltip).toContain('b8:27:eb:12:08:41')
  })
  test('no match: nothing', () => {
    expect(inventoryInfo(item(null))).toBeNull()
    expect(inventoryInfo({})).toBeNull()
  })
})
