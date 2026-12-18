/**
 * Reconcile orchestration for the today-tokens ledger: one cancellable pass
 * over the session list, injecting the optional host services and folding
 * only the sessions that need attention.
 *
 * Two modes exist:
 * - `incremental` (valid v5 ledger): skip unchanged sessions, use the
 *   lightweight `listEvents` metadata to skip snapshots when no counting event
 *   is new, otherwise replace just that session's partition.
 * - `fresh` / `legacy` (new, corrupt or pre-v5 ledger): read every window
 *   candidate snapshot and build a fresh session map; the caller decides
 *   whether it may be adopted.
 * @module dsh-today-tokens/host/reconcile
 */

import { foldSessionEventsByDay, runPool, DEFAULT_BACKFILL_CONCURRENCY } from './backfill.js'
import { isDayKey, localDateKey, shiftDateKey, RECENT_DAYS } from './ledger.js'

/** Event types that can ever contribute to the day's usage totals. */
export const COUNTING_EVENT_TYPES = new Set([
  'assistant/message',
  'assistant/attempt',
  'compaction/summary',
  'compaction/end',
  'session/title-llm-request',
])

/** Whether a value is a plain object. */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Whether the optional abort signal has fired. */
function isAborted(signal) {
  return signal !== undefined && signal !== null && typeof signal === 'object' && signal.aborted === true
}

/**
 * Normalize a `updatedAt`-like value to Unix epoch milliseconds.
 * @param value - number, Date or parseable date string.
 * @returns milliseconds, or `null` when unusable.
 */
function timestampOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.getTime()
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = new Date(value).getTime()
    return Number.isNaN(parsed) ? null : parsed
  }
  return null
}

/**
 * The local calendar day of an epoch timestamp, or `null`.
 * @param value - milliseconds since epoch.
 */
function localDayOfTimestamp(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : localDateKey(date)
}

/**
 * Inspect lightweight event metadata from `query.listEvents`: every record
 * must carry a finite sequence number and a string type, otherwise the
 * shortcut is unsafe and the caller must read the full snapshot. In the same
 * pass, detect whether any record above `cutoff` can contribute to usage.
 * @param records - listEvents result.
 * @param cutoff - trusted `entry.maxSeq`.
 * @returns `{ ok, maxSeq, hasNewCountingEvent }`.
 */
function inspectEventMetadata(records, cutoff) {
  let maxSeq = null
  let hasNewCountingEvent = false
  for (const record of records) {
    if (!isPlainObject(record)) return { ok: false, maxSeq, hasNewCountingEvent }
    if (typeof record.seq !== 'number' || !Number.isFinite(record.seq)) {
      return { ok: false, maxSeq, hasNewCountingEvent }
    }
    if (typeof record.type !== 'string') return { ok: false, maxSeq, hasNewCountingEvent }
    maxSeq = maxSeq === null ? record.seq : Math.max(maxSeq, record.seq)
    if (record.seq > cutoff && COUNTING_EVENT_TYPES.has(record.type)) hasNewCountingEvent = true
  }
  return { ok: true, maxSeq, hasNewCountingEvent }
}

/**
 * Whether the lightweight metadata shows a possible truncation/rewrite of the
 * log relative to the trusted entry.
 * @param entry - existing session partition.
 * @param metaMaxSeq - highest seq in `listEvents`, or `null`.
 */
function looksTruncated(entry, metaMaxSeq) {
  if (typeof entry.maxSeq !== 'number' || !Number.isFinite(entry.maxSeq)) return false
  return metaMaxSeq === null || metaMaxSeq < entry.maxSeq
}

/**
 * Execute one reconcile pass. Missing services soft-fail as
 * `unavailable`; listing failures as `listingFailed`; individual session
 * failures stay isolated in `failures` and never discard other sessions.
 * @param options - `state` (current v5 ledger), `mode`
 *   (`incremental`|`fresh`|`legacy`), `controller`, `query`, `todayKey`,
 *   `signal`, `log`, `concurrency`, and the optional incremental callbacks
 *   `onSession` / `onMetadata` (called as each session settles so a slow
 *   read never delays another session's update).
 * @returns a result with successful session snapshots, metadata-only updates,
 *   skipped ids, failures and pass status flags.
 */
