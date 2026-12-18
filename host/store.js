/**
 * The durable host-side ledger for today's tokens.
 *
 * One file per profile: `<dshHome>/dsh-today-tokens/ledger.json`. The ledger
 * is a rebuildable projection of the host's session logs: per-session
 * partitions in memory and on disk (v5), with `days` derived as their sum.
 * Boot reconcile is incremental except for a fresh/corrupt install or a
 * pre-v5 migration (v1-v4), which rebuild in full. Live events are queued while a
 * pass runs and merged afterwards with per-snapshot sequence dedupe. Writes
 * are debounced and atomic (temp file + rename), and every IO error is a
 * `warn` — a broken disk must never break a live session.
 * @module dsh-today-tokens/host/store
 */

import { mkdirSync, renameSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import {
  adoptSessionMap,
  applyLiveUsage,
  applyPendingEvents,
  emptyLedger,
  localDateKey,
  parseLedgerDocument,
  pruneLedger,
  recentDays,
  RECENT_DAYS,
  replaceSessionPartition,
  serializeLedger,
  todayTotals,
  todayTokens,
  updateSessionMeta,
  windowBounds,
} from './ledger.js'
import { reconcilePass } from './reconcile.js'

const TAG = '[dsh-today-tokens]'

/** Default debounce before a flush lands on disk. */
const DEFAULT_FLUSH_DEBOUNCE_MS = 2000

/** Safety valve: `whenReady` resolves on its own after this long. */
const DEFAULT_READY_TIMEOUT_MS = 30000

/** Default first delay before retrying failed reconcile sessions. */
const DEFAULT_RETRY_DELAY_MS = 1000

/** Default finite number of background retries. */
const DEFAULT_MAX_RETRIES = 3

/** Default exponential backoff factor. */
const DEFAULT_RETRY_BACKOFF = 2

/** Default concurrent session reads per pass. */
const DEFAULT_CONCURRENCY = 3

/** A soft-empty pass result (also used after local failures). */
function emptyPassResult(extra = {}) {
  return {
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
    ...extra,
  }
}

/** Map successful snapshots to their adopted maxSeq for pending dedupe. */
function adoptedMapOf(sessions) {
  const adopted = {}
  if (sessions !== null && typeof sessions === 'object') {
    for (const id of Object.keys(sessions)) {
      const entry = sessions[id]
      adopted[id] = entry !== null && typeof entry === 'object'
        && typeof entry.maxSeq === 'number' && Number.isFinite(entry.maxSeq)
        ? entry.maxSeq
        : null
    }
  }
  return adopted
}

/** Whether a value is an acceptable positive amount. */
function isPositive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** Sanitize the four mutually exclusive token breakdown fields. */
function breakdownOf(source) {
  const amount = (field) => {
    const value = source !== null && typeof source === 'object' ? source[field] : undefined
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
  }
  return {
    inputTokens: amount('inputTokens'),
    cacheReadTokens: amount('cacheReadTokens'),
    cacheWriteTokens: amount('cacheWriteTokens'),
    outputTokens: amount('outputTokens'),
  }
}

/** Clamp a date to a real `Date`; anything unusable becomes now. */
function validDate(value) {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : new Date()
}

/** Call `unref` when the timer object supports it. */
function unrefTimer(timer) {
  if (timer !== null && timer !== undefined && typeof timer.unref === 'function') timer.unref()
}

export class TodayTokensLedger {
  /**
   * @param filePath - absolute path of `ledger.json`.
   * @param options - `debounceMs`, `readyTimeoutMs`, `retryDelayMs`,
   *   `maxRetries`, `retryBackoff`, `concurrency` and `clock` for tests.
   */
  constructor(filePath, {
    debounceMs = DEFAULT_FLUSH_DEBOUNCE_MS,
    readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryBackoff = DEFAULT_RETRY_BACKOFF,
    concurrency = DEFAULT_CONCURRENCY,
    clock = () => new Date(),
  } = {}) {
    this.filePath = filePath
    this.debounceMs = debounceMs
    this.readyTimeoutMs = readyTimeoutMs
    this.retryDelayMs = typeof retryDelayMs === 'number' && Number.isFinite(retryDelayMs) && retryDelayMs >= 0
      ? retryDelayMs
      : DEFAULT_RETRY_DELAY_MS
    this.maxRetries = Number.isInteger(maxRetries) && maxRetries >= 0 ? maxRetries : DEFAULT_MAX_RETRIES
    this.retryBackoff = typeof retryBackoff === 'number' && Number.isFinite(retryBackoff) && retryBackoff > 0
      ? retryBackoff
      : DEFAULT_RETRY_BACKOFF
    this.concurrency = Number.isInteger(concurrency) && concurrency > 0 ? concurrency : DEFAULT_CONCURRENCY
    this.clock = typeof clock === 'function' ? clock : () => new Date()
    this.ledger = emptyLedger()
    this.dayKey = null
    /** Current reconcile mode: `incremental`, `legacy` or `fresh`. */
    this.mode = 'fresh'
    /** Whether routes may serve the ledger without waiting for initial rebuild. */
    this.initialized = false
    this.disposed = false
    this.timer = null
    this.reconciling = false
    this.pending = []
    this.passAdopted = {}
    this.passWindow = null
    this.readyPromise = new Promise((resolve) => {
      this.resolveReady = resolve
    })
    this.readySettled = false
    this.readyTimer = null
    this.lifecycleAbort = new AbortController()
    this.chain = Promise.resolve()
    this.retryTimer = null
    this.retryAttempt = 0
    this.retryExhaustedWarned = false
    this.servicesProvider = null
    this.lastServices = null
    this.serviceWaitTimer = null
    this.serviceWaitAttempts = 0
    this.serviceRetryLimit = 10
    this.serviceRetryDelayMs = 500
  }

  /**
   * Load the file from disk. Missing files and corrupt documents start an
   * uninitialized fresh ledger; v1-v4 documents migrate to `legacyDays` and
   * are immediately servable while a full rebuild recovers the breakdown;
   * v5 is served immediately. Read/parse failures are warned and swallowed.
   * @param todayKey - local today, injectable for tests.
   * @returns this ledger.
   */
  load(todayKey = localDateKey(this.clock())) {
    let text
    try {
      text = readFileSync(this.filePath, 'utf8')
    } catch (error) {
      if (error && error.code !== 'ENOENT') console.warn(TAG, 'failed to read the ledger', error)
      this.applyLoadedState('fresh', emptyLedger(), todayKey)
      return this
    }
    const parsed = parseLedgerDocument(text, todayKey)
    if (parsed.mode === 'corrupt') console.warn(TAG, 'corrupt ledger file; rebuilding from session logs')
    this.applyLoadedState(parsed.mode, parsed.ledger, todayKey)
    return this
  }

  /**
   * Install a parsed state and derive its startup mode.
   * @param mode - `v5`, `v4`, `legacy` or `corrupt`.
   * @param ledger - sanitized v5 ledger.
   */
  applyLoadedState(mode, ledger, todayKey = localDateKey(this.clock())) {
    this.ledger = ledger
    this.dayKey = todayKey
    this.pending = []
    this.passAdopted = {}
    this.passWindow = null
    if (mode === 'v5') {
      this.mode = 'incremental'
      this.initialized = true
    } else if (mode === 'legacy' || mode === 'v4') {
      this.mode = 'legacy'
      this.initialized = true
    } else {
      this.mode = 'fresh'
      this.initialized = false
    }
    return this
  }

  /**
   * Prune the in-memory ledger when the local calendar day has rolled over.
   * @param todayKey - current local today.
   * @returns whether the ledger was re-pruned.
   */
  pruneForToday(todayKey) {
    if (this.dayKey === todayKey) return false
    this.ledger = pruneLedger(this.ledger, todayKey)
    this.dayKey = todayKey
    return true
  }

  /**
   * Start the background single-flight reconcile loop. Optional services are
   * polled with the existing bounded 10 × 500 ms window so a host that starts
   * its session tree after this plugin still gets reconciled; fresh installs
   * finalize initialization even when those services never appear.
   * @param getServices - returns `{ controller, query }` at call time.
   * @param options - bounded service retry window for tests.
   */
  start(getServices, { serviceRetryLimit = 10, serviceRetryDelayMs = 500 } = {}) {
    if (this.disposed) return this
    this.servicesProvider = typeof getServices === 'function' ? getServices : () => null
    this.serviceRetryLimit = Number.isInteger(serviceRetryLimit) && serviceRetryLimit >= 0 ? serviceRetryLimit : 10
    this.serviceRetryDelayMs = typeof serviceRetryDelayMs === 'number' && Number.isFinite(serviceRetryDelayMs) && serviceRetryDelayMs >= 0
      ? serviceRetryDelayMs
      : 500
    this.serviceWaitAttempts = 0
    this.clearServiceWaitTimer()
    this.pollServices()
    return this
  }

  /** Resolve the optional services, guarding against a provider that throws. */
  resolveServices() {
    let value
    try {
      value = typeof this.servicesProvider === 'function' ? this.servicesProvider() : null
    } catch (error) {
      console.warn(TAG, 'failed to read session services', error)
      value = null
    }
    if (value === null || typeof value !== 'object') return null
    const controller = value.controller
    const query = value.query
    if (!controller || typeof controller.list !== 'function') return null
    if (!query || typeof query.readSession !== 'function') return null
    return { controller, query }
  }

  /** Poll for the optional services and launch the startup pass once available. */
  pollServices() {
    if (this.disposed) return
    const services = this.resolveServices()
    if (services !== null) {
      void this.requestReconcile({ services, reason: 'startup' })
      return
    }
    if (this.serviceWaitAttempts < this.serviceRetryLimit) {
      this.serviceWaitAttempts += 1
      this.serviceWaitTimer = setTimeout(() => {
        this.serviceWaitTimer = null
        this.pollServices()
      }, this.serviceRetryDelayMs)
      unrefTimer(this.serviceWaitTimer)
      return
    }
    void this.requestReconcile({
      services: { controller: undefined, query: undefined },
      reason: 'startup-unavailable',
    })
  }

  /** Clear the startup service-wait timer. */
  clearServiceWaitTimer() {
    if (this.serviceWaitTimer !== null) {
      clearTimeout(this.serviceWaitTimer)
      this.serviceWaitTimer = null
    }
  }

  /**
   * Queue a reconcile request. Passes never overlap: a request arriving while
   * another pass runs waits behind it in the single-flight chain.
   * @param request - `{ services?, mode?, todayKey?, signal?, log?, concurrency? }`.
   * @returns a promise for that pass's result (never rejects).
   */
  requestReconcile(request = {}) {
    if (this.disposed) return Promise.resolve(emptyPassResult({ aborted: true }))
    const run = this.chain.then(async () => {
      try {
        return await this.runPass(request)
      } catch (error) {
        console.warn(TAG, 'reconcile pass failed', error)
        return emptyPassResult({ listingFailed: true })
      }
    })
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Directly run one reconcile pass with injected services; useful for the
   * host and for tests. Same single-flight queue as the background pass.
   * @param options - `controller`, `query`, `services`, `mode`, `todayKey`,
   *   `signal`, `log`, `concurrency`.
   * @returns the pass result.
   */
  reconcileNow({
    controller,
    query,
    services,
    mode,
    todayKey,
    signal,
    log,
    concurrency,
  } = {}) {
    const resolvedServices = services !== undefined ? services : { controller, query }
    if (resolvedServices !== null && typeof resolvedServices === 'object'
      && resolvedServices.controller !== null && typeof resolvedServices.controller === 'object'
      && typeof resolvedServices.controller.list === 'function'
      && resolvedServices.query !== null && typeof resolvedServices.query === 'object'
      && typeof resolvedServices.query.readSession === 'function') {
      this.lastServices = { controller: resolvedServices.controller, query: resolvedServices.query }
    }
    return this.requestReconcile({
      services: resolvedServices,
      mode,
      todayKey,
      signal,
      log,
      concurrency,
      reason: 'manual',
    })
  }

  /**
   * Execute one reconcile pass and adopt its result according to the mode.
   * @param request - queued pass request.
   * @returns the pass result.
   */
  async runPass(request = {}) {
    if (this.disposed) return emptyPassResult({ aborted: true })
    const services = request.services !== undefined ? request.services : this.resolveServices()
    const controller = services !== null && typeof services === 'object' ? services.controller : undefined
    const query = services !== null && typeof services === 'object' ? services.query : undefined
    const mode = request.mode !== undefined ? request.mode : this.mode
    const todayKey = request.todayKey !== undefined
      ? request.todayKey
      : localDateKey(this.clock())
    const log = typeof request.log === 'function'
      ? request.log
      : (...parts) => console.warn(TAG, ...parts)
    const concurrency = request.concurrency !== undefined ? request.concurrency : this.concurrency
    this.passWindow = windowBounds(todayKey)

    let signal = this.lifecycleAbort.signal
    if (request.signal !== undefined && request.signal !== null && typeof request.signal === 'object') {
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
        signal = AbortSignal.any([signal, request.signal])
      } else if (request.signal.aborted === true) {
        signal = request.signal
      }
    }

    const applied = { changed: false }
    const initialTodayKey = localDateKey(this.clock())
    if (this.pruneForToday(initialTodayKey)) applied.changed = true
    this.reconciling = true
    this.passAdopted = {}
    let result
    try {
      result = await reconcilePass({
        state: this.ledger,
        mode,
        controller,
        query,
        todayKey,
        signal,
        log,
        concurrency,
        onSession: mode === 'incremental'
          ? (sessionId, entry) => {
            if (this.disposed) return
            const writeToday = localDateKey(this.clock())
            if (this.pruneForToday(writeToday)) applied.changed = true
            const before = this.ledger
            this.ledger = replaceSessionPartition(this.ledger, sessionId, entry, writeToday)
            this.passAdopted[sessionId] = entry !== null && typeof entry === 'object'
              && typeof entry.maxSeq === 'number' && Number.isFinite(entry.maxSeq)
              ? entry.maxSeq
              : null
            if (this.ledger !== before) applied.changed = true
          }
          : undefined,
        onMetadata: mode === 'incremental'
          ? (sessionId, meta) => {
            if (this.disposed) return
            const writeToday = localDateKey(this.clock())
            if (this.pruneForToday(writeToday)) applied.changed = true
            const before = this.ledger
            this.ledger = updateSessionMeta(this.ledger, sessionId, meta)
            if (this.ledger !== before) applied.changed = true
          }
          : undefined,
      })
    } catch (error) {
      log('reconcile pass failed', error)
      result = emptyPassResult({ listingFailed: true })
    } finally {
      this.reconciling = false
    }
    if (this.disposed) return result
    if (result.aborted) return result

    // A pass may have started before local midnight and finished after it.
    // Every post-await write (adoption, pending merge, pruning, flush) uses
    // the clock's day at write time; the snapshot fold window stays the one
    // the pass actually read with.
    const writeToday = localDateKey(this.clock())
    if (this.pruneForToday(writeToday)) applied.changed = true
    const snapshotWindow = result !== null && typeof result === 'object'
      && typeof result.fromKey === 'string' && typeof result.toKey === 'string'
      ? { fromKey: result.fromKey, toKey: result.toKey }
      : this.passWindow

    if (mode === 'incremental') {
      const merged = this.mergePending(this.passAdopted, writeToday, snapshotWindow)
      if (applied.changed || merged) void this.flush()
      this.handlePassOutcome(result)
      return result
    }

    if (mode === 'fresh') {
      const before = this.ledger
      if (result.unavailable || result.listingFailed) {
        this.ledger = adoptSessionMap(this.ledger, {}, undefined, writeToday)
        this.passAdopted = {}
        this.mergePending({}, writeToday, snapshotWindow)
        this.mode = 'incremental'
        this.markInitialized()
        if (result.unavailable) {
          this.clearRetryTimer()
          this.retryAttempt = 0
        } else {
          this.handlePassOutcome(result)
        }
        if (this.ledger !== before) void this.flush()
        return result
      }
      this.ledger = adoptSessionMap(this.ledger, result.sessions, undefined, writeToday)
      this.passAdopted = adoptedMapOf(result.sessions)
      this.mergePending(this.passAdopted, writeToday, snapshotWindow)
      this.mode = 'incremental'
      this.markInitialized()
      this.handlePassOutcome(result)
      if (this.ledger !== before) void this.flush()
      return result
    }

    if (mode === 'legacy') {
      const failed = result.unavailable || result.listingFailed
        || (Array.isArray(result.failures) && result.failures.length > 0)
      if (failed) {
        const before = this.ledger
        const merged = this.mergePending({}, writeToday, snapshotWindow)
        if (merged || applied.changed || this.ledger !== before) void this.flush()
        if (result.unavailable) {
          this.clearRetryTimer()
          this.retryAttempt = 0
        } else {
          this.handlePassOutcome(result)
        }
        return result
      }
      const before = this.ledger
      this.ledger = adoptSessionMap(this.ledger, result.sessions, undefined, writeToday)
      this.passAdopted = adoptedMapOf(result.sessions)
      this.mergePending(this.passAdopted, writeToday, snapshotWindow)
      this.mode = 'incremental'
      this.clearRetryTimer()
      this.retryAttempt = 0
      this.retryExhaustedWarned = false
      this.markReady()
      if (this.ledger !== before) void this.flush()
      return result
    }

    return result
  }

  /**
   * Merge queued live events using the pass's adopted snapshots.
   * @param adopted - `{ [sessionId]: maxSeq }`.
   * @param todayKey - local today.
   * @param snapshotWindow - fold window of the adopted snapshots.
   * @returns whether the ledger changed.
   */
  mergePending(adopted, todayKey, snapshotWindow = this.passWindow) {
    if (this.pending.length === 0) return false
    const merged = applyPendingEvents(this.ledger, this.pending.splice(0), adopted, todayKey, snapshotWindow)
    if (!merged.changed) return false
    this.ledger = merged.ledger
    return true
  }

  /**
   * Schedule or clear background retries based on a pass outcome.
   * @param result - reconcile pass result.
   */
  handlePassOutcome(result) {
    if (this.disposed) return
    const failed = result.listingFailed === true
      || (Array.isArray(result.failures) && result.failures.length > 0)
    if (!failed) {
      this.clearRetryTimer()
      this.retryAttempt = 0
      this.retryExhaustedWarned = false
      return
    }
    this.scheduleRetry()
  }

  /** Schedule one bounded exponential-backoff retry pass. */
  scheduleRetry() {
    if (this.disposed || this.retryTimer !== null || this.maxRetries <= 0) return
    this.retryAttempt += 1
    if (this.retryAttempt > this.maxRetries) {
      if (!this.retryExhaustedWarned) {
        this.retryExhaustedWarned = true
        console.warn(TAG, 'reconcile retries exhausted')
      }
      return
    }
    const delay = Math.max(0, Math.round(this.retryDelayMs * Math.pow(this.retryBackoff, this.retryAttempt - 1)))
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (this.disposed) return
      const services = this.resolveServices()
        ?? (this.servicesProvider === null ? this.lastServices : null)
      void this.requestReconcile({
        services: services !== null ? services : { controller: undefined, query: undefined },
        reason: 'retry',
      })
    }, delay)
    unrefTimer(this.retryTimer)
  }

  /** Clear a pending retry timer, if any. */
  clearRetryTimer() {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  /** Mark the ledger initialized (fresh rebuild done, whatever its outcome). */
  markInitialized() {
    if (!this.initialized) {
      this.initialized = true
      this.markReady()
    }
  }

  /** Whether initial freshness has been established. */
  isInitialized() {
    return this.initialized === true
  }

  /**
   * A promise that resolves once initialization settles (or the safety
   * timeout fires). Never rejects; already-initialized ledgers resolve
   * immediately without starting a timer.
   */
  whenReady() {
    if (this.initialized) {
      this.markReady()
      return this.readyPromise
    }
    if (!this.readySettled && this.readyTimer === null) {
      this.readyTimer = setTimeout(() => {
        this.readyTimer = null
        this.markReady()
      }, this.readyTimeoutMs)
      unrefTimer(this.readyTimer)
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
   * Record one usage event's totals into the local calendar day of `now`.
   * Without a session it goes to the synthetic partition.
   * @param tokens - the event's token count.
   * @param success - successful calls represented (default 0).
   * @param failure - failed calls represented (default 0).
   * @param now - date owning the record; defaults to now.
   * @param breakdown - optional `{ inputTokens, cacheReadTokens,
   *   cacheWriteTokens, outputTokens }` (or a totals object carrying them).
   */
  record(tokens, success = 0, failure = 0, now = new Date(), breakdown = null) {
    this.recordLive(null, null, tokens, success, failure, now, breakdown)
  }

  /**
   * Record one live `session/event` event. While uninitialized or while a
   * reconcile pass is running the event is queued (keeping its session id and
   * seq for snapshot dedupe); otherwise it updates the session partition and
   * derived day total immediately and schedules a debounced flush.
   * @param sessionId - the session the event belongs to, if known.
   * @param seq - the event's sequence number, if known.
   * @param tokens - the event's token count.
   * @param success - successful calls represented (default 0).
   * @param failure - failed calls represented (default 0).
   * @param now - date owning the record; defaults to now.
   * @param breakdown - optional token breakdown fields (or totals object).
   */
  recordLive(sessionId, seq, tokens, success = 0, failure = 0, now = new Date(), breakdown = null) {
    const parts = breakdownOf(breakdown)
    const detailSum = parts.inputTokens + parts.cacheReadTokens + parts.cacheWriteTokens + parts.outputTokens
    const suppliedTokens = isPositive(tokens) ? tokens : 0
    const tokenAmount = detailSum > 0 ? detailSum : suppliedTokens
    const successAmount = isPositive(success) ? success : 0
    const failureAmount = isPositive(failure) ? failure : 0
    if (tokenAmount === 0 && successAmount === 0 && failureAmount === 0) return
    if (this.disposed) return
    const id = typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
    const seqNumber = typeof seq === 'number' && Number.isFinite(seq) && seq >= 0 ? seq : null
    if (!this.initialized || this.reconciling) {
      this.pending.push({
        sessionId: id,
        seq: seqNumber,
        tokens: tokenAmount,
        ...parts,
        success: successAmount,
        failure: failureAmount,
        at: validDate(now),
      })
      return
    }
    const todayKey = localDateKey(this.clock())
    const before = this.ledger
    this.pruneForToday(todayKey)
    this.ledger = applyLiveUsage(this.ledger, {
      sessionId: id,
      seq: seqNumber,
      tokens: tokenAmount,
      ...parts,
      success: successAmount,
      failure: failureAmount,
      at: validDate(now),
    }, todayKey, { dedupeSeq: true })
    if (this.ledger !== before) this.scheduleFlush()
  }

  /**
   * The accumulated token count of one calendar day.
   * @param dateKey - `YYYY-MM-DD`; defaults to the local today.
   */
  today(dateKey) {
    const todayKey = localDateKey(this.clock())
    this.pruneForToday(todayKey)
    return todayTokens(this.ledger, dateKey === undefined ? todayKey : dateKey)
  }

  /**
   * The accumulated totals of one calendar day.
   * @param dateKey - `YYYY-MM-DD`; defaults to the local today.
   * @returns `{ tokens, inputTokens, cacheReadTokens, cacheWriteTokens,
   *   outputTokens, success, failure }`.
   */
  todayTotals(dateKey) {
    const todayKey = localDateKey(this.clock())
    this.pruneForToday(todayKey)
    return todayTotals(this.ledger, dateKey === undefined ? todayKey : dateKey)
  }

  /**
   * The most recent `count` calendar days ending today, oldest first, missing
   * days zero-filled — the chart's data, straight from the ledger.
   * @param count - window size (default `RECENT_DAYS`).
   * @returns `[{ date, tokens, inputTokens, cacheReadTokens, cacheWriteTokens,
   *   outputTokens, calls, success, failure }, ...]`.
   */
  recent(count = RECENT_DAYS) {
    const todayKey = localDateKey(this.clock())
    this.pruneForToday(todayKey)
    return recentDays(this.ledger, todayKey, count)
  }

  /**
   * The one-date read snapshot used by the HTTP route: reads the local date
   * exactly once, then derives the top-level today totals and the 7-day array
   * from the same in-memory aggregate.
   * @returns `{ date, tokens, inputTokens, cacheReadTokens, cacheWriteTokens,
   *   outputTokens, calls, success, failure, days }`.
   */
  snapshotToday() {
    const date = localDateKey(this.clock())
    this.pruneForToday(date)
    const totals = todayTotals(this.ledger, date)
    return {
      date,
      tokens: totals.tokens,
      inputTokens: totals.inputTokens,
      cacheReadTokens: totals.cacheReadTokens,
      cacheWriteTokens: totals.cacheWriteTokens,
      outputTokens: totals.outputTokens,
      calls: totals.success + totals.failure,
      success: totals.success,
      failure: totals.failure,
      days: recentDays(this.ledger, date, RECENT_DAYS),
    }
  }

  /** The in-memory ledger document (a defensive copy). */
  snapshot() {
    this.pruneForToday(localDateKey(this.clock()))
    if (typeof structuredClone === 'function') return structuredClone(this.ledger)
    return JSON.parse(JSON.stringify(this.ledger))
  }

  /** Schedule a debounced flush; errors stay inside the timer callback. */
  scheduleFlush() {
    if (this.disposed || this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, this.debounceMs)
    unrefTimer(this.timer)
  }

  /**
   * Write the ledger atomically: temp file first, then rename over the
   * target. Every failure is warned, never thrown.
   */
  async flush() {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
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
   * Abort an in-flight pass, clear every timer (debounce, retry, service wait,
   * readiness timeout), apply queued live events against the current pass's
   * adopted snapshots, and flush. Idempotent.
   */
  dispose() {
    if (this.disposed) return
    this.disposed = true
    try {
      this.lifecycleAbort.abort()
    } catch {
      /* abort should not fail; defensively ignore */
    }
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.clearRetryTimer()
    this.clearServiceWaitTimer()
    if (this.readyTimer !== null) {
      clearTimeout(this.readyTimer)
      this.readyTimer = null
    }
    this.reconciling = false
    try {
      const todayKey = localDateKey(this.clock())
      this.pruneForToday(todayKey)
      const merged = applyPendingEvents(
        this.ledger,
        this.pending.splice(0),
        this.passAdopted,
        todayKey,
        this.passWindow,
      )
      if (merged.changed) this.ledger = merged.ledger
    } catch (error) {
      console.warn(TAG, 'failed to merge pending live events on dispose', error)
    }
    this.markReady()
    void this.flush()
  }
}
