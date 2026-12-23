import { extractCurrentlyFailingBlocks } from './status-failing.js'

const DAY = 24 * 60 * 60 * 1000
const MAX_GAP = DAY / 2
const ERROR_CONCLUSIONS = new Set([
  'failure',
  'failed',
  'cancelled',
  'timed_out',
])

/**
 * Build the shared view model used to render the landing-page ribbon during
 * the Eleventy build and during client-side data refreshes.
 *
 * @param {object[]} entries
 * @returns {{
 *   segments: {
 *     key: string,
 *     date: string,
 *     className: string,
 *     style: string,
 *     status: 'okay' | 'warning' | 'error',
 *   }[],
 *   counts: { okay: number, warning: number, error: number },
 *   label: string,
 * }}
 */
export function homeStatusView(entries, now = Date.now()) {
  const periods = homeStatusPeriods(entries, now)
  const counts = { okay: 0, warning: 0, error: 0 }
  const segments = periods.map((period) => {
    const status = homeStatusForEntry(period.entry)
    const stops = homeStatusDurationStops(period.duration, period.baseline, period.previousGap)
    const classNames = ['home-status-segment', `is-${status}`]
    const styles = [`flex-grow: ${period.duration}`]
    counts[status] += 1

    if (stops) {
      classNames.push('has-duration-warning')
      styles.push(`--duration-warning-stop: ${stops.warning}%`)
    }
    if (stops?.error !== null && stops?.error !== undefined) {
      classNames.push('has-duration-error')
      styles.push(`--duration-error-stop: ${stops.error}%`)
    }

    return {
      key: String(period.entry?.run_id || period.timestamp),
      date: formatRibbonDate(period.entry?.date),
      className: classNames.join(' '),
      style: styles.join('; '),
      status,
    }
  })

  return {
    segments,
    counts,
    label: periods.length ? ribbonLabel(periods, counts) : '',
  }
}

/**
 * Map a crawler entry to one of the landing-page ribbon states.
 *
 * Workflow errors take precedence over warnings. Successful runs are warnings
 * when a currently-failing package has something other than the expected
 * 403 (private), 404 (missing) and 410 (gone) responses.
 *
 * @param {{ conclusion?: string, notes?: string }} entry
 * @returns {'okay' | 'warning' | 'error'}
 */
export function homeStatusForEntry(entry) {
  const conclusion = String(entry?.conclusion || '').toLowerCase()
  if (ERROR_CONCLUSIONS.has(conclusion)) return 'error'
  if (hasUnexpectedPackageFailure(entry?.notes)) return 'warning'
  return 'okay'
}

/**
 * Turn newest- or oldest-first log data into oldest-first ribbon periods.
 * Each baseline uses up to 30 positive, completed intervals preceding the run.
 * The newest period extends to now; it never contributes to its own baseline.
 *
 * @template {{ date?: string }} T
 * @param {T[]} entries
 * @param {number} now
 * @returns {{ entry: T, timestamp: number, duration: number, baseline: number, previousGap: number }[]}
 */
export function homeStatusPeriods(entries, now = Date.now()) {
  const datedEntries = (Array.isArray(entries) ? entries : [])
    .map(entry => ({ entry, timestamp: Date.parse(entry?.date || '') }))
    .filter(item => Number.isFinite(item.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp)

  if (!datedEntries.length) return []
  const gaps = []
  return datedEntries.map((item, index) => {
    const previousTimestamp = datedEntries[index - 1]?.timestamp
    const gap = item.timestamp - previousTimestamp
    if (gap > 0) {
      gaps.push(gap)
      if (gaps.length > 30) gaps.shift()
    }
    const baseline = median(gaps)
    const end = datedEntries[index + 1]?.timestamp ?? now
    const duration = Math.max(1, end - item.timestamp)
    return { ...item, duration, baseline, previousGap: gaps.at(-1) ?? 0 }
  })
}

/**
 * Warn at 1.5× the median and turn red at 2×, but never let a sustained
 * slowdown teach the ribbon that a gap longer than 12 hours is normal.
 * After such a gap, stay in warning until a timely run confirms recovery.
 * Turn red sooner if the previous run ages out of the trailing 24 hours.
 *
 * @param {number} duration
 * @param {number} baseline
 * @param {number} previousGap
 * @returns {{ warning: number, error: number | null } | null}
 */
export function homeStatusDurationStops(duration, baseline, previousGap = 0) {
  if (!Number.isFinite(duration) || !Number.isFinite(baseline) || baseline <= 0) return null
  const cadence = Math.min(baseline, MAX_GAP / 2)
  const warning = previousGap > MAX_GAP ? 0 : 1.5 * cadence
  const untilPreviousRunExpires = Math.max(0, DAY - previousGap)
  const error = Math.min(2 * cadence, untilPreviousRunExpires)
  if (duration <= warning) return null
  return {
    warning: (warning / duration) * 100,
    error: duration > error ? (error / duration) * 100 : null,
  }
}

function ribbonLabel(periods, counts) {
  const earliest = formatTimestamp(periods[0].entry.date)
  const latest = formatTimestamp(periods[periods.length - 1].entry.date)
  return [
    `Crawler status from ${earliest} to ${latest}.`,
    `${counts.okay} okay, ${counts.warning} warnings, and ${counts.error} errors.`,
  ].join(' ')
}

function formatRibbonDate(value) {
  const timestamp = Date.parse(value || '')
  if (!Number.isFinite(timestamp)) return ''
  return `– ${new Date(timestamp).toISOString().slice(0, 10)} –`
}

function formatTimestamp(value) {
  const timestamp = Date.parse(value || '')
  if (!Number.isFinite(timestamp)) return 'Unknown time'

  const date = new Date(timestamp)
  const datePart = date.toLocaleString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
  const timePart = date.toLocaleString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return `${datePart} : ${timePart}`
}

function hasUnexpectedPackageFailure(notes) {
  const blocks = extractCurrentlyFailingBlocks(notes || '')
  return blocks.some((block) => {
    const firstDetail = block.signature.split('\n')[1] || ''
    return !/\b(?:403|404|410)\b/.test(firstDetail)
  })
}

function median(values) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2) return sorted[middle]
  return (sorted[middle - 1] + sorted[middle]) / 2
}
