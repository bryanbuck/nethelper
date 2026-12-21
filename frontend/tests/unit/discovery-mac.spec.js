// Discovery's MAC source and missing-MAC reason: the model matches the
// backend's value lists and every value has words.
import { createRequire } from 'node:module'
import { MAC_SOURCES, MAC_MISSING_REASONS, macSourceInfo, macMissingInfo } from '@/models/discovery-mac'

const backend = createRequire(import.meta.url)('../../../backend/src/constants/discovery.js')

describe('discovery MAC model', () => {
  it('mirrors the backend value lists', () => {
    expect([...MAC_SOURCES]).toEqual([...backend.MAC_SOURCES])
    expect([...MAC_MISSING_REASONS]).toEqual([...backend.MAC_MISSING_REASONS])
  })

  it('describes every source and reason', () => {
    for (const macSource of MAC_SOURCES) {
      const info = macSourceInfo({ macAddress: 'aa:bb:cc:dd:ee:ff', macSource })
      expect(info.label).toBeTruthy()
      expect(info.tooltip).toBeTruthy()
    }
    for (const macMissing of MAC_MISSING_REASONS) {
      expect(macMissingInfo({ macAddress: null, macMissing })).toBeTruthy()
    }
  })

  it('names the cloud integration a MAC came from', () => {
    const info = macSourceInfo({ macAddress: 'aa:bb:cc:dd:ee:ff', macSource: 'cloud', centralMatch: { integrationName: 'HQ Central' } })
    expect(info.tooltip).toContain('HQ Central')
  })

  it('says nothing for older scans and for the other case', () => {
    expect(macSourceInfo({ macAddress: 'aa:bb:cc:dd:ee:ff', macSource: null })).toBeNull()
    expect(macMissingInfo({ macAddress: null, macMissing: null })).toBeNull()
    expect(macSourceInfo({ macAddress: null, macSource: 'nmap' })).toBeNull()
    expect(macMissingInfo({ macAddress: 'aa:bb:cc:dd:ee:ff', macMissing: 'routed' })).toBeNull()
  })
})
