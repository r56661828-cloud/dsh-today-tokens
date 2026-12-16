/**
 * Pure ledger math for the today-tokens bundle: no IO, no timers, no host
 * services. Everything here is a plain function over plain values so the
 * host store and the tests can drive them directly.
 * @module dsh-today-tokens/host/ledger
 */

/** Current ledger document version. */
export const LEDGER_VERSION = 3

/** How many recent calendar days survive a flush (a full 7-day window plus headroom). */
export const MAX_LEDGER_DAYS = 8

/**
 * The local calendar day of a date, as `YYYY-MM-DD`.
 * @param date - date to render; defaults to now.
 * @returns the bucket key, e.g. `2026-12-15`.
 */
export function localDateKey(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date()
  const year = String(d.getFullYear())
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Shift a `YYYY-MM-DD` calendar key by whole local calendar days.
 *
 * The arithmetic runs on UTC day boundaries, so daylight-saving changes can
 * never repeat or skip a calendar day: a day key is a date, not an instant.
 * @param dateKey - `YYYY-MM-DD` bucket.
 * @param delta - whole days to add (negative goes back).
 * @returns the shifted key, or `null` when the input is not a real day key.
 */
export function shiftDateKey(dateKey, delta) {
  if (!isDayKey(dateKey)) return null
  const step = typeof delta === 'number' && Number.isInteger(delta) ? delta : NaN
  if (Number.isNaN(step)) return null
  const year = Number(dateKey.slice(0, 4))
  const month = Number(dateKey.slice(5, 7))
  const day = Number(dateKey.slice(8, 10))
  const base = new Date(Date.UTC(year, month - 1, day))
  // Date.UTC normalizes impossible dates (e.g. 2026-02-30): reject them.
  if (base.getUTCFullYear() !== year || base.getUTCMonth() !== month - 1 || base.getUTCDate() !== day) return null
  const shifted = new Date(base.getTime() + step * 86400000)
  return `${String(shifted.getUTCFullYear()).padStart(4, '0')}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`
}

/**
 * The token count of one assistant message usage block:
 * input + output + cacheRead + cacheWrite. `reasoningTokens` is already
 * inside output, so it is never added again; every field must be a finite
 * non-negative number or it counts as zero.
 * @param usage - the `event.data.usage` object, or anything.
 * @returns the non-negative token count for that message.
 */
export function usageTokens(usage) {
  if (usage === null || typeof usage !== 'object') return 0
  let total = 0
  for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']) {
    const value = usage[field]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) total += value
  }
  return total
}

/**
 * The today totals one session event contributes.
 *
 * `assistant/message` is a success (usage optional, tokens then zero);
 * `assistant/attempt` is one failure — the retry event types that ride along
 * are deliberately ignored so a retried stream never counts twice;
 * `compaction/summary` counts only when it was llm-backed (`llmStreamCall`
 * or a usage object), template summaries never do; `compaction/end` is a
 * failure only with a non-empty string error; `session/title-llm-request`
 * is a success without tokens (the log keeps neither title usage nor title
 * failures — a known limit of the day's accuracy).
 * @param type - the `SessionEvent.type`.
 * @param data - the `SessionEvent.data`, or anything.
 * @returns `{ tokens, success, failure }`, or `null` for ignored events.
 */
export function eventTotals(type, data) {
  const usage = data !== null && typeof data === 'object'
    && data.usage !== null && typeof data.usage === 'object'
    ? data.usage
    : undefined
  switch (type) {
    case 'assistant/message':
      return { tokens: usageTokens(usage), success: 1, failure: 0 }
    case 'assistant/attempt':
      return { tokens: 0, success: 0, failure: 1 }
    case 'compaction/summary':
      if (data !== null && typeof data === 'object' && (data.llmStreamCall === true || usage !== undefined)) {
        return { tokens: usageTokens(usage), success: 1, failure: 0 }
      }
      return null
    case 'compaction/end':
      return data !== null && typeof data === 'object' && typeof data.error === 'string' && data.error !== ''
        ? { tokens: 0, success: 0, failure: 1 }
        : null
    case 'session/title-llm-request':
      return { tokens: 0, success: 1, failure: 0 }
    default:
      return null
  }
}

