import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TodayTokensLedger } from '../host/store.js'
import {
  aggregateDays,
  eventTotals,
  isInWindow,
  localDateKey,
  recentDays,
  shiftDateKey,
  SYNTHETIC_SESSION_ID,
} from '../host/ledger.js'

const FIXED_NOW = new Date()
const TODAY = localDateKey(FIXED_NOW)
const dayKey = (delta) => shiftDateKey(TODAY, delta)
const atDay = (delta, hour = 12, minute = 0) => {
  const [y, m, d] = dayKey(delta).split('-').map(Number)
  return new Date(y, m - 1, d, hour, minute)
}
const BASE_STAMP = atDay(0, 8).getTime()
const CLOCK = () => FIXED_NOW

/** Deterministic PRNG (mulberry32), no dependencies. */
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)]
}

function randUsage(rng) {
  const usage = {}
  for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']) {
    if (rng() < 0.6) usage[field] = Math.floor(rng() * 100)
  }
  if (rng() < 0.1) usage.reasoningTokens = 999
  return usage
}

function makeEvent(rng, seq, dayOffset) {
  const roll = rng()
  let type
  if (roll < 0.34) type = 'assistant/message'
  else if (roll < 0.48) type = 'assistant/attempt'
  else if (roll < 0.62) type = 'compaction/summary'
  else if (roll < 0.72) type = 'compaction/end'
  else if (roll < 0.8) type = 'session/title-llm-request'
  else if (roll < 0.9) type = 'turn/end'
  else type = 'llm/retry'
  let data
  switch (type) {
    case 'assistant/message':
      data = rng() < 0.7 ? { usage: randUsage(rng) } : {}
      break
    case 'assistant/attempt':
      data = { attempt: 'stream' }
      break
    case 'compaction/summary':
      if (rng() < 0.5) data = { llmStreamCall: true, ...(rng() < 0.5 ? { usage: randUsage(rng) } : {}) }
      else if (rng() < 0.5) data = { usage: randUsage(rng) }
      else data = {}
      break
    case 'compaction/end':
      data = rng() < 0.5 ? { error: 'boom' } : { error: '' }
      break
    case 'session/title-llm-request':
      data = { title: 't' }
      break
    case 'llm/retry':
      data = { usage: randUsage(rng) }
      break
    default:
      data = {}
  }
  const time = atDay(dayOffset, 8 + ((seq * 7) % 14), (seq * 13) % 60)
  return { type, time, seq, data }
}

function maxSeqOf(log) {
  let max = 0
  for (const event of log.events) {
    if (typeof event.seq === 'number' && Number.isFinite(event.seq)) max = Math.max(max, event.seq)
  }
  return max
}

