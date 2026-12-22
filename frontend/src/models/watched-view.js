/**
 * The Watched list's view (Devices page, ?class=watched): status, category,
 * search, sort, page and page size.
 *
 * Like the Network table's view (models/device-view.js) it lives in the URL
 * while the Watched list is showing, so a reload, back/forward or a shared
 * link shows the same list, and the last one is remembered per user in this
 * browser: a bare /devices?class=watched (the dashboard's watched chip, the
 * Network / Watched switch) opens where the user left off. The two lists
 * share some URL key names (status, q, sort, page, per), so only the list
 * that is showing writes them.
 */
import { WATCHED_CATEGORIES } from './watched-devices'

export const WATCHED_STATUSES = ['online', 'offline', 'warning', 'unknown']
// Columns the Watched table sorts by (a subset of the backend's SORT_FIELDS)
export const WATCHED_SORT_KEYS = ['name', 'status', 'ipAddress', 'lastSeen']
export const WATCHED_PAGE_SIZES = [10, 25, 50, 100, -1]
export const WATCHED_DEFAULT_PAGE_SIZE = 25
const MAX_SEARCH_LENGTH = 200

export const WATCHED_VIEW_QUERY_KEYS = ['status', 'category', 'q', 'sort', 'page', 'per']

export const defaultWatchedView = () => ({
  status: null,
  category: null,
  search: '',
  sortBy: [],
  page: 1,
  itemsPerPage: WATCHED_DEFAULT_PAGE_SIZE
})

const firstString = (value) => (Array.isArray(value) ? value[0] : value)

/** A valid view from anything (a URL, storage, the table): invalid parts take the default. */
export function normalizeWatchedView(view = {}) {
  const v = view && typeof view === 'object' ? view : {}
  const status = WATCHED_STATUSES.includes(v.status) ? v.status : null
  const category = WATCHED_CATEGORIES.includes(v.category) ? v.category : null
  const search = typeof v.search === 'string' ? v.search.trim().slice(0, MAX_SEARCH_LENGTH) : ''
  const sort = Array.isArray(v.sortBy) ? v.sortBy[0] : null
  const sortBy = sort && WATCHED_SORT_KEYS.includes(sort.key)
    ? [{ key: sort.key, order: sort.order === 'desc' ? 'desc' : 'asc' }]
    : []
  const page = Math.max(1, Number.parseInt(v.page, 10) || 1)
  const size = Number(v.itemsPerPage)
  const itemsPerPage = WATCHED_PAGE_SIZES.includes(size) ? size : WATCHED_DEFAULT_PAGE_SIZE
  return { status, category, search, sortBy, page, itemsPerPage }
}

/** The URL keys for a view (defaults left out). */
export function watchedViewToQuery(view) {
  const v = normalizeWatchedView(view)
  const query = {}
  if (v.status) query.status = v.status
  if (v.category) query.category = v.category
  if (v.search) query.q = v.search
  if (v.sortBy.length) query.sort = `${v.sortBy[0].key}:${v.sortBy[0].order}`
  if (v.page > 1) query.page = String(v.page)
  if (v.itemsPerPage !== WATCHED_DEFAULT_PAGE_SIZE) query.per = v.itemsPerPage === -1 ? 'all' : String(v.itemsPerPage)
  return query
}

/** The view a URL query describes. */
export function watchedViewFromQuery(query = {}) {
  const get = (key) => firstString(query[key])
  const [key, order] = String(get('sort') || '').split(':')
  const per = get('per')
  return normalizeWatchedView({
    status: get('status'),
    category: get('category'),
    search: get('q'),
    sortBy: key ? [{ key, order }] : [],
    page: get('page'),
    itemsPerPage: per === 'all' ? -1 : per
  })
}

/** Does the query say anything about the Watched view? */
export const hasWatchedViewQuery = (query = {}) => WATCHED_VIEW_QUERY_KEYS.some((k) => query[k] !== undefined)

/** Same view, as the URL would say it. */
export const sameWatchedView = (a, b) =>
  JSON.stringify(watchedViewToQuery(a)) === JSON.stringify(watchedViewToQuery(b))

// The last view, per user, in this browser. Storage can be missing or throw
// (private windows, blocked site data); the list works without it.
export const LAST_WATCHED_VIEW_PREFIX = 'nethelper.watchedView.'

export function readLastWatchedView(userId, storage = globalThis.localStorage) {
  if (!userId) return null
  try {
    const raw = storage?.getItem(LAST_WATCHED_VIEW_PREFIX + userId)
    return raw ? normalizeWatchedView(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

export function writeLastWatchedView(userId, view, storage = globalThis.localStorage) {
  if (!userId) return
  try {
    storage?.setItem(LAST_WATCHED_VIEW_PREFIX + userId, JSON.stringify(normalizeWatchedView(view)))
  } catch {
    // Storage unavailable: the view is kept in the URL only.
  }
}