export async function reconcilePass({
  state,
  mode = 'incremental',
  controller,
  query,
  todayKey = localDateKey(),
  signal,
  log = () => {},
  concurrency = DEFAULT_BACKFILL_CONCURRENCY,
  onSession,
  onMetadata,
} = {}) {
  const result = {
    ok: false,
    unavailable: false,
    aborted: false,
    listingFailed: false,
    fromKey: null,
    toKey: null,
    sessions: {},
    metadata: {},
    skipped: [],
    failures: [],
  }
  const toKey = isDayKey(todayKey) ? todayKey : localDateKey()
  const fromKey = shiftDateKey(toKey, -(RECENT_DAYS - 1))
  result.fromKey = fromKey
  result.toKey = toKey

  if (!controller || typeof controller.list !== 'function'
    || !query || typeof query.readSession !== 'function') {
    result.unavailable = true
    return result
  }
  if (isAborted(signal)) {
    result.aborted = true
    return result
  }

  let listed
  try {
    listed = await controller.list({}, signal)
  } catch (error) {
    log('reconcile listing failed', error)
    result.listingFailed = true
    return result
  }
  if (isAborted(signal)) {
    result.aborted = true
    result.ok = false
    return result
  }

  const items = isPlainObject(listed) && Array.isArray(listed.items) ? listed.items : []
  const candidates = []
  for (const row of items) {
    if (!isPlainObject(row) || row.blank === true) continue
    if (typeof row.sessionId !== 'string' || row.sessionId === '') continue
    const updatedAt = timestampOf(row.updatedAt)
    const day = localDayOfTimestamp(updatedAt)
    if (day === null || day < fromKey || day > toKey) continue
    candidates.push({ row, sessionId: row.sessionId, updatedAt })
  }

  const existingSessions = isPlainObject(state) && isPlainObject(state.sessions) ? state.sessions : {}
  const fullRebuild = mode !== 'incremental'

  const readSnapshot = async (candidate) => {
    const { row, sessionId, updatedAt } = candidate
    if (isAborted(signal)) return
    let snapshot
    try {
      snapshot = await query.readSession(sessionId)
    } catch (error) {
      if (!isAborted(signal)) {
        log('session read failed', sessionId, error)
        result.failures.push({ sessionId, updatedAt, error })
      }
      return
    }
    if (isAborted(signal)) return
    if (!isPlainObject(snapshot) || !Array.isArray(snapshot.events)) {
      log('invalid session snapshot', sessionId)
      result.failures.push({ sessionId, updatedAt, error: new Error('invalid session snapshot') })
      return
    }
    const fold = foldSessionEventsByDay(snapshot.events, snapshot.inheritedEventCount, fromKey, toKey)
    result.sessions[sessionId] = {
      updatedAt: updatedAt === null ? null : updatedAt,
      maxSeq: fold.maxSeq,
      days: fold.days,
    }
    if (!fullRebuild && typeof onSession === 'function') {
      try {
        onSession(sessionId, result.sessions[sessionId])
      } catch (error) {
        log('incremental session callback failed', sessionId, error)
      }
    }
  }

  const processIncremental = async (candidate) => {
    const { sessionId, updatedAt } = candidate
    if (isAborted(signal)) return
    const entry = Object.prototype.hasOwnProperty.call(existingSessions, sessionId)
      ? existingSessions[sessionId]
      : null
    const trusted = isPlainObject(entry)
      && typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
    const trustedMaxSeq = trusted
      && typeof entry.maxSeq === 'number' && Number.isFinite(entry.maxSeq)
    if (trusted && updatedAt !== null && entry.updatedAt === updatedAt) {
      result.skipped.push(sessionId)
      return
    }
    if (trustedMaxSeq && typeof query.listEvents === 'function') {
      let records
      let listEventsFailed = false
      try {
        records = await query.listEvents(sessionId)
      } catch (error) {
        listEventsFailed = true
        log('listEvents failed', sessionId, error)
      }
      if (isAborted(signal)) return
      if (!listEventsFailed && Array.isArray(records)) {
        const meta = inspectEventMetadata(records, entry.maxSeq)
        if (meta.ok && !looksTruncated(entry, meta.maxSeq) && !meta.hasNewCountingEvent) {
          result.metadata[sessionId] = {
            updatedAt: updatedAt === null ? entry.updatedAt : updatedAt,
            maxSeq: meta.maxSeq === null ? entry.maxSeq : meta.maxSeq,
          }
          if (typeof onMetadata === 'function') {
            try {
              onMetadata(sessionId, result.metadata[sessionId])
            } catch (error) {
              log('incremental metadata callback failed', sessionId, error)
            }
          }
          return
        }
      }
    }
    await readSnapshot(candidate)
  }

  const worker = fullRebuild ? readSnapshot : processIncremental
  await runPool(candidates, concurrency, async (candidate) => {
    if (isAborted(signal)) return
    await worker(candidate)
  })

  result.aborted = isAborted(signal)
  result.ok = !result.aborted && !result.listingFailed && !result.unavailable
  return result
}
