/**
 * The Devices page's view: filters, search, sort, page and page size.
 *
 * The whole view lives in the URL (reload, back/forward and shared links show
 * the same list), and the last one is remembered per user in this browser, so
 * a bare /devices opens where the user left off. A saved filter (server-side,
 * per user) holds the filters, search and sort, never the page or page size.
 *
 * Every filter but location takes several values (any of them matches): in
 * the view a list filter is null or a non-empty array, in the URL the values
 * are comma-separated (?status=offline,warning). Location is one substring.
 *
 * The key and value lists mirror backend/src/constants/device-view.js
 * (parity-tested).
 */
import { DeviceType } from './Device'
import { VendorInfo, PlatformInfo } from './vendors'

export const FILTER_KEYS = [
  'status', 'type', 'vendor', 'platform', 'cloud', 'connection', 'monitoring', 'location', 'credential', 'group'
]
export const TEXT_FILTER_KEYS = ['location']
export const LIST_FILTER_KEYS = FILTER_KEYS.filter((k) => !TEXT_FILTER_KEYS.includes(k))
export const SORT_KEYS = ['name', 'type', 'managementMode', 'ipAddress', 'location', 'cloudStatus', 'lastSeen', 'status']
export const STATUSES = ['online', 'offline', 'warning', 'maintenance', 'unknown']
export const CONNECTION_VALUES = ['connected', 'failed', 'untested', 'no-credential']
export const MONITORING_VALUES = ['ping-off', 'live']
export const NO_VALUE = 'none'
export const ANY_VALUE = 'any'
const MAX_FILTER_VALUES = 50

// Fixed value sets; the other list filters hold ids beside 'none'/'any'
const ALLOWED_VALUES = {
  status: STATUSES,
  type: Object.values(DeviceType),
  vendor: Object.keys(VendorInfo),
  platform: [...Object.keys(PlatformInfo), NO_VALUE],
  connection: CONNECTION_VALUES,
  monitoring: MONITORING_VALUES
}
// The table's page-size choices (Vuetify's defaults); -1 is "All"
export const PAGE_SIZES = [10, 25, 50, 100, -1]
export const DEFAULT_PAGE_SIZE = 10
const MAX_VALUE_LENGTH = 200

// URL keys besides the filters (which keep their own names: ?status= and
// ?group= links from the dashboard and the Groups dialog predate this)
const SEARCH_PARAM = 'q'
const SORT_PARAM = 'sort'
const PAGE_PARAM = 'page'
const PAGE_SIZE_PARAM = 'per'
export const VIEW_QUERY_KEYS = [...FILTER_KEYS, SEARCH_PARAM, SORT_PARAM, PAGE_PARAM, PAGE_SIZE_PARAM]

export const emptyFilters = () => Object.fromEntries(FILTER_KEYS.map((k) => [k, null]))

export const defaultView = () => ({
  filters: emptyFilters(),
  search: '',
  sortBy: [],
  page: 1,
  itemsPerPage: DEFAULT_PAGE_SIZE
})

const cleanString = (value) => (typeof value === 'string' ? value.trim().slice(0, MAX_VALUE_LENGTH) : '')

/**
 * A list filter's values from a string (one value or comma-separated), an
 * array of them, or nothing: trimmed, de-duplicated, outside the filter's
 * fixed set dropped. null when none are left.
 */
export function filterValues(key, raw) {
  const allowed = ALLOWED_VALUES[key]
  const values = (Array.isArray(raw) ? raw : [raw])
    .filter((v) => typeof v === 'string')
    .flatMap((v) => v.split(','))
    .map(cleanString)
    .filter((v) => v && (!allowed || allowed.includes(v)))
  const unique = [...new Set(values)].slice(0, MAX_FILTER_VALUES)
  return unique.length ? unique : null
}

function cleanFilters(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const filters = emptyFilters()
  for (const key of LIST_FILTER_KEYS) filters[key] = filterValues(key, source[key])
  for (const key of TEXT_FILTER_KEYS) filters[key] = cleanString(source[key]) || null
  return filters
}

/** Does the view's filter `key` hold `value`? */
export const filterHas = (filters, key, value) => Array.isArray(filters?.[key]) && filters[key].includes(value)

function cleanSort(raw) {
  const sort = Array.isArray(raw) ? raw[0] : null
  return sort && SORT_KEYS.includes(sort.key)
    ? [{ key: sort.key, order: sort.order === 'desc' ? 'desc' : 'asc' }]
    : []
}

const cleanPage = (value) => {
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 ? n : 1
}

const cleanPageSize = (value) => {
  const n = Number(value)
  return PAGE_SIZES.includes(n) ? n : DEFAULT_PAGE_SIZE
}

/** A complete, valid view from anything (stored JSON, a saved filter, a patch). */
export function normalizeView(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    filters: cleanFilters(source.filters),
    search: cleanString(source.search),
    sortBy: cleanSort(source.sortBy),
    page: cleanPage(source.page),
    itemsPerPage: cleanPageSize(source.itemsPerPage)
  }
}

