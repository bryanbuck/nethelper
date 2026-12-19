// The Devices page's view (models/device-view.js): URL round-trip, defaults
// left out of the URL, junk dropped, saved-filter comparison, the remembered
// last view per user, and parity with backend/src/constants/device-view.js.
import { createRequire } from 'node:module'
import {
  FILTER_KEYS, LIST_FILTER_KEYS, TEXT_FILTER_KEYS, STATUSES, CONNECTION_VALUES, MONITORING_VALUES, NO_VALUE, ANY_VALUE,
  filterValues, filterHas, SORT_KEYS, defaultView, normalizeView, viewToQuery, viewFromQuery, hasViewQuery,
  otherQuery, sameView, savedPart, sameFilterSet, isFiltered, readLastView, writeLastView, LAST_VIEW_PREFIX
} from '@/models/device-view'

const require = createRequire(import.meta.url)
const backend = require('../../../backend/src/constants/device-view.js')

const view = (over = {}) => normalizeView({ ...defaultView(), ...over })

describe('device-view mirrors backend constants/device-view', () => {
  test('filter and sort keys', () => {
    expect(FILTER_KEYS).toEqual(backend.FILTER_KEYS)
    expect(LIST_FILTER_KEYS).toEqual(backend.LIST_FILTER_KEYS)
    expect(TEXT_FILTER_KEYS).toEqual(backend.TEXT_FILTER_KEYS)
    expect([...SORT_KEYS].sort()).toEqual([...backend.SORT_KEYS].sort())
  })

  test('value sets', () => {
    expect(STATUSES).toEqual(backend.STATUS_VALUES)
    expect(CONNECTION_VALUES).toEqual(backend.CONNECTION_VALUES)
    expect(MONITORING_VALUES).toEqual(backend.MONITORING_VALUES)
    expect([NO_VALUE, ANY_VALUE]).toEqual([backend.NO_VALUE, backend.ANY_VALUE])
  })

  test('the fixed sets the frontend checks match the backend\'s', () => {
    const filters = require('../../../backend/src/utils/device-filters.js')
    for (const [key, allowed] of Object.entries(filters.ALLOWED_VALUES)) {
      expect(filterValues(key, allowed.join(','))).toEqual(allowed)
    }
    expect(filterValues('type', filters.DEVICE_TYPES)).toEqual(filters.DEVICE_TYPES)
  })
})

describe('list filters', () => {
  test('hold several values, from an array or a comma string; null when empty', () => {
    expect(filterValues('status', ['offline', 'warning', 'offline'])).toEqual(['offline', 'warning'])
    expect(filterValues('status', 'offline, warning')).toEqual(['offline', 'warning'])
    expect(filterValues('status', 'exploded')).toBeNull()
    expect(filterValues('status', [])).toBeNull()
    expect(filterValues('cloud', 'none,i1')).toEqual(['none', 'i1'])
    expect(filterValues('platform', 'aos-cx,none,any')).toEqual(['aos-cx', 'none'])
  })

  test('location stays one text value, commas included', () => {
    const v = view({ filters: { location: 'Bldg 1, floor 2' } })
    expect(v.filters.location).toBe('Bldg 1, floor 2')
    expect(viewFromQuery(viewToQuery(v))).toEqual(v)
  })

  test('the URL carries several values comma-separated and reads them back', () => {
    const v = view({ filters: { status: ['offline', 'warning'], cloud: ['none', 'i1'], connection: ['failed'] } })
    expect(viewToQuery(v)).toEqual({ status: 'offline,warning', cloud: 'none,i1', connection: 'failed' })
    expect(viewFromQuery(viewToQuery(v))).toEqual(v)
  })

  test('filterHas', () => {
    const v = view({ filters: { status: ['offline', 'warning'] } })
    expect(filterHas(v.filters, 'status', 'warning')).toBe(true)
    expect(filterHas(v.filters, 'status', 'online')).toBe(false)
    expect(filterHas(v.filters, 'type', 'switch')).toBe(false)
  })

  test('value order doesn\'t make another view or saved filter', () => {
    const a = view({ filters: { status: ['offline', 'warning'] } })
    const b = view({ filters: { status: ['warning', 'offline'] } })
    expect(sameView(a, b)).toBe(true)
    expect(sameFilterSet(savedPart(a), b)).toBe(true)
  })

  test('a filter saved before multi-select (a string) reads as one value', () => {
    expect(sameFilterSet({ filters: { status: 'offline', group: 'g1' }, search: '', sortBy: [] },
      view({ filters: { status: ['offline'], group: ['g1'] } }))).toBe(true)
  })
})

