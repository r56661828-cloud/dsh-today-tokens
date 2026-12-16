/**
 * The durable host-side ledger for today's tokens.
 *
 * One file per profile: `<dshHome>/dsh-today-tokens/ledger.json`. Writes are
 * debounced and atomic (temp file + rename), every IO error is a `warn` —
 * a broken disk must never break a live session. While the boot backfill
 * runs, live events are queued and merged once the backfill settles, so the
 * recomputed day bucket can overwrite the stale persisted one without
 * losing anything.
 * @module dsh-today-tokens/host/store
 */

import { mkdirSync, renameSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import {
  deserializeLedger,
  MAX_LEDGER_DAYS,
  localDateKey,
  pruneLedger,
  recordUsage,
  recentDays,
  replaceUsage,
  serializeLedger,
  todayTokens,
  todayTotals,
  shiftDateKey,
} from './ledger.js'

const TAG = '[dsh-today-tokens]'

/** Default debounce before a flush lands on disk. */
const DEFAULT_FLUSH_DEBOUNCE_MS = 2000

/** Safety valve: `whenReady` resolves on its own after this long. */
const DEFAULT_READY_TIMEOUT_MS = 30000

export class TodayTokensLedger {
  /**
   * @param filePath - absolute path of `ledger.json`.
   * @param options - `debounceMs` (flush debounce) and `readyTimeoutMs`
   *   (safety valve for the backfill readiness promise) for tests.
   */
  constructor(filePath, { debounceMs = DEFAULT_FLUSH_DEBOUNCE_MS, readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS } = {}) {
    this.filePath = filePath
    this.debounceMs = debounceMs
    this.readyTimeoutMs = readyTimeoutMs
    this.ledger = { version: 1, days: {} }
    this.timer = null
    this.disposed = false
    this.backfilling = false
    this.backfillSettled = false
    this.pending = []
    this.readyPromise = new Promise((resolve) => {
      this.resolveReady = resolve
    })
    this.readySettled = false
    this.readyTimer = null
  }

  /**
   * Enter backfill mode: every live event is queued instead of recorded, so
   * the completed backfill can overwrite the day bucket once and merge the
   * queue afterwards. Idempotent; a no-op once the backfill has settled.
   */
  beginBackfill() {
    if (this.backfillSettled) return this
    this.backfilling = true
    return this
  }

  /**
   * Settle the backfill and merge the live events it captured.
   *
   * On success every bucket of the recomputed window `[fromKey, toKey]` is
   * overwritten — a day with no events in the snapshot is written as zeros,
   * clearing whatever biased partial value earlier host runs had left there;
   * the old value was a partial accumulation, never a different truth. On
   * failure the old buckets stand. Then every queued
   * live event is recorded unless the log snapshot already contains it
   * (same session, `seq <=` the snapshot's max seq) — tokens, success and
   * failure ride together. Ends with an immediate flush and resolves
   * `whenReady`. Idempotent; always safe.
   * @param result - `{ ok, fromKey, toKey, days, maxSeqBySession }`
   *   from the backfill; `days` maps day keys to `{ tokens, success, failure }`.
   */
  completeBackfill(result = {}) {
    if (this.backfillSettled) return
    this.backfillSettled = true
    this.backfilling = false
    const ok = result !== null && typeof result === 'object' && result.ok === true
    if (ok) {
      const days = result.days !== null && typeof result.days === 'object' && !Array.isArray(result.days)
        ? result.days
        : {}
      const toKey = isDayKeyText(result.toKey) ? result.toKey : localDateKey()
      const fromKey = isDayKeyText(result.fromKey) ? result.fromKey : shiftDateKey(toKey, -(MAX_WINDOW_DAYS - 1))
      let ledger = this.ledger
      // Overwrite the whole window (bounded, oldest first walk is avoided:
      // walk from `toKey` backwards while the key stays in the window). The
      // bound also protects against a nonsense window that never terminates.
      for (let key = toKey, steps = 0; key !== null && key >= fromKey && steps < MAX_LEDGER_DAYS; steps += 1) {
        const day = days[key]
        const valid = day !== null && typeof day === 'object' && !Array.isArray(day)
        ledger = replaceUsage(
          ledger,
          key,
          valid ? day.tokens : 0,
          valid ? day.success : 0,
          valid ? day.failure : 0,
        )
        key = shiftDateKey(key, -1)
      }
      this.ledger = ledger
    }
    const maxSeqBySession = result !== null && typeof result === 'object'
      && result.maxSeqBySession !== null && typeof result.maxSeqBySession === 'object'
      ? result.maxSeqBySession
      : {}
    for (const item of this.pending.splice(0)) {
      const snapshotSeq = item.sessionId === null ? undefined : maxSeqBySession[item.sessionId]
      if (item.seq !== null && typeof snapshotSeq === 'number' && Number.isFinite(snapshotSeq)
        && item.seq <= snapshotSeq) continue
      this.record(item.tokens, item.success, item.failure, item.at)
    }
    void this.flush()
    this.markReady()
  }

  /**
   * A promise that resolves once the backfill has settled (or was skipped,
   * or failed). Never rejects; a safety timeout keeps a wedged backfill from
   * stalling readers forever.
   */
  whenReady() {
    if (!this.backfilling) {
      // No backfill in flight — never begun or already settled: readers are
      // ready right now and no safety timer is needed.
      this.markReady()
      return this.readyPromise
    }
    if (!this.readySettled && this.readyTimer === null) {
      this.readyTimer = setTimeout(() => {
        this.readyTimer = null
        this.markReady()
      }, this.readyTimeoutMs)
      if (typeof this.readyTimer.unref === 'function') this.readyTimer.unref()
    }
    return this.readyPromise
  }

  /** Resolve the readiness promise; the safety timer, if any, is cleared. */
  markReady() {
    if (this.readySettled) return
    this.readySettled = true
    if (this.readyTimer !== null) {
      clearTimeout(this.readyTimer)
      this.readyTimer = null
    }
    this.resolveReady()
  }

  /**
   * Load the file from disk. A missing or corrupted file starts an empty
   * ledger; a read error is warned and swallowed.
   */
  load() {
    let text
    try {
      text = readFileSync(this.filePath, 'utf8')
    } catch (error) {
      if (error && error.code !== 'ENOENT') console.warn(TAG, 'failed to read the ledger', error)
      this.ledger = { version: 1, days: {} }
      return
    }
    this.ledger = deserializeLedger(text)
  }

  /**
   * Record one usage event's totals into the local calendar day of `now`.
   * While a backfill is running the values are queued and merged when the
   * backfill settles, so the recomputed bucket overwrite cannot lose them.
   * @param tokens - the event's token count.
   * @param success - how many successful calls this record stands for (default 0).
   * @param failure - how many failed calls this record stands for (default 0).
   * @param now - date owning the record; defaults to now.
   */
  record(tokens, success = 0, failure = 0, now = new Date()) {
    if (!isPositive(tokens) && !isPositive(success) && !isPositive(failure)) return
    if (this.backfilling) {
      this.pending.push({ sessionId: null, seq: null, tokens, success, failure, at: validDate(now) })
      return
    }
    const before = this.ledger
    this.ledger = recordUsage(this.ledger, localDateKey(now), tokens, success, failure)
    if (this.ledger !== before) this.scheduleFlush()
  }

  /**
   * Record one live `session/event` event. Same as `record`, but during a
   * backfill the event keeps its session id and sequence number so the
   * settled snapshot can dedupe it.
   * @param sessionId - the session the event belongs to, if known.
   * @param seq - the event's sequence number, if known.
   * @param tokens - the event's token count.
   * @param success - how many successful calls this record stands for (default 0).
   * @param failure - how many failed calls this record stands for (default 0).
   * @param now - date owning the record; defaults to now.
   */
  recordLive(sessionId, seq, tokens, success = 0, failure = 0, now = new Date()) {
    if (!isPositive(tokens) && !isPositive(success) && !isPositive(failure)) return
    if (!this.backfilling) {
      this.record(tokens, success, failure, now)
      return
    }
    this.pending.push({
      sessionId: typeof sessionId === 'string' && sessionId !== '' ? sessionId : null,
      seq: typeof seq === 'number' && Number.isFinite(seq) ? seq : null,
      tokens,
      success,
      failure,
      at: validDate(now),
    })
  }

  /**
   * The accumulated token count of one calendar day.
   * @param dateKey - `YYYY-MM-DD`; defaults to the local today.
   */
  today(dateKey = localDateKey()) {
    return todayTokens(this.ledger, dateKey)
  }

  /**
   * The accumulated totals of one calendar day.
   * @param dateKey - `YYYY-MM-DD`; defaults to the local today.
   * @returns `{ tokens, success, failure }`.
   */
  todayTotals(dateKey = localDateKey()) {
    return todayTotals(this.ledger, dateKey)
  }

  /**
   * The most recent `count` calendar days ending today, oldest first, missing
   * days zero-filled — the chart's data, straight from the ledger.
   * @param count - window size (default 7).
   * @returns `[{ date, tokens, calls, success, failure }, ...]`.
   */
  recent(count = 7) {
    return recentDays(this.ledger, localDateKey(), count)
  }

  /** The in-memory ledger document (a defensive copy). */
  snapshot() {
    return pruneLedger(this.ledger)
  }

  /** Schedule a debounced flush; errors stay inside the timer callback. */
  scheduleFlush() {
    if (this.disposed || this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.flush()
    }, this.debounceMs)
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  /**
   * Write the ledger atomically: temp file first, then rename over the
   * target. Every failure is warned, never thrown.
   */
  async flush() {
    const temp = join(dirname(this.filePath), `.ledger-${process.pid}-${Math.random().toString(36).slice(2)}.tmp`)
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      writeFileSync(temp, serializeLedger(this.ledger), 'utf8')
      renameSync(temp, this.filePath)
    } catch (error) {
      console.warn(TAG, 'failed to write the ledger', error)
      try {
        unlinkSync(temp)
      } catch {
        /* the temp cleanup failed too; the warn above stands */
      }
    }
  }

  /**
   * Flush pending writes, settle a backfill that was still running (its
   * queued live events are recorded), and stop every timer. After this no
   * further write is scheduled.
   */
  dispose() {
    this.disposed = true
    this.completeBackfill({ ok: false })
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.readyTimer !== null) {
      clearTimeout(this.readyTimer)
      this.readyTimer = null
    }
    this.markReady()
    void this.flush()
  }
}

/**
 * Whether a value is an acceptable positive amount: a usage record needs at
 * least one finite, positive token or call count to matter at all.
 * @param value - token or call amount.
 */
function isPositive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** Whether a value is a `YYYY-MM-DD` calendar key string. */
function isDayKeyText(key) {
  return typeof key === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(key)
}

/** How many buckets one settled backfill may overwrite. */
const MAX_WINDOW_DAYS = 7

/**
 * Clamp a date to a real `Date`; anything unusable becomes now, so a queued
 * live event without a parseable time still lands in a sensible bucket.
 * @param value - date or date-like value.
 * @returns a valid `Date`.
 */
function validDate(value) {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : new Date()
}