/**
 * A fresh, empty ledger document.
 * @returns `{ version, days }`.
 */
export function emptyLedger() {
  return { version: LEDGER_VERSION, days: {} }
}

/**
 * A fresh, empty calendar-day total.
 * @returns `{ tokens: 0, success: 0, failure: 0 }`.
 */
export function emptyDay() {
  return { tokens: 0, success: 0, failure: 0 }
}

/** Whether a string is a `YYYY-MM-DD` calendar key. */
export function isDayKey(key) {
  return typeof key === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(key)
}

/** Whether a value is an acceptable token or counter amount. */
function isAmount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * Repair one calendar-day value across document versions: a plain number is
 * a legacy v1 day, an object with `calls` but no success/failure breakdown
 * is a v2 day (its calls were successful assistant messages), anything
 * else — including numbers that were never valid amounts — is dropped.
 * @param value - stored day value, anything.
 * @returns `{ tokens, success, failure }`, or `null` when the day must be dropped.
 */
function sanitizeDay(value) {
  if (typeof value === 'number') return isAmount(value) ? { tokens: value, success: 0, failure: 0 } : null
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const tokens = isAmount(value.tokens) ? value.tokens : 0
  if (isAmount(value.success) || isAmount(value.failure)) {
    return {
      tokens,
      success: isAmount(value.success) ? value.success : 0,
      failure: isAmount(value.failure) ? value.failure : 0,
    }
  }
  return { tokens, success: isAmount(value.calls) ? value.calls : 0, failure: 0 }
}

/**
 * Repair an arbitrary value into a valid ledger: unknown shapes fall back to
 * empty, malformed keys or amounts are dropped, and only the most recent
 * `maxDays` calendar days survive.
 * @param value - anything (typically a parsed ledger file).
 * @param maxDays - recent days to keep.
 * @returns a valid ledger document.
 */
export function sanitizeLedger(value, maxDays = MAX_LEDGER_DAYS) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return emptyLedger()
  const days = value.days
  if (days === null || typeof days !== 'object' || Array.isArray(days)) return emptyLedger()
  const cleaned = {}
  for (const key of Object.keys(days)) {
    if (!isDayKey(key)) continue
    const day = sanitizeDay(days[key])
    if (day !== null) cleaned[key] = day
  }
  return pruneLedger({ version: LEDGER_VERSION, days: cleaned }, maxDays)
}

/**
 * Drop every day but the most recent `maxDays`.
 * @param ledger - ledger document.
 * @param maxDays - recent days to keep.
 * @returns a pruned ledger (the input is not mutated).
 */
export function pruneLedger(ledger, maxDays = MAX_LEDGER_DAYS) {
  const keys = Object.keys(ledger.days).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
  const keep = new Set(keys.slice(0, Math.max(0, maxDays)))
  const days = {}
  for (const key of Object.keys(ledger.days)) {
    if (keep.has(key)) days[key] = ledger.days[key]
  }
  return { version: LEDGER_VERSION, days }
}

/**
 * Add one usage event's totals to a calendar day.
 * @param ledger - ledger document.
 * @param dateKey - `YYYY-MM-DD` bucket.
 * @param tokens - the event's token count.
 * @param success - how many successful calls this record stands for (default 0).
 * @param failure - how many failed calls this record stands for (default 0).
 * @returns a new ledger; a day key that is invalid or an increment with no
 *   acceptable amount returns the input unchanged.
 */
