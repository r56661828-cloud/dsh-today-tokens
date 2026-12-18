/**
 * Pure ledger state for the today-tokens bundle: no IO, no timers, no host
 * services. The durable document is a per-session materialized view:
 *
 *   { version: 5, sessions: { [id]: { updatedAt, maxSeq, days } }, legacyDays? }
 *
 * `days` is never persisted; it is always derived as the sum of every session
 * partition (plus `legacyDays` while a pre-v5 ledger is waiting for its one
 * full rebuild). Everything here is a plain function over plain values so the
 * store, the reconciler and the tests can drive them directly.
 * @module dsh-today-tokens/host/ledger
 */

/** Current ledger document version. */
export const LEDGER_VERSION = 5

/** Number of local calendar days shown and retained (today-6 .. today). */
export const RECENT_DAYS = 7

/**
 * Partition used for live usage that carries no usable session id. It is not
 * a real session log, so a full rebuild carries it over instead of dropping it.
 */
export const SYNTHETIC_SESSION_ID = 'synthetic:live'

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

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

/** Whether a four-digit proleptic Gregorian year is a leap year. */
function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
}

/**
 * Parse a `YYYY-MM-DD` key into its real calendar parts.
 * @param key - candidate day key.
 * @returns `{ year, month, day }`, or `null` for a malformed or impossible date.
 */
function parseDayKey(key) {
  if (typeof key !== 'string' || key.length !== 10) return null
  if (key.charCodeAt(4) !== 45 || key.charCodeAt(7) !== 45) return null
  for (let index = 0; index < 10; index += 1) {
    if (index === 4 || index === 7) continue
    const code = key.charCodeAt(index)
    if (code < 48 || code > 57) return null
  }
  const year = (key.charCodeAt(0) - 48) * 1000
    + (key.charCodeAt(1) - 48) * 100
    + (key.charCodeAt(2) - 48) * 10
    + (key.charCodeAt(3) - 48)
  const month = (key.charCodeAt(5) - 48) * 10 + (key.charCodeAt(6) - 48)
  const day = (key.charCodeAt(8) - 48) * 10 + (key.charCodeAt(9) - 48)
  if (month < 1 || month > 12) return null
  const maxDay = month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]
  if (day < 1 || day > maxDay) return null
  return { year, month, day }
}

/** Whether a value is a real `YYYY-MM-DD` calendar key. */
export function isDayKey(key) {
  return parseDayKey(key) !== null
}

/** Days since 1970-01-01 for a proleptic Gregorian calendar date. */
function daysFromCivil(year, month, day) {
  const adjustedYear = year - (month <= 2 ? 1 : 0)
  const era = Math.floor(adjustedYear / 400)
  const yearOfEra = adjustedYear - era * 400
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear
  return era * 146097 + dayOfEra - 719468
}

/** Proleptic Gregorian calendar date for a day count since 1970-01-01. */
function civilFromDays(dayNumber) {
  const shifted = dayNumber + 719468
  const era = Math.floor(shifted / 146097)
  const dayOfEra = shifted - era * 146097
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365,
  )
  const year = yearOfEra + era * 400
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100))
  const monthPrime = Math.floor((5 * dayOfYear + 2) / 153)
  const day = dayOfYear - Math.floor((153 * monthPrime + 2) / 5) + 1
  const month = monthPrime + (monthPrime < 10 ? 3 : -9)
  return { year: year + (month <= 2 ? 1 : 0), month, day }
}

