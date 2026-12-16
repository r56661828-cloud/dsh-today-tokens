/**
 * Backfill for the today-tokens bundle: fold a full day's assistant usage out
 * of the session logs the host already keeps.
 *
 * Two layers live here. `foldSessionEvents` is a pure function over one
 * session's event log; `backfillToday` walks the session tree through the
 * optional `sessionController` / `sessionQuery` services and folds every
 * session touched today. Both are dependency-injected and cancellable, so the
 * host module and the tests drive them directly.
 * @module dsh-today-tokens/host/backfill
 */

import { eventTotals, emptyDay, isDayKey, localDateKey } from './ledger.js'

/** Default concurrent `readSession` calls during a backfill. */
export const DEFAULT_BACKFILL_CONCURRENCY = 3

/**
 * An empty backfill result.
 * @returns `{ ok, tokens, success, failure, maxSeqBySession }`.
 */
function emptyResult() {
  return { ok: false, tokens: 0, success: 0, failure: 0, maxSeqBySession: {} }
}

/**
 * The local calendar day of a session timestamp, as `YYYY-MM-DD`.
 *
 * `updatedAt` is a millisecond timestamp here, but the shape is not trusted:
 * anything that cannot be parsed has no day and matches nothing.
 * @param value - timestamp or date-like value.
 * @returns the day key, or `null`.
 */
function localDayOf(value) {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : localDateKey(date)
}

/**
 * Run `worker` over `items` with at most `limit` in flight.
 *
 * Small enough to stay local: the backfill is the only user, and pulling in a
 * concurrency helper would break the bundle's zero-dependency rule.
 * @param items - work items.
 * @param limit - maximum concurrent workers.
 * @param worker - async per-item function.
 */
async function runPool(items, limit, worker) {
  let index = 0
  const width = Math.min(Math.max(1, limit), items.length)
  const workers = Array.from({ length: width }, async () => {
    while (index < items.length) {
      const item = items[index]
      index += 1
      await worker(item)
    }
  })
  await Promise.all(workers)
}

/**
 * Fold one session's event log into today's token and call totals.
 *
 * The first `inheritedEventCount` events are copies the fork made of its
 * parent's log: they are excluded, or every forked session would count its
 * ancestors twice. Of the remaining events, every event type the day's
 * usage counts (see `eventTotals`) contributes — but only when its local
 * calendar day matches `todayKey`. `maxSeq` is the highest sequence number
 * of any non-inherited event, the cut live events are deduped against.
 * @param events - `SessionEvent[]` from `query.readSession`, or anything.
 * @param inheritedEventCount - events at the head of the log to skip.
 * @param todayKey - `YYYY-MM-DD` bucket to fold into.
 * @returns `{ tokens, success, failure, maxSeq }`; `maxSeq` is `null` without usable events.
 */
export function foldSessionEvents(events, inheritedEventCount, todayKey) {
  if (!Array.isArray(events)) return { tokens: 0, success: 0, failure: 0, maxSeq: null }
  const skip = typeof inheritedEventCount === 'number' && Number.isInteger(inheritedEventCount)
    && inheritedEventCount > 0
    ? inheritedEventCount
    : 0
  let tokens = 0
  let success = 0
  let failure = 0
  let maxSeq = null
  for (let index = skip; index < events.length; index += 1) {
    const event = events[index]
    if (event === null || typeof event !== 'object') continue
    if (typeof event.seq === 'number' && Number.isFinite(event.seq)) {
      maxSeq = maxSeq === null ? event.seq : Math.max(maxSeq, event.seq)
    }
    const data = event.data
    const totals = eventTotals(event.type, data)
    if (totals === null) continue
    const time = new Date(event.time)
    if (Number.isNaN(time.getTime()) || localDateKey(time) !== todayKey) continue
    tokens += totals.tokens
    success += totals.success
    failure += totals.failure
  }
  return { tokens, success, failure, maxSeq }
}

/**
 * Fold one session's event log into per-day buckets across a window.
 *
 * Same exclusions as `foldSessionEvents` — the first `inheritedEventCount`
 * fork-inherited events are skipped, only event types the day's usage counts
 * contribute — but each event lands in the bucket of its own local calendar
 * day, and only days inside `[fromKey, toKey]` (both inclusive) are kept.
 * `maxSeq` still spans every non-inherited event regardless of its day: it is
 * the cut live events are deduped against.
 * @param events - `SessionEvent[]` from `query.readSession`, or anything.
 * @param inheritedEventCount - events at the head of the log to skip.
 * @param fromKey - `YYYY-MM-DD` window start (inclusive).
 * @param toKey - `YYYY-MM-DD` window end (inclusive).
 * @returns `{ days, maxSeq }`; `days` maps kept day keys to
 *   `{ tokens, success, failure }`, `maxSeq` is `null` without usable events.
 */
