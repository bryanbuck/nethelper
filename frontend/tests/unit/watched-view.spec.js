// The Watched list's view (models/watched-view.js): URL round-trip, defaults
// left out, junk dropped, the remembered last view per user, and its sort
// keys being ones the backend sorts by.
import { createRequire } from 'node:module'
import { describe, it, expect } from 'vitest'
import {
  WATCHED_SORT_KEYS, WATCHED_VIEW_QUERY_KEYS, defaultWatchedView, normalizeWatchedView, watchedViewToQuery,
  watchedViewFromQuery, hasWatchedViewQuery, sameWatchedView, readLastWatchedView, writeLastWatchedView,
  LAST_WATCHED_VIEW_PREFIX
} from '@/models/watched-view'
import { SORT_KEYS } from '@/models/device-view'

const require = createRequire(import.meta.url)
const backend = require('../../../backend/src/constants/device-view.js')

const memoryStorage = () => {
  const data = new Map()
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    data
  }
}

describe('watched view', () => {
  it('leaves the default out of the URL', () => {
    expect(watchedViewToQuery(defaultWatchedView())).toEqual({})
    expect(hasWatchedViewQuery({ class: 'watched' })).toBe(false)
  })

  it('round-trips a full view through the URL', () => {
    const view = {
      status: 'offline', category: 'printer', search: 'lobby',
      sortBy: [{ key: 'lastSeen', order: 'desc' }], page: 3, itemsPerPage: -1
    }
    const query = watchedViewToQuery(view)
    expect(query).toEqual({ status: 'offline', category: 'printer', q: 'lobby', sort: 'lastSeen:desc', page: '3', per: 'all' })
    expect(Object.keys(query).every((k) => WATCHED_VIEW_QUERY_KEYS.includes(k))).toBe(true)
    expect(hasWatchedViewQuery(query)).toBe(true)
    expect(watchedViewFromQuery(query)).toEqual(normalizeWatchedView(view))
    expect(sameWatchedView(view, watchedViewFromQuery(query))).toBe(true)
  })

  it('drops what it does not know', () => {
    expect(watchedViewFromQuery({ status: 'maintenance', category: 'toaster', sort: 'cloudStatus:asc', page: '-2', per: '7' }))
      .toEqual(defaultWatchedView())
    // A network-only status (maintenance) and sort key are not the Watched list's
    expect(normalizeWatchedView({ sortBy: [{ key: 'name', order: 'sideways' }] }).sortBy).toEqual([{ key: 'name', order: 'asc' }])
    expect(normalizeWatchedView(null)).toEqual(defaultWatchedView())
  })

  it('takes the first of a repeated parameter', () => {
    expect(watchedViewFromQuery({ status: ['warning', 'online'] }).status).toBe('warning')
  })

  it('sorts only by columns the backend sorts by', () => {
    for (const key of WATCHED_SORT_KEYS) {
      expect(SORT_KEYS).toContain(key)
      expect(backend.SORT_KEYS).toContain(key)
    }
  })

  it('remembers the last view per user, and survives broken storage', () => {
    const storage = memoryStorage()
    writeLastWatchedView('u1', { category: 'camera', page: 2 }, storage)
    expect(storage.data.has(LAST_WATCHED_VIEW_PREFIX + 'u1')).toBe(true)
    expect(readLastWatchedView('u1', storage)).toEqual({ ...defaultWatchedView(), category: 'camera', page: 2 })
    expect(readLastWatchedView('u2', storage)).toBeNull()
    expect(readLastWatchedView(null, storage)).toBeNull()

    storage.setItem(LAST_WATCHED_VIEW_PREFIX + 'u3', '{not json')
    expect(readLastWatchedView('u3', storage)).toBeNull()
    const throwing = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
    expect(readLastWatchedView('u1', throwing)).toBeNull()
    expect(() => writeLastWatchedView('u1', {}, throwing)).not.toThrow()
  })
})