/** Render parsed calendar parts as `YYYY-MM-DD`. */
function formatDayKey(parts) {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

/** Shift parsed calendar parts by whole days, staying within years 0000-9999. */
function shiftParsedDayKey(parts, delta) {
  const step = typeof delta === 'number' && Number.isInteger(delta) ? delta : NaN
  if (!Number.isFinite(step)) return null
  // A span this large can never land inside 0000..9999; reject it before
  // the integer day arithmetic loses precision.
  if (step < -4000000 || step > 4000000) return null
  const shifted = civilFromDays(daysFromCivil(parts.year, parts.month, parts.day) + step)
  if (shifted.year < 0 || shifted.year > 9999) return null
  return formatDayKey(shifted)
}

/**
 * Shift a real `YYYY-MM-DD` calendar key by whole local calendar days.
 *
 * The arithmetic runs on UTC day boundaries, so daylight-saving changes can
 * never repeat or skip a calendar day: a day key is a date, not an instant.
 * @param dateKey - `YYYY-MM-DD` bucket.
 * @param delta - whole days to add (negative goes back).
 * @returns the shifted key, or `null` when the input is not a real day key.
 */
export function shiftDateKey(dateKey, delta) {
  const parts = parseDayKey(dateKey)
  if (parts === null) return null
  return shiftParsedDayKey(parts, delta)
}

/**
 * The inclusive display/retention window ending on `todayKey`.
 * @param todayKey - local today (`YYYY-MM-DD`); defaults to the local today.
 * @returns `{ fromKey, toKey }`, or `null` when `todayKey` is not a real day.
 */
export function windowBounds(todayKey = localDateKey()) {
  const parts = parseDayKey(todayKey)
  if (parts === null) return null
  const fromKey = shiftParsedDayKey(parts, -(RECENT_DAYS - 1))
  return fromKey === null ? null : { fromKey, toKey: todayKey }
}

/**
 * The `RECENT_DAYS` window keys, oldest first.
 * @param todayKey - local today (`YYYY-MM-DD`).
 * @returns an array of day keys (empty when `todayKey` is unusable).
 */
export function recentWindowKeys(todayKey = localDateKey()) {
  const bounds = windowBounds(todayKey)
  if (bounds === null) return []
  const keys = []
  for (let offset = 0; offset < RECENT_DAYS; offset += 1) {
    keys.push(shiftDateKey(bounds.fromKey, offset))
  }
  return keys
}

/**
 * Whether a day key is a real day inside precomputed window bounds.
 * @param dateKey - candidate day key.
 * @param bounds - inclusive window bounds from `windowBounds`, or `null`.
 */
function isInWindowBounds(dateKey, bounds) {
  if (!bounds || typeof dateKey !== 'string') return false
  if (dateKey < bounds.fromKey || dateKey > bounds.toKey) return false
  return isDayKey(dateKey)
}

/**
 * Whether a day key is a real day inside `[today-6, today]`.
 * @param dateKey - candidate day key.
 * @param todayKey - local today (`YYYY-MM-DD`).
 */
export function isInWindow(dateKey, todayKey = localDateKey()) {
  return isInWindowBounds(dateKey, windowBounds(todayKey))
}

/**
 * The mutually exclusive token breakdown of one usage block: uncached input,
 * cache-hit input, cache-write input and output. `reasoningTokens` is already
 * inside output, so it is never included again; every field must be a finite
 * non-negative number or it counts as zero.
 * @param usage - the `event.data.usage` object, or anything.
 * @returns `{ inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens }`.
 */
export function usageBreakdown(usage) {
  const breakdown = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
  if (usage === null || typeof usage !== 'object') return breakdown
  for (const field of ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens']) {
    const value = usage[field]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) breakdown[field] = value
  }
  return breakdown
}

/**
 * The token count of one assistant message usage block: the sum of the four
 * mutually exclusive fields (input + cacheRead + cacheWrite + output).
 * `reasoningTokens` is already inside output, so it is never added again;
 * every field must be a finite non-negative number or it counts as zero.
 * @param usage - the `event.data.usage` object, or anything.
 * @returns the non-negative token count for that message.
 */
export function usageTokens(usage) {
  const breakdown = usageBreakdown(usage)
  return breakdown.inputTokens + breakdown.cacheReadTokens + breakdown.cacheWriteTokens + breakdown.outputTokens
}

/** Sum the four mutually exclusive breakdown fields. */
function breakdownTotal(breakdown) {
  return breakdown.inputTokens + breakdown.cacheReadTokens + breakdown.cacheWriteTokens + breakdown.outputTokens
}

/** The event totals for an event that carries no token usage. */
function zeroEventTotals(success, failure) {
  return {
    tokens: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    success,
    failure,
  }
}

/** The event totals for a successful event that may carry a usage block. */
function usageEventTotals(usage) {
  const breakdown = usageBreakdown(usage)
  return {
    tokens: breakdownTotal(breakdown),
    ...breakdown,
    success: 1,
    failure: 0,
  }
}

/**
 * The totals one session event contributes.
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
 * @returns `{ tokens, inputTokens, cacheReadTokens, cacheWriteTokens,
 *   outputTokens, success, failure }`, or `null` for ignored events.
 */
export function eventTotals(type, data) {
  const usage = data !== null && typeof data === 'object'
    && data.usage !== null && typeof data.usage === 'object'
    ? data.usage
    : undefined
  switch (type) {
    case 'assistant/message':
      return usageEventTotals(usage)
    case 'assistant/attempt':
      return zeroEventTotals(0, 1)
    case 'compaction/summary':
      if (data !== null && typeof data === 'object' && (data.llmStreamCall === true || usage !== undefined)) {
        return usageEventTotals(usage)
      }
      return null
    case 'compaction/end':
      return data !== null && typeof data === 'object' && typeof data.error === 'string' && data.error !== ''
        ? zeroEventTotals(0, 1)
        : null
    case 'session/title-llm-request':
      return zeroEventTotals(1, 0)
    default:
      return null
  }
}

