/**
 * Pure event folding for the today-tokens bundle: turn one session's raw log
 * into per-day totals across the display window.
 * @module dsh-today-tokens/host/backfill
 */

import { eventTotals, emptyDay, isDayKey, localDateKey } from './ledger.js'

/** Default concurrent session reads during a reconcile pass. */
export const DEFAULT_BACKFILL_CONCURRENCY = 3

/**
 * Run `worker` over `items` with at most `limit` in flight.
 * @param items - work items.
 * @param limit - maximum concurrent workers.
 * @param worker - async per-item function.
 */
export async function runPool(items, limit, worker) {
  const list = Array.isArray(items) ? items : []
  const width = Math.min(
    Math.max(1, typeof limit === 'number' && Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_BACKFILL_CONCURRENCY),
    list.length,
  )
  let index = 0
  const workers = Array.from({ length: width }, async () => {
    while (index < list.length) {
      const item = list[index]
      index += 1
      await worker(item)
    }
  })
  await Promise.all(workers)
}

/**
 * Fold one session's event log into per-day buckets across a window.
 *
 * The first `inheritedEventCount` events are copies the fork made of its
 * parent's log and are skipped, or every forked session would count its
 * ancestors twice. Every event type the day's usage counts (see
 * `eventTotals`) lands in the bucket of its own local calendar day; only days
 * inside `[fromKey, toKey]` (both inclusive) are kept. `maxSeq` spans every
 * non-inherited event regardless of its day: it is the cut live events are
 * deduped against.
 * @param events - `SessionEvent[]` from `query.readSession`, or anything.
 * @param inheritedEventCount - events at the head of the log to skip.
 * @param fromKey - `YYYY-MM-DD` window start (inclusive).
 * @param toKey - `YYYY-MM-DD` window end (inclusive).
 * @returns `{ days, maxSeq }`; `days` maps kept day keys to
 *   `{ tokens, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens,
 *   success, failure }`, `maxSeq` is `null` without usable events.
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
      inputTokens: bucket.inputTokens + totals.inputTokens,
      cacheReadTokens: bucket.cacheReadTokens + totals.cacheReadTokens,
      cacheWriteTokens: bucket.cacheWriteTokens + totals.cacheWriteTokens,
      outputTokens: bucket.outputTokens + totals.outputTokens,
      success: bucket.success + totals.success,
      failure: bucket.failure + totals.failure,
    }
  }
  return { days, maxSeq }
}
