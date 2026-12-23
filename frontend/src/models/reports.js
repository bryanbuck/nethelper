/**
 * How reports (backend services/reports/) read on screen and in CSV. Pure
 * helpers; the server decides every figure, nothing is recomputed here.
 */
export const PERIOD_OPTIONS = [
  { value: '7d', title: 'Last 7 days' },
  { value: '30d', title: 'Last 30 days' },
  { value: '90d', title: 'Last 90 days' },
  { value: 'this-month', title: 'This month' },
  { value: 'last-month', title: 'Last month' },
  { value: '12m', title: 'Last 12 months' }
]
export const DEFAULT_PERIOD = '30d'
export const NO_SITE = '__none__'
export const NO_VALUE = '—'

export const REPORT_ICONS = {
  summary: 'mdi-file-chart-outline',
  availability: 'mdi-chart-timeline-variant',
  problems: 'mdi-alert-circle-outline',
  inventory: 'mdi-format-list-numbered',
  'config-protection': 'mdi-shield-check-outline'
}

/** The parts of a period, in drawing order. */
export const SHARE_PARTS = [
  { key: 'online', label: 'Online' },
  { key: 'warning', label: 'Warning' },
  { key: 'offline', label: 'Offline' },
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'notMeasured', label: 'Not measured' }
]

/** 'YYYY-MM-DD' as a local date, without a time zone moving it. */
export function dayDate (day) {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function formatDay (day, options = { month: 'short', day: 'numeric', year: 'numeric' }) {
  return day ? dayDate(day).toLocaleDateString(undefined, options) : NO_VALUE
}

/** Two decimals at most. The server rounds down, so 100% means all of it. */
export function formatPercent (value) {
  return value === null || value === undefined ? NO_VALUE : `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`
}

/** Seconds as the two largest units: "3 d 4 h", "12 min". */
export function formatDuration (seconds) {
  if (seconds === null || seconds === undefined) return NO_VALUE
  if (seconds < 60) return seconds > 0 ? '<1 min' : '0'
  const minutes = Math.floor(seconds / 60)
  const [d, h, m] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60]
  if (d) return h && d < 100 ? `${d.toLocaleString()} d ${h} h` : `${d.toLocaleString()} d`
  if (h) return m ? `${h} h ${m} min` : `${h} h`
  return `${m} min`
}

/** A figure of one of the report kinds as text. */
export function formatValue (value, kind) {
  if (value === null || value === undefined || value === '') return NO_VALUE
  switch (kind) {
    case 'percent': return formatPercent(value)
    case 'duration': return formatDuration(value)
    case 'number': return value.toLocaleString()
    case 'date': return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    case 'device': return value.name
    default: return String(value)
  }
}

/** The parts that have any time, each with its share of the whole (0-100). */
export function shareParts (shares) {
  const whole = SHARE_PARTS.reduce((sum, p) => sum + (shares?.[p.key] || 0), 0)
  if (!whole) return []
  return SHARE_PARTS.filter((p) => shares[p.key] > 0).map((p) => ({ ...p, seconds: shares[p.key], percent: (shares[p.key] / whole) * 100 }))
}

/** A share for reading: never "0%" for a part that exists, nor "100%" beside another. */
export function shareText (percent) {
  if (percent < 0.01) return '<0.01%'
  if (percent > 99.99 && percent < 100) return '>99.99%'
  return `${percent.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`
}

export const shareSummary = (shares) => shareParts(shares).map((p) => `${p.label} ${shareText(p.percent)} (${formatDuration(p.seconds)})`)

/** What a table column sorts by. */
export function sortValue (value, kind) {
  if (value === null || value === undefined) return kind === 'text' || kind === 'device' ? '' : -1
  if (kind === 'device') return value.name.toLowerCase()
  if (kind === 'shares') return value.offline || 0
  if (kind === 'date') return Date.parse(value)
  return kind === 'text' ? String(value).toLowerCase() : value
}

const hours = (seconds) => Math.round((seconds / 3600) * 100) / 100

/**
 * A report table as { headers, rows } for utils/csv.js: numbers as numbers,
 * times in hours, and the shares spelled out one column each. A share that
 * already has its own column is not repeated.
 */