/** A fresh, empty ledger document. */
export function emptyLedger() {
  return { version: LEDGER_VERSION, sessions: {}, days: {} }
}

/** A fresh, empty calendar-day total. */
export function emptyDay() {
  return {
    tokens: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    success: 0,
    failure: 0,
  }
}

/** Whether a value is a finite non-negative counter/token amount. */
function isAmount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** Whether a value is a plain object (not null, not an array). */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Own-property check that is safe for arbitrary keys. */
function hasOwn(object, key) {
  return isPlainObject(object) && Object.prototype.hasOwnProperty.call(object, key)
}

/** Keys that would corrupt a plain object if assigned as properties. */
function isUnsafeKey(key) {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

/**
 * Repair one calendar-day value across document versions: a plain number is
 * a legacy v1 day, an object with `calls` but no success/failure breakdown
 * is a v2 day (its calls were successful assistant messages), anything
 * else — including numbers that were never valid amounts — is dropped.
 * @param value - stored day value, anything.
 * The four breakdown fields are sanitized independently; a positive `tokens`
 * amount is preserved (legacy rows may carry only `tokens` with zero
 * breakdown), while a missing or zero `tokens` falls back to the breakdown
 * sum.
 * @returns `{ tokens, inputTokens, cacheReadTokens, cacheWriteTokens,
 *   outputTokens, success, failure }`, or `null` when the day must be dropped.
 */
function sanitizeDay(value) {
  if (typeof value === 'number') {
    return isAmount(value) ? { ...emptyDay(), tokens: value } : null
  }
  if (!isPlainObject(value)) return null
  const breakdown = {
    inputTokens: isAmount(value.inputTokens) ? value.inputTokens : 0,
    cacheReadTokens: isAmount(value.cacheReadTokens) ? value.cacheReadTokens : 0,
    cacheWriteTokens: isAmount(value.cacheWriteTokens) ? value.cacheWriteTokens : 0,
    outputTokens: isAmount(value.outputTokens) ? value.outputTokens : 0,
  }
  const detailSum = breakdownTotal(breakdown)
  const tokens = isAmount(value.tokens) && value.tokens > 0 ? value.tokens : detailSum
  if (isAmount(value.success) || isAmount(value.failure)) {
    return {
      tokens,
      ...breakdown,
      success: isAmount(value.success) ? value.success : 0,
      failure: isAmount(value.failure) ? value.failure : 0,
    }
  }
  return { tokens, ...breakdown, success: isAmount(value.calls) ? value.calls : 0, failure: 0 }
}

/**
 * Sanitize a day map, keeping only real window days with valid values.
 * @param days - raw day map, anything.
 * @param bounds - inclusive window bounds from `windowBounds`.
 * @returns a fresh day map (never the input).
 */
function sanitizeDayMap(days, bounds) {
  const cleaned = {}
  if (!isPlainObject(days)) return cleaned
  for (const key of Object.keys(days)) {
    if (!isInWindowBounds(key, bounds)) continue
    const day = sanitizeDay(days[key])
    if (day !== null) cleaned[key] = day
  }
  return cleaned
}

/**
 * Normalize one v5 session partition and drop entries with neither window
 * days nor an updatedAt inside the window.
 * @param value - raw session entry.
 * @param bounds - inclusive window bounds from `windowBounds`.
 * @returns `{ updatedAt, maxSeq, days }`, or `null` when the entry is cleaned.
 */
function normalizeSessionEntry(value, bounds) {
  if (!isPlainObject(value)) return null
  const days = sanitizeDayMap(value.days, bounds)
  const updatedAt = typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt)
    ? value.updatedAt
    : null
  const maxSeq = typeof value.maxSeq === 'number' && Number.isFinite(value.maxSeq) && value.maxSeq >= 0
    ? value.maxSeq
    : null
  let updatedInWindow = false
  if (updatedAt !== null) {
    const date = new Date(updatedAt)
    updatedInWindow = !Number.isNaN(date.getTime()) && isInWindowBounds(localDateKey(date), bounds)
  }
  if (Object.keys(days).length === 0 && !updatedInWindow) return null
  return { updatedAt, maxSeq, days }
}

/**
 * Sanitize a v5 sessions map.
 * @param sessions - raw sessions object.
 * @param bounds - inclusive window bounds from `windowBounds`.
 */
function sanitizeSessionsMap(sessions, bounds) {
  const cleaned = {}
  if (!isPlainObject(sessions)) return cleaned
  for (const id of Object.keys(sessions)) {
    if (id === '' || isUnsafeKey(id)) continue
    const entry = normalizeSessionEntry(sessions[id], bounds)
    if (entry !== null) cleaned[id] = entry
  }
  return cleaned
}