/** Independent reference fold used to compare against the incremental store. */
function foldReference(log) {
  const days = {}
  if (!log || log.blank === true) return { days, maxSeq: null }
  const events = Array.isArray(log.events) ? log.events : []
  const skip = Number.isInteger(log.inheritedEventCount) && log.inheritedEventCount > 0
    ? log.inheritedEventCount
    : 0
  let maxSeq = null
  for (let index = skip; index < events.length; index += 1) {
    const event = events[index]
    if (event === null || typeof event !== 'object') continue
    if (typeof event.seq === 'number' && Number.isFinite(event.seq)) {
      maxSeq = maxSeq === null ? event.seq : Math.max(maxSeq, event.seq)
    }
    const totals = eventTotals(event.type, event.data)
    if (totals === null) continue
    const time = new Date(event.time)
    if (Number.isNaN(time.getTime())) continue
    const key = localDateKey(time)
    if (!isInWindow(key, TODAY)) continue
    const bucket = days[key] || { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 }
    days[key] = {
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

function addDays(target, days) {
  for (const key of Object.keys(days)) {
    const day = days[key]
    const bucket = target[key] || { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 }
    target[key] = {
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

function assertInvariant(store) {
  const state = store.snapshot()
  assert.deepEqual(state.days, aggregateDays(state.sessions, state.legacyDays, TODAY))
}

function deferred() {
  let resolve
  const promise = new Promise((res) => { resolve = res })
  return { promise, resolve }
}

async function waitFor(predicate, timeoutMs = 1000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

function makeController(logs) {
  return {
    list: async () => ({
      items: Object.keys(logs).map((id) => ({
        sessionId: id,
        updatedAt: logs[id].updatedAt,
        blank: logs[id].blank === true,
        origin: 'user',
      })),
    }),
  }
}

function snapshotOf(log) {
  return {
    inheritedEventCount: log.inheritedEventCount,
    events: log.events.map((event) => ({ ...event })),
  }
}

function makeQuery(logs, { failing = new Set(), withListEvents = true } = {}) {
  const query = {
    readSession: async (id) => {
      if (failing.has(id)) throw new Error(`read failed: ${id}`)
      if (!Object.prototype.hasOwnProperty.call(logs, id)) throw new Error(`missing session: ${id}`)
      return snapshotOf(logs[id])
    },
  }
  if (withListEvents) {
    query.listEvents = async (id) => {
      if (failing.has(id)) throw new Error(`listEvents failed: ${id}`)
      if (!Object.prototype.hasOwnProperty.call(logs, id)) throw new Error(`missing session: ${id}`)
      return logs[id].events.map((event) => ({
        sessionId: id,
        seq: event.seq,
        type: event.type,
        time: new Date(event.time).getTime(),
      }))
    }
  }
  return query
}

async function performReconcile(store, logs, { failing = new Set(), withListEvents = true } = {}) {
  return store.reconcileNow({
    controller: makeController(logs),
    query: makeQuery(logs, { failing, withListEvents }),
    todayKey: TODAY,
    log: () => {},
  })
}

async function runScenario(seed) {
  const rng = mulberry32(seed)
  const dir = mkdtempSync(join(tmpdir(), 'dsh-today-tokens-property-'))
  const file = join(dir, 'ledger.json')
  const logs = {}
  const sessionCount = 6
  const blankIds = new Set()
  for (let index = 0; index < sessionCount; index += 1) {
    const id = `s${index}`
    const blank = rng() < 0.12
    if (blank) blankIds.add(id)
    const events = []
    let seq = 0
    if (!blank) {
      const count = Math.floor(rng() * 6)
      for (let j = 0; j < count; j += 1) {
        seq += 1
        events.push(makeEvent(rng, seq, pick(rng, [-8, -7, -6, -3, -1, 0, 0])))
      }
    }
    const inheritedEventCount = events.length === 0 ? 0 : Math.min(events.length, Math.floor(rng() * 3))
    let updatedAt
    if (events.length > 0) {
      updatedAt = Math.max(...events.map((event) => new Date(event.time).getTime()))
    } else {
      updatedAt = atDay(-20, 12).getTime()
    }
    if (events.length === 0 && rng() < 0.35) updatedAt = atDay(0, 12).getTime()
    const maxEventMs = events.length > 0 ? updatedAt : null
    if (maxEventMs !== null && !isInWindow(localDateKey(new Date(maxEventMs)), TODAY) && rng() < 0.2) {
      updatedAt = atDay(0, 12).getTime()
    }
    logs[id] = { blank, inheritedEventCount, events, updatedAt }
  }
  const nonBlankIds = () => Object.keys(logs).filter((id) => logs[id].blank !== true)

  let stampSeq = 0
  const bump = (log) => {
    stampSeq += 1
    log.updatedAt = Math.max((Number.isFinite(log.updatedAt) ? log.updatedAt : 0) + 1, BASE_STAMP + stampSeq * 1000)
    return log.updatedAt
  }

  let store
  try {
    const initialMode = pick(rng, ['fresh', 'legacy', 'v5'])
    if (initialMode === 'legacy') {
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, JSON.stringify({
        version: 3,
        days: {
          [TODAY]: { tokens: 13, success: 2, failure: 1 },
          [dayKey(-1)]: { tokens: 21, success: 1, failure: 0 },
          [dayKey(-20)]: { tokens: 500, success: 5, failure: 5 },
        },
      }))
    } else if (initialMode === 'v5') {
      const sessions = {}
      for (const id of Object.keys(logs)) {
        const log = logs[id]
        if (log.blank === true) continue
        if (!isInWindow(localDateKey(new Date(log.updatedAt)), TODAY)) continue
        const fold = foldReference(log)
        sessions[id] = { updatedAt: log.updatedAt, maxSeq: fold.maxSeq, days: fold.days }
      }
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, JSON.stringify({ version: 5, sessions }))
    }
    store = new TodayTokensLedger(file, { clock: CLOCK, maxRetries: 0, debounceMs: 60000 })
    store.load()
    assertInvariant(store)

    const withListEvents = rng() < 0.7
    if (initialMode !== 'v5') {
      const candidates = nonBlankIds()
      const failing = new Set()
      if (candidates.length > 0 && rng() < 0.5) failing.add(pick(rng, candidates))
      await performReconcile(store, logs, { failing, withListEvents })
      assertInvariant(store)
    }

    const syntheticRef = {}
    const appendToLog = (id, dayOffset, { notify }) => {
      const log = logs[id]
      const seq = maxSeqOf(log) + 1
      const event = makeEvent(rng, seq, dayOffset)
      log.events.push(event)
      bump(log)
      if (notify) {
        const totals = eventTotals(event.type, event.data)
        if (totals !== null) {
          store.recordLive(id, seq, totals.tokens, totals.success, totals.failure, event.time, totals)
        }
      }
      return event
    }

    const operations = 16
    for (let step = 0; step < operations; step += 1) {
      const op = Math.floor(rng() * 7)
      const nonBlank = nonBlankIds()
      if (op === 0 && nonBlank.length > 0) {
        // live event during normal operation
        appendToLog(pick(rng, nonBlank), pick(rng, [-1, 0]), { notify: true })
      } else if (op === 1) {
        // synthetic/no-session live record
        const tokens = 1 + Math.floor(rng() * 50)
        const success = rng() < 0.6 ? 1 : 0
        const failure = rng() < 0.3 ? 1 : 0
        const when = atDay(0, 10, 5)
        store.record(tokens, success, failure, when, { inputTokens: tokens })
        const key = localDateKey(when)
        const bucket = syntheticRef[key] || { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 }
        syntheticRef[key] = {
          tokens: bucket.tokens + tokens,
          inputTokens: bucket.inputTokens + tokens,
          cacheReadTokens: bucket.cacheReadTokens,
          cacheWriteTokens: bucket.cacheWriteTokens,
          outputTokens: bucket.outputTokens,
          success: bucket.success + success,
          failure: bucket.failure + failure,
        }
      } else if (op === 2 && nonBlank.length > 0) {
        // missed event: persisted in the log but not delivered live
        appendToLog(pick(rng, nonBlank), pick(rng, [-8, -6, -1, 0]), { notify: false })
      } else if (op === 3 && nonBlank.length > 0) {
        // session list metadata changes without new usage
        bump(logs[pick(rng, nonBlank)])
      } else if (op === 4) {
        // reconcile with random per-session read failures
        const failing = new Set()
        const count = Math.min(nonBlank.length, Math.floor(rng() * 3))
        for (let i = 0; i < count; i += 1) failing.add(pick(rng, nonBlank))
        await performReconcile(store, logs, { failing, withListEvents })
      } else if (op === 5) {
        // restart: flush, reopen the file, continue
        await store.flush()
        store.dispose()
        store = new TodayTokensLedger(file, { clock: CLOCK, maxRetries: 0, debounceMs: 60000 })
        store.load()
      } else if (op === 6 && nonBlank.length > 0) {
        // live event arriving while a pass holds that session's read open
        const target = pick(rng, nonBlank)
        bump(logs[target])
        const snapshotAtCall = snapshotOf(logs[target])
        const slow = deferred()
        const started = deferred()
        const query = {
          readSession: async (id) => {
            if (id === target) {
              started.resolve()
              return slow.promise.then(() => snapshotAtCall)
            }
            if (!Object.prototype.hasOwnProperty.call(logs, id)) throw new Error(`missing: ${id}`)
            return snapshotOf(logs[id])
          },
        }
        const pass = store.reconcileNow({
          controller: makeController(logs),
          query,
          todayKey: TODAY,
          log: () => {},
        })
        await Promise.race([
          started.promise,
          pass.then(() => { throw new Error('pass finished before target read started') }),
        ])
        appendToLog(target, pick(rng, [-1, 0]), { notify: true })
        slow.resolve()
        await pass
      }
      assertInvariant(store)
    }

    // Final reconciliation without failures must converge all modes.
    let finalResult = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      finalResult = await performReconcile(store, logs, { withListEvents })
      if (finalResult.failures.length === 0 && store.mode === 'incremental') break
    }
    assert.equal(finalResult.failures.length, 0)
    assert.equal(store.mode, 'incremental')
    assert.equal(store.snapshot().legacyDays, undefined)
    assertInvariant(store)
    await store.flush()
    store.dispose()

    const reloaded = new TodayTokensLedger(file, { clock: CLOCK, maxRetries: 0, debounceMs: 60000 })
    reloaded.load()
    assertInvariant(reloaded)
    const state = reloaded.snapshot()
    const refDays = {}
    for (const id of Object.keys(logs)) {
      const log = logs[id]
      if (log.blank === true) continue
      addDays(refDays, foldReference(log).days)
      const updatedAt = log.updatedAt
      const day = isInWindow(localDateKey(new Date(updatedAt)), TODAY)
        ? localDateKey(new Date(updatedAt))
        : null
      if (day !== null) {
        assert.ok(state.sessions[id], `seed ${seed}: session ${id} should have a partition`)
        assert.deepEqual(state.sessions[id].days, foldReference(log).days, `seed ${seed}: ${id} days`)
      }
    }
    addDays(refDays, syntheticRef)
    assert.deepEqual(state.days, refDays, `seed ${seed}: aggregate days`)
    if (Object.keys(syntheticRef).length > 0) {
      assert.deepEqual(state.sessions[SYNTHETIC_SESSION_ID].days, syntheticRef, `seed ${seed}: synthetic`)
    }

    const snapshot = reloaded.snapshotToday()
    assert.equal(snapshot.date, TODAY)
    assert.deepEqual(snapshot.days, recentDays({ days: refDays }, TODAY, 7), `seed ${seed}: recent days`)
    const todayRef = refDays[TODAY] || { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 }
    assert.equal(snapshot.tokens, todayRef.tokens)
    assert.equal(snapshot.calls, todayRef.success + todayRef.failure)
    assert.equal(snapshot.success, todayRef.success)
    assert.equal(snapshot.failure, todayRef.failure)
    assert.deepEqual(snapshot.days[6], {
      date: TODAY,
      tokens: todayRef.tokens,
      inputTokens: todayRef.inputTokens,
      cacheReadTokens: todayRef.cacheReadTokens,
      cacheWriteTokens: todayRef.cacheWriteTokens,
      outputTokens: todayRef.outputTokens,
      calls: todayRef.success + todayRef.failure,
      success: todayRef.success,
      failure: todayRef.failure,
    })
    assert.equal(snapshot.inputTokens, todayRef.inputTokens)
    assert.equal(snapshot.cacheReadTokens, todayRef.cacheReadTokens)
    assert.equal(snapshot.cacheWriteTokens, todayRef.cacheWriteTokens)
    assert.equal(snapshot.outputTokens, todayRef.outputTokens)
    reloaded.dispose()
  } finally {
    if (store !== undefined) store.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('randomized incremental reconcile matches a full log recompute (fixed seeds, deterministic)', async () => {
  for (const seed of [1, 2, 3, 4, 1]) await runScenario(seed)
})