export function tableCsv (table) {
  const own = new Set(table.columns.map((c) => c.key))
  const columns = table.columns.flatMap((c) => {
    if (c.kind === 'shares') {
      return SHARE_PARTS.filter((p) => !own.has(p.key))
        .map((p) => ({ label: `${p.label} (hours)`, cell: (row) => (row[c.key] ? hours(row[c.key][p.key] || 0) : null) }))
    }
    if (c.kind === 'duration') return [{ label: `${c.label} (hours)`, cell: (row) => (row[c.key] == null ? null : hours(row[c.key])) }]
    if (c.kind === 'percent') return [{ label: `${c.label} (%)`, cell: (row) => row[c.key] }]
    if (c.kind === 'device') return [{ label: c.label, cell: (row) => row[c.key]?.name }]
    return [{ label: c.label, cell: (row) => row[c.key] }]
  })
  return { headers: columns.map((c) => c.label), rows: table.rows.map((row) => columns.map((c) => c.cell(row))) }
}

/** The columns of "Time not online" with the most of it, as text: on paper there is no tooltip to read. */
export function worstDays (points, count = 3) {
  return dayColumns(points)
    .filter((c) => c.offlineHours + c.warningHours > 0)
    .sort((a, b) => b.offlineHours + b.warningHours - a.offlineHours - a.warningHours)
    .slice(0, count)
    .map((c) => {
      const parts = ['offline', 'warning'].filter((k) => c.shares[k] > 0).map((k) => `${formatDuration(c.shares[k])} ${k}`)
      return `${c.from === c.to ? formatDay(c.from) : `${formatDay(c.from)} to ${formatDay(c.to)}`} (${parts.join(', ')})`
    })
}

const NICE_STEPS = [1, 2, 3, 4, 5, 6, 8, 10]
/** A round number at or above `value`, for an axis top. */
export function niceCeil (value) {
  if (!(value > 0)) return 1
  const magnitude = 10 ** Math.floor(Math.log10(value))
  // toPrecision: 3 * 0.1 is 0.30000000000000004
  return Number((NICE_STEPS.find((s) => s * magnitude >= value * (1 - 1e-9)) * magnitude).toPrecision(1))
}

/**
 * "Time not online, by day" as columns: device-hours offline and in warning.
 * Online time would hide both (it is nearly all of a healthy day), so it is in
 * the tooltip and tables instead. Long periods fold into whole weeks.
 */
export function dayColumns (points, maxColumns = 92) {
  if (!points?.length) return []
  const size = points.length > maxColumns ? 7 : 1
  const columns = []
  // Folded from the newest day back, so the last column is a full week.
  for (let end = points.length; end > 0; end -= size) {
    const days = points.slice(Math.max(0, end - size), end)
    const shares = Object.fromEntries(SHARE_PARTS.map((p) => [p.key, days.reduce((sum, d) => sum + (d.shares[p.key] || 0), 0)]))
    columns.unshift({
      from: days[0].day,
      to: days[days.length - 1].day,
      estimated: days.some((d) => d.estimated),
      shares,
      // The same definition the server uses, from the same seconds.
      availability: days.length === 1 ? days[0].availability : ratio(shares),
      offlineHours: shares.offline / 3600,
      warningHours: shares.warning / 3600
    })
  }
  return columns
}

function ratio ({ online, offline }) {
  return online + offline ? Math.floor((online / (online + offline)) * 10000 + 1e-7) / 100 : null
}

export const madeText = (report) => `${report.saved ? 'saved' : 'made'} ${new Date(report.generatedAt).toLocaleString()}`

/** 'YYYY-MM' as a period choice. */
export const monthOption = (month) => ({ value: month, title: formatDay(`${month}-01`, { month: 'long', year: 'numeric' }) })

/** What the browser offers as the PDF's file name. */
export const printTitle = (report) => `NetHelper ${report.title} ${report.period.from} to ${report.period.to}`

/** CSV file name: report, table, period. */
export function csvName (report, table) {
  return `nethelper-${report.id}-${table.key}-${report.period.from}-to-${report.period.to}.csv`
}