/** Sort day-map keys for deterministic serialization. */
function sortedDays(days) {
  const out = {}
  for (const key of Object.keys(days).sort()) out[key] = days[key]
  return out
}

/** Derive aggregate day totals using precomputed window bounds. */
function aggregateDaysWithBounds(sessions, legacyDays, bounds) {
  const days = {}
  const addMap = (dayMap) => {
    if (!isPlainObject(dayMap)) return
    for (const key of Object.keys(dayMap)) {
      if (!isInWindowBounds(key, bounds)) continue
      const day = sanitizeDay(dayMap[key])
      if (day === null) continue
      const bucket = days[key] || emptyDay()
      days[key] = {
        tokens: bucket.tokens + day.tokens,
        inputTokens: bucket.inputTokens + day.inputTokens,
        cacheReadTokens: bucket.cacheReadTokens + day.cacheReadTokens,
        cacheWriteTokens: bucket.cacheWriteTokens + day.cacheWriteTokens,
        outputTokens: bucket.outputTokens + day.outputTokens,
        success: bucket.success + day.success,
        failure: bucket.failure + day.failure,
      }
    }
  }
  addMap(legacyDays)
  if (isPlainObject(sessions)) {
    for (const id of Object.keys(sessions)) {
      const entry = sessions[id]
      if (isPlainObject(entry)) addMap(entry.days)
    }
  }
  return sortedDays(days)
}

/**
 * Derive the aggregate day totals from every session partition and the
 * optional legacy day map. This is the one place the `days` invariant is
 * defined: `days = legacyDays + Σ sessions[*].days` (window dates only).
 * @param sessions - v5 session map.
 * @param legacyDays - optional pre-v5 aggregate day map.
 * @param todayKey - local today.
 * @returns aggregate `{ 'YYYY-MM-DD': { tokens, inputTokens, cacheReadTokens,
 *   cacheWriteTokens, outputTokens, success, failure } }`.
 */
export function aggregateDays(sessions, legacyDays, todayKey = localDateKey()) {
  return aggregateDaysWithBounds(sessions, legacyDays, windowBounds(todayKey))
}

/**
 * Build a canonical in-memory ledger from sanitized sessions and optional
 * legacy days, deriving its aggregate `days`.
 * @param sessions - sanitized session map.
 * @param legacyDays - optional sanitized legacy day map.
 * @param bounds - inclusive window bounds from `windowBounds`.
 */
function buildLedger(sessions, legacyDays, bounds) {
  const hasLegacy = isPlainObject(legacyDays) && Object.keys(legacyDays).length > 0
  const ledger = {
    version: LEDGER_VERSION,
    sessions: isPlainObject(sessions) ? sessions : {},
    days: aggregateDaysWithBounds(sessions, hasLegacy ? legacyDays : undefined, bounds),
  }
  if (hasLegacy) ledger.legacyDays = legacyDays
  return ledger
}

/**
 * Parse a decoded ledger value into a canonical state plus how the host
 * should reconcile it.
 * @param value - parsed JSON value, anything.
 * @param todayKey - local today.
 * @returns `{ mode: 'v5'|'legacy'|'corrupt', ledger }`.
 */
export function parseLedgerValue(value, todayKey = localDateKey()) {
  const today = isDayKey(todayKey) ? todayKey : localDateKey()
  const empty = emptyLedger()
  if (!isPlainObject(value)) return { mode: 'corrupt', ledger: empty }
  const bounds = windowBounds(today)

  if (value.version === LEDGER_VERSION) {
    if (!isPlainObject(value.sessions)) return { mode: 'corrupt', ledger: empty }
    if (value.legacyDays !== undefined && !isPlainObject(value.legacyDays)) {
      return { mode: 'corrupt', ledger: empty }
    }
    const sessions = sanitizeSessionsMap(value.sessions, bounds)
    const legacyDays = value.legacyDays !== undefined ? sanitizeDayMap(value.legacyDays, bounds) : {}
    const hasLegacy = Object.keys(legacyDays).length > 0
    const ledger = buildLedger(sessions, hasLegacy ? legacyDays : undefined, bounds)
    return { mode: hasLegacy ? 'legacy' : 'v5', ledger }
  }

  if (value.version === 4) {
    if (!isPlainObject(value.sessions)) return { mode: 'corrupt', ledger: empty }
    if (value.legacyDays !== undefined && !isPlainObject(value.legacyDays)) {
      return { mode: 'corrupt', ledger: empty }
    }
    // A v4 ledger has no token breakdown. Fold its partition totals and
    // legacyDays into one zero-breakdown legacy day map so the old totals
    // stay servable immediately while the background full rebuild recovers
    // the per-day breakdown from session logs.
    const sessions = sanitizeSessionsMap(value.sessions, bounds)
    const legacyDays = value.legacyDays !== undefined ? sanitizeDayMap(value.legacyDays, bounds) : {}
    const aggregate = aggregateDaysWithBounds(sessions, legacyDays, bounds)
    // v4 never carried a breakdown: strip any stray detail fields so the
    // migrated legacy totals stay explicitly zero-breakdown.
    for (const key of Object.keys(aggregate)) {
      const day = aggregate[key]
      aggregate[key] = {
        ...emptyDay(),
        tokens: day.tokens,
        success: day.success,
        failure: day.failure,
      }
    }
    const hasLegacy = Object.keys(aggregate).length > 0
    const ledger = buildLedger({}, hasLegacy ? aggregate : undefined, bounds)
    return { mode: 'legacy', ledger }
  }

  const legacyVersion = value.version === 1 || value.version === 2 || value.version === 3
    || (value.version === undefined && isPlainObject(value.days))
  if (legacyVersion) {
    if (!isPlainObject(value.days)) return { mode: 'corrupt', ledger: empty }
    const legacyDays = sanitizeDayMap(value.days, bounds)
    const hasLegacy = Object.keys(legacyDays).length > 0
    const ledger = buildLedger({}, hasLegacy ? legacyDays : undefined, bounds)
    return { mode: 'legacy', ledger }
  }
  return { mode: 'corrupt', ledger: empty }
}