export function foldSessionEventsByDay(events, inheritedEventCount, fromKey, toKey) {
  if (!Array.isArray(events)) return { days: {}, maxSeq: null }
  const skip = typeof inheritedEventCount === 'number' && Number.isInteger(inheritedEventCount)
    && inheritedEventCount > 0
    ? inheritedEventCount
    : 0
  const from = isDayKey(fromKey) ? fromKey : null
  const to = isDayKey(toKey) ? toKey : null
  const days = {}
  let maxSeq = null
  for (let index = skip; index < events.length; index += 1) {
    const event = events[index]
    if (event === null || typeof event !== 'object') continue
    if (typeof event.seq === 'number' && Number.isFinite(event.seq)) {
      maxSeq = maxSeq === null ? event.seq : Math.max(maxSeq, event.seq)
    }
    const data = event.data
    const totals = eventTotals(event.type, data)
    if (totals === null) continue
    const time = new Date(event.time)
    if (Number.isNaN(time.getTime())) continue
    const day = localDateKey(time)
    if (from !== null && day < from) continue
    if (to !== null && day > to) continue
    const bucket = days[day] || emptyDay()
    days[day] = {
      tokens: bucket.tokens + totals.tokens,
      success: bucket.success + totals.success,
      failure: bucket.failure + totals.failure,
    }
  }
  return { days, maxSeq }
}

/**
 * Fold assistant usage of a multi-day window out of the host's session logs.
 *
 * Candidates are the non-blank sessions whose `updatedAt` falls inside
 * `[fromKey, toKey]` — subagents included; sessions touched on any other day
 * cannot have contributed to the window. One unreadable session only warns;
 * the rest continue. The signal ends the walk between reads. A missing or
 * unusable service pair, a failed listing or an abort all soft-fail with
 * `ok: false` so the caller can keep its live events instead of trusting an
 * incomplete snapshot.
 * @param options - `controller` (optional `sessionController`),
 *   `query` (optional `sessionQuery`), `fromKey` / `toKey` (`YYYY-MM-DD`),
 *   `signal` (optional `AbortSignal`), `log` (warn sink),
 *   `concurrency` (max parallel reads).
 * @returns `{ ok, fromKey, toKey, days, maxSeqBySession }`; `days` holds only
 *   days with events — callers zero-fill the empty ones.
 */
export async function backfillRange({
  controller,
  query,
  fromKey,
  toKey,
  signal,
  log = () => {},
  concurrency = DEFAULT_BACKFILL_CONCURRENCY,
} = {}) {
  const result = { ok: false, fromKey, toKey, days: {}, maxSeqBySession: {} }
  if (!controller || typeof controller.list !== 'function') return result
  if (!query || typeof query.readSession !== 'function') return result
  const aborted = () => signal !== undefined && signal !== null && typeof signal === 'object' && signal.aborted === true

  let listed
  try {
    listed = await controller.list({}, signal)
  } catch (error) {
    log('backfill listing failed', error)
    return result
  }
  if (aborted()) return result

  const items = listed !== null && typeof listed === 'object' && Array.isArray(listed.items)
    ? listed.items
    : []
  const candidates = items
    .filter((row) => row !== null && typeof row === 'object')
    .filter((row) => row.blank !== true)
    .filter((row) => {
      const day = localDayOf(row.updatedAt)
      return day !== null
        && (fromKey === undefined || day >= fromKey)
        && (toKey === undefined || day <= toKey)
    })

  await runPool(candidates, concurrency, async (row) => {
    if (aborted()) return
    const sessionId = row.sessionId
    try {
      const snapshot = await query.readSession(sessionId)
      if (aborted()) return
      if (snapshot === null || typeof snapshot !== 'object') return
      const fold = foldSessionEventsByDay(
        snapshot.events,
        snapshot.inheritedEventCount,
        fromKey,
        toKey,
      )
      for (const [dayKey, day] of Object.entries(fold.days)) {
        const bucket = result.days[dayKey] || emptyDay()
        result.days[dayKey] = {
          tokens: bucket.tokens + day.tokens,
          success: bucket.success + day.success,
          failure: bucket.failure + day.failure,
        }
      }
      if (fold.maxSeq !== null) result.maxSeqBySession[sessionId] = fold.maxSeq
    } catch (error) {
      log('backfill read failed', sessionId, error)
    }
  })

  result.ok = !aborted()
  return result
}

/**
 * Fold today's assistant usage out of the host's session logs.
 *
 * A one-day convenience wrapper over `backfillRange`: the same candidate and
 * soft-fail semantics, with the day buckets folded back into single totals.
 * @param options - `controller`, `query`, `todayKey` (`YYYY-MM-DD`),
 *   `signal`, `log`, `concurrency` — see `backfillRange`.
 * @returns `{ ok, tokens, success, failure, maxSeqBySession }`.
 */
export async function backfillToday({
  controller,
  query,
  todayKey,
  signal,
  log = () => {},
  concurrency = DEFAULT_BACKFILL_CONCURRENCY,
} = {}) {
  const range = await backfillRange({
    controller,
    query,
    fromKey: todayKey,
    toKey: todayKey,
    signal,
    log,
    concurrency,
  })
  const totals = emptyResult()
  for (const day of Object.values(range.days)) {
    totals.tokens += day.tokens
    totals.success += day.success
    totals.failure += day.failure
  }
  return { ok: range.ok, tokens: totals.tokens, success: totals.success, failure: totals.failure, maxSeqBySession: range.maxSeqBySession }
}