export function recordUsage(ledger, dateKey, tokens, success = 0, failure = 0) {
  if (!isDayKey(dateKey)) return ledger
  const tokenInc = isAmount(tokens) ? tokens : 0
  const successInc = isAmount(success) ? success : 0
  const failureInc = isAmount(failure) ? failure : 0
  if (tokenInc === 0 && successInc === 0 && failureInc === 0) return ledger
  const stored = sanitizeDay(ledger.days[dateKey])
  const day = stored === null ? emptyDay() : stored
  const days = {
    ...ledger.days,
    [dateKey]: {
      tokens: day.tokens + tokenInc,
      success: day.success + successInc,
      failure: day.failure + failureInc,
    },
  }
  return pruneLedger({ version: LEDGER_VERSION, days }, MAX_LEDGER_DAYS)
}

/**
 * Replace (not add to) one calendar day's totals.
 *
 * The backfill recomputes a day in full from the session logs, so its result
 * must overwrite whatever partial value earlier host runs accumulated.
 * @param ledger - ledger document.
 * @param dateKey - `YYYY-MM-DD` bucket.
 * @param tokens - the day's recomputed token total; invalid values count as 0.
 * @param success - the day's recomputed success count; invalid values count as 0.
 * @param failure - the day's recomputed failure count; invalid values count as 0.
 * @returns a new ledger; an invalid day key returns the input unchanged.
 */
export function replaceUsage(ledger, dateKey, tokens, success = 0, failure = 0) {
  if (!isDayKey(dateKey)) return ledger
  const days = { ...ledger.days, [dateKey]: sanitizeDay({ tokens, success, failure }) || emptyDay() }
  return pruneLedger({ version: LEDGER_VERSION, days }, MAX_LEDGER_DAYS)
}

/**
 * The accumulated totals of one calendar day.
 * @param ledger - ledger document.
 * @param dateKey - `YYYY-MM-DD` bucket.
 * @returns `{ tokens, success, failure }`; a day without records counts as zeros.
 */
export function todayTotals(ledger, dateKey) {
  const value = ledger && ledger.days ? ledger.days[dateKey] : undefined
  const day = sanitizeDay(value)
  return day === null ? emptyDay() : day
}

/**
 * The accumulated token count of one calendar day.
 * @param ledger - ledger document.
 * @param dateKey - `YYYY-MM-DD` bucket.
 * @returns the day's tokens; a day without records counts as 0.
 */
export function todayTokens(ledger, dateKey) {
  return todayTotals(ledger, dateKey).tokens
}

/**
 * The most recent `count` calendar days ending at `endKey`, oldest first.
 *
 * Days without records count as zeros, so a caller always receives exactly
 * `count` rows and can chart a full window; `calls` is the derived
 * `success + failure` of the day.
 * @param ledger - ledger document.
 * @param endKey - `YYYY-MM-DD` the window ends on (inclusive, usually today).
 * @param count - how many days the window spans (default 7).
 * @returns `[{ date, tokens, calls, success, failure }, ...]`, oldest first;
 *   an unusable `endKey` yields rows with `date: null` and zero totals.
 */
export function recentDays(ledger, endKey, count = 7) {
  const total = typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : 7
  const days = ledger !== null && typeof ledger === 'object' && ledger.days !== null && typeof ledger.days === 'object'
    ? ledger.days
    : {}
  const rows = []
  for (let index = total - 1; index >= 0; index -= 1) {
    const date = shiftDateKey(endKey, -index)
    const day = date === null
      ? emptyDay()
      : todayTotals({ days }, date)
    rows.push({
      date,
      tokens: day.tokens,
      success: day.success,
      failure: day.failure,
      calls: day.success + day.failure,
    })
  }
  return rows
}

/**
 * Render a ledger to its on-disk JSON document.
 * @param ledger - ledger document.
 * @returns the serialized text.
 */
export function serializeLedger(ledger) {
  return JSON.stringify({ version: LEDGER_VERSION, days: { ...ledger.days } }, null, 2)
}

/**
 * Parse an on-disk JSON document into a valid ledger.
 * @param text - file contents, anything.
 * @returns a valid ledger; garbage becomes empty instead of throwing.
 */
export function deserializeLedger(text) {
  if (typeof text !== 'string' || text.trim() === '') return emptyLedger()
  try {
    return sanitizeLedger(JSON.parse(text))
  } catch {
    return emptyLedger()
  }
}