/**
 * Repair an arbitrary value into a canonical v5 ledger: unknown shapes fall
 * back to empty, malformed keys/amounts are dropped, and only the recent
 * window ending today survives.
 * @param value - anything (typically a parsed ledger file).
 * @param todayKey - local today.
 * @returns a valid v5 ledger document.
 */
export function sanitizeLedger(value, todayKey = localDateKey()) {
  return parseLedgerValue(value, todayKey).ledger
}

/**
 * Replace one session's partition atomically and keep the aggregate days in
 * sync by subtracting the old partition's days and adding the new ones.
 * @param ledger - current v5 ledger.
 * @param sessionId - session partition key (empty falls back to synthetic).
 * @param entry - new `{ updatedAt, maxSeq, days }` entry, or `null` to remove.
 * @param todayKey - local today.
 * @returns a new ledger; the input is not mutated.
 */
export function replaceSessionPartition(ledger, sessionId, entry, todayKey = localDateKey()) {
  const today = isDayKey(todayKey) ? todayKey : localDateKey()
  return replaceSessionPartitionWithBounds(ledger, sessionId, entry, windowBounds(today))
}

function replaceSessionPartitionWithBounds(ledger, sessionId, entry, bounds) {
  const source = isPlainObject(ledger) ? ledger : emptyLedger()
  const id = typeof sessionId === 'string' && sessionId !== '' && !isUnsafeKey(sessionId)
    ? sessionId
    : SYNTHETIC_SESSION_ID
  const sessions = { ...(isPlainObject(source.sessions) ? source.sessions : {}) }
  const old = hasOwn(sessions, id) ? sessions[id] : null
  const normalized = normalizeSessionEntry(entry, bounds)
  if (normalized === null) delete sessions[id]
  else sessions[id] = normalized

  const days = { ...(isPlainObject(source.days) ? source.days : {}) }
  const adjust = (dayMap, sign) => {
    if (!isPlainObject(dayMap)) return
    for (const key of Object.keys(dayMap)) {
      if (!isInWindowBounds(key, bounds)) continue
      const day = sanitizeDay(dayMap[key])
      if (day === null) continue
      const bucket = isPlainObject(days[key]) ? (sanitizeDay(days[key]) || emptyDay()) : emptyDay()
      bucket.tokens += sign * day.tokens
      bucket.inputTokens = Math.max(0, bucket.inputTokens + sign * day.inputTokens)
      bucket.cacheReadTokens = Math.max(0, bucket.cacheReadTokens + sign * day.cacheReadTokens)
      bucket.cacheWriteTokens = Math.max(0, bucket.cacheWriteTokens + sign * day.cacheWriteTokens)
      bucket.outputTokens = Math.max(0, bucket.outputTokens + sign * day.outputTokens)
      bucket.success += sign * day.success
      bucket.failure += sign * day.failure
      days[key] = bucket
    }
  }
  adjust(old === null ? null : old.days, -1)
  adjust(normalized === null ? null : normalized.days, 1)

  for (const key of Object.keys(days)) {
    if (!isInWindowBounds(key, bounds)) {
      delete days[key]
      continue
    }
    const kept = normalized !== null && hasOwn(normalized.days, key)
      || isPlainObject(source.legacyDays) && hasOwn(source.legacyDays, key)
      || Object.keys(sessions).some((otherId) => {
        if (otherId === id) return false
        const other = sessions[otherId]
        return isPlainObject(other) && isPlainObject(other.days) && hasOwn(other.days, key)
      })
    if (!kept) delete days[key]
  }

  const next = { version: LEDGER_VERSION, sessions, days: sortedDays(days) }
  if (isPlainObject(source.legacyDays) && Object.keys(source.legacyDays).length > 0) {
    next.legacyDays = source.legacyDays
  }
  return next
}