/** URL query for a view; defaults are left out, so an unfiltered list is a bare /devices. */
export function viewToQuery(view) {
  const v = normalizeView(view)
  const query = {}
  for (const key of LIST_FILTER_KEYS) if (v.filters[key]) query[key] = v.filters[key].join(',')
  for (const key of TEXT_FILTER_KEYS) if (v.filters[key]) query[key] = v.filters[key]
  if (v.search) query[SEARCH_PARAM] = v.search
  if (v.sortBy.length) query[SORT_PARAM] = `${v.sortBy[0].key}:${v.sortBy[0].order}`
  if (v.page > 1) query[PAGE_PARAM] = String(v.page)
  if (v.itemsPerPage !== DEFAULT_PAGE_SIZE) query[PAGE_SIZE_PARAM] = v.itemsPerPage === -1 ? 'all' : String(v.itemsPerPage)
  return query
}

const firstString = (value) => (Array.isArray(value) ? value[0] : value)

/**
 * The view a URL query describes; anything invalid falls back to the default.
 * A repeated list filter param adds its values; other repeated params take
 * the first.
 */
export function viewFromQuery(query = {}) {
  const get = (key) => (LIST_FILTER_KEYS.includes(key) ? query[key] : firstString(query[key]))
  const [sortKey, sortOrder] = String(get(SORT_PARAM) || '').split(':')
  const per = get(PAGE_SIZE_PARAM)
  return normalizeView({
    filters: Object.fromEntries(FILTER_KEYS.map((k) => [k, get(k)])),
    search: get(SEARCH_PARAM),
    sortBy: sortKey ? [{ key: sortKey, order: sortOrder }] : [],
    page: get(PAGE_PARAM),
    itemsPerPage: per === 'all' ? -1 : per
  })
}

/** Does the query say anything about the view? A bare /devices doesn't. */
export const hasViewQuery = (query = {}) => VIEW_QUERY_KEYS.some((k) => query[k] !== undefined)

/** The query without the view's keys (anything else on the URL is kept). */
export const otherQuery = (query = {}) =>
  Object.fromEntries(Object.entries(query).filter(([k]) => !VIEW_QUERY_KEYS.includes(k)))

// Values in a canonical order, for comparisons only (the view keeps the order picked)
const sortedValues = (filters) => Object.fromEntries(Object.entries(filters)
  .map(([k, value]) => [k, Array.isArray(value) ? [...value].sort() : value]))

/** Same view, as the URL would say it (normalization included; value order doesn't matter). */
export const sameView = (a, b) => {
  const canonical = (v) => {
    const n = normalizeView(v)
    return JSON.stringify(viewToQuery({ ...n, filters: sortedValues(n.filters) }))
  }
  return canonical(a) === canonical(b)
}

/** What a saved filter holds: filters (set ones only), search and sort. */
export function savedPart(view) {
  const v = normalizeView(view)
  return {
    filters: Object.fromEntries(Object.entries(v.filters).filter(([, value]) => value)),
    search: v.search,
    sortBy: v.sortBy
  }
}

/** Same filters, search and sort (page and page size, and value order, don't matter). */
export const sameFilterSet = (a, b) => {
  const canonical = (v) => {
    const part = savedPart(v)
    return JSON.stringify({ ...part, filters: sortedValues(part.filters) })
  }
  return canonical(a) === canonical(b)
}

/** Any filter or search set? (Sort alone doesn't make a list "filtered".) */
export function isFiltered(view) {
  const v = savedPart(view)
  return Boolean(v.search) || Object.keys(v.filters).length > 0
}

// The last view, per user, in this browser. Wrapped: storage can be missing
// or throw (private windows, blocked site data); the page works without it.
export const LAST_VIEW_PREFIX = 'nethelper.devicesView.'

export function readLastView(userId, storage = globalThis.localStorage) {
  if (!userId) return null
  try {
    const raw = storage?.getItem(LAST_VIEW_PREFIX + userId)
    return raw ? normalizeView(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

export function writeLastView(userId, view, storage = globalThis.localStorage) {
  if (!userId) return
  try {
    storage?.setItem(LAST_VIEW_PREFIX + userId, JSON.stringify(normalizeView(view)))
  } catch {
    // Storage unavailable: the view is remembered in the URL only.
  }
}

// The class (Network / Watched) the page was last showing, per user, for this
// browser session only: a new session opens on Network. Kept apart from the
// table's view, which has no class.
export const LAST_CLASS_PREFIX = 'nethelper.devicesClass.'

export function readLastClass(userId, storage = globalThis.sessionStorage) {
  if (!userId) return 'network'
  try {
    return storage?.getItem(LAST_CLASS_PREFIX + userId) === 'watched' ? 'watched' : 'network'
  } catch {
    return 'network'
  }
}

export function writeLastClass(userId, deviceClass, storage = globalThis.sessionStorage) {
  if (!userId) return
  try {
    storage?.setItem(LAST_CLASS_PREFIX + userId, deviceClass === 'watched' ? 'watched' : 'network')
  } catch {
    // Storage unavailable: the class is kept in the URL only.
  }
}

/**
 * The class a /devices URL means: an explicit ?class=watched, else Network
 * when the URL carries view keys (a dashboard or group link is about network
 * gear), else the remembered one for a bare /devices.
 */
export function classForQuery(query, remembered) {
  if (query.class === 'watched') return 'watched'
  if (hasViewQuery(query)) return 'network'
  return remembered
}