describe('URL', () => {
  test('the default view is a bare /devices', () => {
    expect(viewToQuery(defaultView())).toEqual({})
    expect(hasViewQuery({})).toBe(false)
  })

  test('a full view round-trips', () => {
    const v = view({
      filters: { status: 'offline', type: 'switch', location: 'HQ', platform: 'aos-cx', credential: 'none', group: 'g1' },
      search: 'core',
      sortBy: [{ key: 'name', order: 'desc' }],
      page: 3,
      itemsPerPage: 25
    })
    const query = viewToQuery(v)
    expect(query).toEqual({
      status: 'offline', type: 'switch', location: 'HQ', platform: 'aos-cx', credential: 'none', group: 'g1',
      q: 'core', sort: 'name:desc', page: '3', per: '25'
    })
    expect(viewFromQuery(query)).toEqual(v)
  })

  test('"All" rows is per=all', () => {
    expect(viewToQuery(view({ itemsPerPage: -1 }))).toEqual({ per: 'all' })
    expect(viewFromQuery({ per: 'all' }).itemsPerPage).toBe(-1)
  })

  test('the dashboard\'s ?status= link still works', () => {
    expect(viewFromQuery({ status: 'warning' })).toEqual(view({ filters: { status: 'warning' } }))
  })

  test('junk falls back to defaults', () => {
    expect(viewFromQuery({ status: 'exploded', sort: 'constructor:asc', page: '-2', per: '7' })).toEqual(defaultView())
    expect(viewFromQuery({ page: 'abc', sort: 'name:sideways' })).toEqual(view({ sortBy: [{ key: 'name', order: 'asc' }] }))
  })

  test('a repeated list param adds its values; other repeated params take the first', () => {
    expect(viewFromQuery({ status: ['online', 'offline'] }).filters.status).toEqual(['online', 'offline'])
    expect(viewFromQuery({ q: ['a', 'b'] }).search).toBe('a')
  })

  test('other query keys are kept apart', () => {
    expect(otherQuery({ status: 'online', tab: 'x', page: '2' })).toEqual({ tab: 'x' })
  })

  test('sameView ignores how the view was spelled', () => {
    expect(sameView(view({ search: ' core ' }), view({ search: 'core' }))).toBe(true)
    expect(sameView(view({ page: 2 }), view())).toBe(false)
  })
})

describe('saved filters', () => {
  test('a saved filter holds filters, search and sort only', () => {
    expect(savedPart(view({ filters: { status: 'online' }, search: 'x', page: 4, itemsPerPage: 50 })))
      .toEqual({ filters: { status: ['online'] }, search: 'x', sortBy: [] })
  })

  test('matching ignores the page and page size', () => {
    const saved = { filters: { group: 'g1' }, search: '', sortBy: [] }
    expect(sameFilterSet(saved, view({ filters: { group: 'g1' }, page: 5, itemsPerPage: 100 }))).toBe(true)
    expect(sameFilterSet(saved, view({ filters: { group: 'g1' }, sortBy: [{ key: 'name', order: 'asc' }] }))).toBe(false)
  })

  test('sort alone is not filtered', () => {
    expect(isFiltered(view({ sortBy: [{ key: 'name', order: 'asc' }] }))).toBe(false)
    expect(isFiltered(view({ search: 'x' }))).toBe(true)
  })
})

describe('the remembered view', () => {
  const memoryStorage = () => {
    const data = new Map()
    return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), data }
  }

  test('is kept per user', () => {
    const storage = memoryStorage()
    writeLastView('u1', view({ page: 3, itemsPerPage: 50 }), storage)
    expect(readLastView('u1', storage)).toEqual(view({ page: 3, itemsPerPage: 50 }))
    expect(readLastView('u2', storage)).toBeNull()
    expect([...storage.data.keys()]).toEqual([`${LAST_VIEW_PREFIX}u1`])
  })

  test('without a user, or with broken or throwing storage, there is none', () => {
    const storage = memoryStorage()
    writeLastView(null, view({ page: 2 }), storage)
    expect(storage.data.size).toBe(0)
    storage.setItem(`${LAST_VIEW_PREFIX}u1`, '{not json')
    expect(readLastView('u1', storage)).toBeNull()
    const throwing = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
    expect(readLastView('u1', throwing)).toBeNull()
    expect(() => writeLastView('u1', view(), throwing)).not.toThrow()
  })
})

describe('remembered device class', () => {
  test('reopens the remembered class on a bare URL, but links win', async () => {
    const { classForQuery, readLastClass, writeLastClass } = await import('@/models/device-view')
    expect(classForQuery({}, 'watched')).toBe('watched')
    expect(classForQuery({}, 'network')).toBe('network')
    expect(classForQuery({ class: 'watched' }, 'network')).toBe('watched')
    expect(classForQuery({ status: 'online' }, 'watched')).toBe('network')
    const store = new Map()
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
    expect(readLastClass('u1', storage)).toBe('network')
    writeLastClass('u1', 'watched', storage)
    expect(readLastClass('u1', storage)).toBe('watched')
    expect(readLastClass('u2', storage)).toBe('network')
    expect(readLastClass('u1', { getItem() { throw new Error('x') } })).toBe('network')
  })
})