/**
 * Update a session's trusted metadata without touching its day totals.
 * @param ledger - current v5 ledger.
 * @param sessionId - session partition key.
 * @param patch - `{ updatedAt?, maxSeq? }`.
 * @returns a new ledger (the input when nothing changed).
 */
export function updateSessionMeta(ledger, sessionId, patch = {}) {
  if (!hasOwn(ledger.sessions, sessionId)) return ledger
  const old = ledger.sessions[sessionId]
  const updatedAt = typeof patch.updatedAt === 'number' && Number.isFinite(patch.updatedAt)
    ? patch.updatedAt
    : old.updatedAt
  const maxSeq = typeof patch.maxSeq === 'number' && Number.isFinite(patch.maxSeq) && patch.maxSeq >= 0
    ? patch.maxSeq
    : old.maxSeq
  if (updatedAt === old.updatedAt && maxSeq === old.maxSeq) return ledger
  return {
    version: LEDGER_VERSION,
    sessions: { ...ledger.sessions, [sessionId]: { ...old, updatedAt, maxSeq } },
    days: ledger.days,
    ...(ledger.legacyDays !== undefined ? { legacyDays: ledger.legacyDays } : {}),
  }
}

/**
 * Apply one live usage contribution to a session partition (or to the
 * synthetic partition when the session id is unusable), advancing maxSeq when
 * a usable sequence number is supplied.
 * @param ledger - current v5 ledger.
 * @param event - `{ sessionId, seq, tokens, inputTokens?, cacheReadTokens?,
 *   cacheWriteTokens?, outputTokens?, success, failure, at }`.
 * @param todayKey - local today.
 * @param options - `dedupeSeq` skips a direct live event whose finite seq is
 *   already at or below the session's stored maxSeq (pending-merge callers
 *   leave it off: unadopted sessions must not drop queued events).
 * @returns a new ledger (the input when the event does not count or falls
 *   outside the window).
 */
export function applyLiveUsage(ledger, event, todayKey = localDateKey(), { dedupeSeq = false } = {}) {
  if (!isPlainObject(event)) return ledger
  const today = isDayKey(todayKey) ? todayKey : localDateKey()
  return applyLiveUsageWithBounds(ledger, event, windowBounds(today), dedupeSeq)
}

/**
 * Apply one already-validated live event using precomputed window bounds.
 * @param ledger - current v5 ledger.
 * @param event - plain live usage event.
 * @param bounds - inclusive window bounds from `windowBounds`.
 * @param dedupeSeq - whether to skip events at or below the stored maxSeq.
 */
function applyLiveUsageWithBounds(ledger, event, bounds, dedupeSeq) {
  const breakdown = {
    inputTokens: isAmount(event.inputTokens) ? event.inputTokens : 0,
    cacheReadTokens: isAmount(event.cacheReadTokens) ? event.cacheReadTokens : 0,
    cacheWriteTokens: isAmount(event.cacheWriteTokens) ? event.cacheWriteTokens : 0,
    outputTokens: isAmount(event.outputTokens) ? event.outputTokens : 0,
  }
  const detailSum = breakdownTotal(breakdown)
  const suppliedTokens = isAmount(event.tokens) ? event.tokens : 0
  const tokens = detailSum > 0 ? detailSum : suppliedTokens
  const success = isAmount(event.success) ? event.success : 0
  const failure = isAmount(event.failure) ? event.failure : 0
  if (tokens === 0 && success === 0 && failure === 0) return ledger
  const at = event.at instanceof Date && !Number.isNaN(event.at.getTime()) ? event.at : new Date()
  const dayKey = localDateKey(at)
  if (!isInWindowBounds(dayKey, bounds)) return ledger
  const id = typeof event.sessionId === 'string' && event.sessionId !== '' && !isUnsafeKey(event.sessionId)
    ? event.sessionId
    : SYNTHETIC_SESSION_ID
  const old = hasOwn(ledger.sessions, id) ? ledger.sessions[id] : null
  const oldDays = old !== null && isPlainObject(old.days) ? old.days : {}
  const bucket = sanitizeDay(oldDays[dayKey]) || emptyDay()
  const days = {
    ...oldDays,
    [dayKey]: {
      tokens: bucket.tokens + tokens,
      inputTokens: bucket.inputTokens + breakdown.inputTokens,
      cacheReadTokens: bucket.cacheReadTokens + breakdown.cacheReadTokens,
      cacheWriteTokens: bucket.cacheWriteTokens + breakdown.cacheWriteTokens,
      outputTokens: bucket.outputTokens + breakdown.outputTokens,
      success: bucket.success + success,
      failure: bucket.failure + failure,
    },
  }
  const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) && event.seq >= 0
    ? event.seq
    : null
  const oldMax = old !== null && typeof old.maxSeq === 'number' && Number.isFinite(old.maxSeq)
    ? old.maxSeq
    : null
  if (dedupeSeq && seq !== null && oldMax !== null && seq <= oldMax) return ledger
  const maxSeq = seq === null ? oldMax : oldMax === null ? seq : Math.max(oldMax, seq)
  const updatedAt = old !== null && typeof old.updatedAt === 'number' && Number.isFinite(old.updatedAt)
    ? old.updatedAt
    : null
  return replaceSessionPartitionWithBounds(ledger, id, { updatedAt, maxSeq, days }, bounds)
}

/**
 * Merge queued live events after a reconcile pass. An event is skipped only
 * when its session's snapshot was adopted in this pass, its sequence is at
 * or below that snapshot's maxSeq, and its local calendar day falls inside
 * the fold window that snapshot was read with (`snapshotWindow`). Events on
 * days outside that window were never folded into the snapshot's days — for
 * example an event arriving after a pass crosses midnight — so their seq
 * being covered by maxSeq must not dedupe them.
 * @param ledger - current v5 ledger.
 * @param pending - queued live event records.
 * @param adopted - `{ [sessionId]: maxSeq }` for sessions adopted this pass.
 * @param todayKey - local today.
 * @param snapshotWindow - `{ fromKey, toKey }` the adopted snapshots were
 *   folded with; defaults to the current display window for compatibility.
 * @returns `{ ledger, changed }`.
 */
export function applyPendingEvents(
  ledger,
  pending,
  adopted,
  todayKey = localDateKey(),
  snapshotWindow = null,
) {
  let next = ledger
  let changed = false
  if (!Array.isArray(pending)) return { ledger: next, changed }
  const window = isPlainObject(snapshotWindow)
    && isDayKey(snapshotWindow.fromKey) && isDayKey(snapshotWindow.toKey)
    && snapshotWindow.fromKey <= snapshotWindow.toKey
    ? { fromKey: snapshotWindow.fromKey, toKey: snapshotWindow.toKey }
    : windowBounds(todayKey)
  const bounds = windowBounds(isDayKey(todayKey) ? todayKey : localDateKey())
  for (const item of pending) {
    if (!isPlainObject(item)) continue
    const id = typeof item.sessionId === 'string' && item.sessionId !== '' ? item.sessionId : null
    if (id !== null && hasOwn(adopted, id)) {
      const snapshotMax = adopted[id]
      const at = item.at instanceof Date && !Number.isNaN(item.at.getTime()) ? item.at : null
      const eventDay = at === null ? null : localDateKey(at)
      if (typeof item.seq === 'number' && Number.isFinite(item.seq)
        && typeof snapshotMax === 'number' && Number.isFinite(snapshotMax)
        && item.seq <= snapshotMax
        && eventDay !== null && window !== null
        && eventDay >= window.fromKey && eventDay <= window.toKey) continue
    }
    const before = next
    next = applyLiveUsageWithBounds(next, {
      sessionId: id,
      seq: item.seq,
      tokens: item.tokens,
      inputTokens: item.inputTokens,
      cacheReadTokens: item.cacheReadTokens,
      cacheWriteTokens: item.cacheWriteTokens,
      outputTokens: item.outputTokens,
      success: item.success,
      failure: item.failure,
      at: item.at,
    }, bounds, false)
    if (next !== before) changed = true
  }
  return { ledger: next, changed }
}

/**
 * Adopt a freshly rebuilt session map, preserving the synthetic partition
 * (it cannot be reconstructed from session logs), optionally keeping
 * `legacyDays` and deriving the aggregate.
 * @param ledger - current v5 ledger.
 * @param nextSessions - session map built by a full rebuild.
 * @param legacyDays - legacy day map to keep, or `undefined` to clear it.
 * @param todayKey - local today.
 * @returns a canonical v5 ledger.
 */
export function adoptSessionMap(ledger, nextSessions, legacyDays, todayKey = localDateKey()) {
  const today = isDayKey(todayKey) ? todayKey : localDateKey()
  const bounds = windowBounds(today)
  const sessions = sanitizeSessionsMap(nextSessions, bounds)
  const oldSynthetic = isPlainObject(ledger)
    && isPlainObject(ledger.sessions)
    && hasOwn(ledger.sessions, SYNTHETIC_SESSION_ID)
    ? normalizeSessionEntry(ledger.sessions[SYNTHETIC_SESSION_ID], bounds)
    : null
  if (oldSynthetic !== null && !hasOwn(sessions, SYNTHETIC_SESSION_ID)) {
    sessions[SYNTHETIC_SESSION_ID] = oldSynthetic
  }
  const keptLegacy = isPlainObject(legacyDays) ? sanitizeDayMap(legacyDays, bounds) : undefined
  const hasLegacy = keptLegacy !== undefined && Object.keys(keptLegacy).length > 0
  return buildLedger(sessions, hasLegacy ? keptLegacy : undefined, bounds)
}

/**
 * Re-sanitize an in-memory ledger against a new local today: prune every
 * session partition and legacy day map to the current window and drop
 * entries whose updatedAt is outside it with no surviving days.
 * @param ledger - current ledger.
 * @param todayKey - local today.
 * @returns a canonical ledger (the input when nothing needed pruning is not
 *   required; a fresh canonical object is returned).
 */
export function pruneLedger(ledger, todayKey = localDateKey()) {
  const today = isDayKey(todayKey) ? todayKey : localDateKey()
  const bounds = windowBounds(today)
  const sessions = sanitizeSessionsMap(isPlainObject(ledger) ? ledger.sessions : {}, bounds)
  const legacyDays = isPlainObject(ledger) && isPlainObject(ledger.legacyDays)
    ? sanitizeDayMap(ledger.legacyDays, bounds)
    : undefined
  const hasLegacy = legacyDays !== undefined && Object.keys(legacyDays).length > 0
  return buildLedger(sessions, hasLegacy ? legacyDays : undefined, bounds)
}

/**
 * The accumulated totals of one calendar day.
 * @param ledger - ledger document.
 * @param dateKey - `YYYY-MM-DD` bucket.
 * @returns `{ tokens, inputTokens, cacheReadTokens, cacheWriteTokens,
 *   outputTokens, success, failure }`; a day without records counts as zeros.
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
 * @param count - how many days the window spans (default `RECENT_DAYS`).
 * @returns `[{ date, tokens, inputTokens, cacheReadTokens, cacheWriteTokens,
 *   outputTokens, calls, success, failure }, ...]`, oldest first;
 *   an unusable `endKey` yields rows with `date: null` and zero totals.
 */
export function recentDays(ledger, endKey, count = RECENT_DAYS) {
  const total = typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : RECENT_DAYS
  const days = ledger !== null && typeof ledger === 'object' && ledger.days !== null && typeof ledger.days === 'object'
    ? ledger.days
    : {}
  const rows = []
  for (let index = total - 1; index >= 0; index -= 1) {
    const date = shiftDateKey(endKey, -index)
    const day = date === null ? emptyDay() : todayTotals({ days }, date)
    rows.push({
      date,
      tokens: day.tokens,
      inputTokens: day.inputTokens,
      cacheReadTokens: day.cacheReadTokens,
      cacheWriteTokens: day.cacheWriteTokens,
      outputTokens: day.outputTokens,
      success: day.success,
      failure: day.failure,
      calls: day.success + day.failure,
    })
  }
  return rows
}

/**
 * Render a ledger to its on-disk v5 JSON document. The derived `days` map is
 * never written; `legacyDays` is written only while it exists.
 * @param ledger - ledger document.
 * @returns the serialized text.
 */
export function serializeLedger(ledger) {
  const sessions = isPlainObject(ledger) && isPlainObject(ledger.sessions) ? ledger.sessions : {}
  const document = { version: LEDGER_VERSION, sessions }
  if (isPlainObject(ledger) && isPlainObject(ledger.legacyDays) && Object.keys(ledger.legacyDays).length > 0) {
    document.legacyDays = ledger.legacyDays
  }
  return JSON.stringify(document, null, 2)
}

/**
 * Parse an on-disk JSON document into a valid ledger.
 * @param text - file contents, anything.
 * @param todayKey - local today.
 * @returns a valid ledger; garbage becomes empty instead of throwing.
 */
export function deserializeLedger(text, todayKey = localDateKey()) {
  return parseLedgerDocument(text, todayKey).ledger
}

/**
 * Parse an on-disk JSON document and report which reconciliation mode it
 * requires (`v5` incremental, `legacy` migration/rebuild, `corrupt` fresh).
 * @param text - file contents, anything.
 * @param todayKey - local today.
 * @returns `{ mode, ledger }`.
 */
export function parseLedgerDocument(text, todayKey = localDateKey()) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { mode: 'corrupt', ledger: emptyLedger() }
  }
  try {
    return parseLedgerValue(JSON.parse(text), todayKey)
  } catch {
    return { mode: 'corrupt', ledger: emptyLedger() }
  }
}
