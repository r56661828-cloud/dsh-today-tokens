import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'

import { TodayTokensLedger } from '../host/store.js'
import {
  aggregateDays,
  localDateKey,
  shiftDateKey,
  SYNTHETIC_SESSION_ID,
} from '../host/ledger.js'

const NOW = new Date()
const TODAY = localDateKey(NOW)
const day = (delta) => shiftDateKey(TODAY, delta)
const atDay = (delta, h = 12) => {
  const [y, m, d] = day(delta).split('-').map(Number)
  return new Date(y, m - 1, d, h)
}
const nowMs = atDay(0, 10).getTime()
const changedMs = atDay(0, 11).getTime()

const usageEvent = (d, seq, input, type = 'assistant/message') => ({
  type,
  time: atDay(d, 9),
  seq,
  data: { usage: { inputTokens: input } },
})
const summary = (sessionId, updatedAt, extra = {}) => ({
  sessionId,
  updatedAt,
  blank: false,
  origin: 'user',
  ...extra,
})

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function waitFor(predicate, timeoutMs = 1000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

function tempFile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-today-tokens-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'dsh-today-tokens', 'ledger.json')
}

function writeLedger(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}

function makeController(getRows) {
  const calls = []
  return {
    calls,
    list: async (arg, signal) => {
      calls.push({ arg, aborted: signal ? signal.aborted : undefined })
      const rows = typeof getRows === 'function' ? getRows() : getRows
      return { items: rows }
    },
  }
}

function assertInvariant(ledger, todayKey = TODAY) {
  const state = ledger.snapshot()
  if (state.legacyDays !== undefined) {
    assert.deepEqual(state.days, aggregateDays(state.sessions, state.legacyDays, todayKey))
  } else {
    assert.deepEqual(state.days, aggregateDays(state.sessions, undefined, todayKey))
  }
}

const sessionEntry = (updatedAt, maxSeq, dayMap) => ({ updatedAt, maxSeq, days: dayMap })

test('initialized + unchanged updatedAt skips listEvents/readSession; a slow changed read does not block the snapshot', async (t) => {
  const file = tempFile(t)
  writeLedger(file, {
    version: 5,
    sessions: {
      s1: sessionEntry(nowMs, 2, { [TODAY]: { tokens: 60, success: 1, failure: 0 } }),
      s2: sessionEntry(nowMs, 1, { [TODAY]: { tokens: 50, success: 1, failure: 0 } }),
    },
  })
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  assert.equal(ledger.isInitialized(), true)

  const unchangedReads = []
  const listCalls = []
  const controller = makeController([summary('s1', nowMs), summary('s2', nowMs)])
  const unchangedQuery = {
    readSession: async (id) => { unchangedReads.push(id); return { events: [] } },
    listEvents: async (id) => { listCalls.push(id); return [] },
  }
  await ledger.reconcileNow({ controller, query: unchangedQuery, todayKey: TODAY })
  assert.deepEqual(listCalls, [])
  assert.deepEqual(unchangedReads, [])
  assert.equal(ledger.snapshotToday().tokens, 110)

  // updatedAt changed: readSession hangs on a deferred promise; the old
  // snapshot stays readable immediately and is only replaced after the pass.
  const slow = deferred()
  const readCalls = []
  const changedQuery = {
    readSession: async (id) => {
      readCalls.push(id)
      if (id === 's1') return slow.promise
      return { inheritedEventCount: 0, events: [] }
    },
  }
  const rows = [summary('s1', changedMs), summary('s2', nowMs)]
  const pass = ledger.reconcileNow({
    controller: makeController(rows),
    query: changedQuery,
    todayKey: TODAY,
  })
  await waitFor(() => readCalls.includes('s1'))
  const before = ledger.snapshotToday()
  assert.equal(before.tokens, 110)
  assert.deepEqual(before.days[6], {
    date: TODAY, tokens: 110, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 2, success: 2, failure: 0,
  })

  slow.resolve({
    inheritedEventCount: 1,
    events: [
      usageEvent(0, 1, 1000), // inherited
      usageEvent(0, 5, 80),
      usageEvent(0, 7, 20),
    ],
  })
  const result = await pass
  assert.deepEqual(result.failures, [])
  // old s1 (60) is subtracted and new s1 (100) added exactly once; s2 stays 50
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 150, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 0,
  })
  assert.deepEqual(ledger.snapshot().sessions.s1, {
    updatedAt: changedMs,
    maxSeq: 7,
    days: { [TODAY]: { tokens: 100, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 } },
  })
  assert.deepEqual(ledger.snapshot().sessions.s2, {
    updatedAt: nowMs,
    maxSeq: 1,
    days: { [TODAY]: { tokens: 50, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  })
  assertInvariant(ledger)
  ledger.dispose()
})

test('a failed session keeps its old partition while another updates, then a background retry replaces it', async (t) => {
  const file = tempFile(t)
  writeLedger(file, {
    version: 5,
    sessions: {
      ok: sessionEntry(nowMs, 1, { [TODAY]: { tokens: 20, success: 1, failure: 0 } }),
      bad: sessionEntry(nowMs, 2, { [TODAY]: { tokens: 10, success: 1, failure: 0 } }),
    },
  })
  const ledger = new TodayTokensLedger(file, { retryDelayMs: 10, maxRetries: 2, retryBackoff: 1 })
  ledger.load()
  let failBad = true
  const readCalls = []
  const controller = makeController([summary('ok', changedMs), summary('bad', changedMs)])
  const query = {
    readSession: async (id) => {
      readCalls.push(id)
      if (id === 'bad' && failBad) throw new Error('temporarily unreadable')
      if (id === 'ok') return { inheritedEventCount: 0, events: [usageEvent(0, 2, 30)] }
      return { inheritedEventCount: 0, events: [usageEvent(0, 4, 70), { type: 'assistant/attempt', seq: 5, time: atDay(0, 9), data: {} }] }
    },
  }
  const first = await ledger.reconcileNow({ controller, query, todayKey: TODAY })
  assert.deepEqual(first.failures.map((failure) => failure.sessionId), ['bad'])
  assert.deepEqual(readCalls.sort(), ['bad', 'ok'])
  // old bad partition (10) untouched; ok updated from 20 to 30
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 40, inputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0,
  })
  assert.deepEqual(ledger.snapshot().sessions.bad, {
    updatedAt: nowMs,
    maxSeq: 2,
    days: { [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  })
  assert.deepEqual(ledger.snapshot().sessions.ok.updatedAt, changedMs)
  assertInvariant(ledger)

  failBad = false
  await waitFor(() => ledger.snapshot().sessions.bad.days[TODAY].tokens === 70, 1000)
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 100, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1,
  })
  assert.deepEqual(ledger.snapshot().sessions.bad, {
    updatedAt: changedMs,
    maxSeq: 5,
    days: { [TODAY]: { tokens: 70, inputTokens: 70, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 1 } },
  })
  assert.equal(ledger.retryTimer, null)
  assertInvariant(ledger)
  ledger.dispose()
})

test('store applies a listEvents metadata shortcut without reading, then reads when a counting type appears', async (t) => {
  const file = tempFile(t)
  writeLedger(file, {
    version: 5,
    sessions: { s: sessionEntry(nowMs, 5, { [TODAY]: { tokens: 50, success: 2, failure: 0 } }) },
  })
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  const readCalls = []
  const listCalls = []
  const queryState = { records: [] }
  const query = {
    readSession: async (id) => {
      readCalls.push(id)
      return { inheritedEventCount: 0, events: [usageEvent(0, 7, 80)] }
    },
    listEvents: async (id) => {
      listCalls.push(id)
      return queryState.records
    },
  }
  queryState.records = [
    { sessionId: 's', seq: 1, type: 'assistant/message', time: 1 },
    { sessionId: 's', seq: 5, type: 'assistant/message', time: 2 },
    { sessionId: 's', seq: 6, type: 'turn/end', time: 3 },
  ]
  let rows = [summary('s', changedMs)]
  await ledger.reconcileNow({ controller: makeController(() => rows), query, todayKey: TODAY })
  assert.deepEqual(listCalls, ['s'])
  assert.deepEqual(readCalls, [])
  assert.equal(ledger.today(TODAY), 50)
  assert.deepEqual(ledger.snapshot().sessions.s, {
    updatedAt: changedMs,
    maxSeq: 6,
    days: { [TODAY]: { tokens: 50, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 } },
  })

  const laterMs = atDay(0, 12).getTime()
  rows = [summary('s', laterMs)]
  queryState.records = [
    { sessionId: 's', seq: 6, type: 'turn/end', time: 3 },
    { sessionId: 's', seq: 7, type: 'compaction/summary', time: 4 }, // conservative: might count
  ]
  await ledger.reconcileNow({ controller: makeController(() => rows), query, todayKey: TODAY })
  assert.deepEqual(listCalls, ['s', 's'])
  assert.deepEqual(readCalls, ['s'])
  assert.equal(ledger.today(TODAY), 80)
  assert.deepEqual(ledger.snapshot().sessions.s, {
    updatedAt: laterMs,
    maxSeq: 7,
    days: { [TODAY]: { tokens: 80, inputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  })
  ledger.dispose()
})

test('fresh install waits for its initial rebuild, adopts successes and merges live pending events', async (t) => {
  const file = tempFile(t)
  const ledger = new TodayTokensLedger(file, { retryDelayMs: 5, maxRetries: 2 })
  ledger.load()
  assert.equal(ledger.isInitialized(), false)
  assert.equal(ledger.mode, 'fresh')

  const slow = deferred()
  const readCalls = []
  const controller = makeController([
    summary('s-ok', nowMs),
    summary('s-bad', nowMs),
  ])
  let badFails = true
  const query = {
    readSession: async (id) => {
      readCalls.push(id)
      if (id === 's-ok') return slow.promise
      if (badFails) throw new Error('unreadable')
      return { inheritedEventCount: 0, events: [usageEvent(0, 3, 50)] }
    },
  }
  const pass = ledger.reconcileNow({ controller, query, todayKey: TODAY })
  await waitFor(() => readCalls.includes('s-ok'))
  // Events during the initial pass queue; the adopted snapshot dedupes s-ok's
  // seq <= 5 while the failed session and synthetic partition still apply.
  ledger.recordLive('s-ok', 5, 10, 1, 0, atDay(0, 9))
  ledger.recordLive('s-bad', 1, 5, 1, 0, atDay(0, 9))
  ledger.record(7, 1, 0, atDay(0, 9))
  assert.equal(ledger.isInitialized(), false)
  assert.equal(ledger.today(TODAY), 0)
  slow.resolve({ inheritedEventCount: 0, events: [usageEvent(0, 5, 100)] })
  const first = await pass
  assert.deepEqual(first.failures.map((failure) => failure.sessionId), ['s-bad'])
  assert.equal(ledger.isInitialized(), true)
  assert.equal(ledger.mode, 'incremental')
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 112, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 0,
  })
  assert.deepEqual(ledger.snapshot().sessions['s-ok'], {
    updatedAt: nowMs,
    maxSeq: 5,
    days: { [TODAY]: { tokens: 100, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  })
  assert.deepEqual(ledger.snapshot().sessions['s-bad'], {
    updatedAt: null,
    maxSeq: 1,
    days: { [TODAY]: { tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  })
  assert.deepEqual(ledger.snapshot().sessions[SYNTHETIC_SESSION_ID].days[TODAY], { tokens: 7, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assertInvariant(ledger)

  badFails = false
  await waitFor(() => ledger.today(TODAY) === 157, 1000)
  assert.deepEqual(ledger.snapshot().sessions['s-bad'], {
    updatedAt: nowMs,
    maxSeq: 3,
    days: { [TODAY]: { tokens: 50, inputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  })
  assertInvariant(ledger)
  ledger.dispose()
})

test('a fresh ledger with missing services exhausts its bounded wait and still becomes servable', async (t) => {
  const file = tempFile(t)
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  ledger.record(42, 1, 0)
  ledger.start(() => ({}), { serviceRetryLimit: 2, serviceRetryDelayMs: 5 })
  await waitFor(() => ledger.isInitialized(), 1000)
  assert.equal(ledger.mode, 'incremental')
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 42, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0,
  })
  assert.equal(ledger.serviceWaitTimer, null)
  assert.equal(ledger.retryTimer, null)
  assertInvariant(ledger)
  ledger.dispose()
})

test('a v3 legacy ledger is servable immediately; a failed rebuild keeps legacyDays and applies live events without double counting', async (t) => {
  const file = tempFile(t)
  writeLedger(file, {
    version: 3,
    days: {
      [TODAY]: { tokens: 100, success: 2, failure: 0 },
      [day(-1)]: { tokens: 50, success: 1, failure: 0 },
    },
  })
  const ledger = new TodayTokensLedger(file, { retryDelayMs: 10, maxRetries: 2, retryBackoff: 1 })
  ledger.load()
  assert.equal(ledger.mode, 'legacy')
  assert.equal(ledger.isInitialized(), true)
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 100, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0,
  })
  assert.deepEqual(ledger.todayTotals(day(-1)), {
    tokens: 50, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0,
  })

  const s1Failure = deferred()
  let firstPass = true
  const readCalls = []
  const controller = makeController([
    summary('s1', nowMs),
    summary('s2', nowMs),
    summary('s3', nowMs),
  ])
  const snapshots = {
    s1: { inheritedEventCount: 0, events: [usageEvent(0, 5, 25)] },
    s2: { inheritedEventCount: 0, events: [usageEvent(0, 2, 60)] },
    s3: { inheritedEventCount: 0, events: [usageEvent(0, 1, 11)] },
  }
  const query = {
    readSession: async (id) => {
      readCalls.push(id)
      if (id === 's1' && firstPass) return s1Failure.promise
      return snapshots[id]
    },
  }
  const pass = ledger.reconcileNow({ controller, query, todayKey: TODAY })
  await waitFor(() => readCalls.includes('s1'))
  ledger.recordLive('s1', 5, 25, 1, 0, atDay(0, 9))
  ledger.recordLive('s3', 1, 11, 1, 0, atDay(0, 9))
  ledger.record(7, 1, 0, atDay(0, 9))
  firstPass = false
  s1Failure.reject(new Error('listEvents race'))
  const failed = await pass
  assert.deepEqual(failed.failures.map((failure) => failure.sessionId), ['s1'])
  // legacy old totals stay, live sessions/synthetic are added on top, no double count
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 143, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 5, failure: 0,
  })
  assert.ok(ledger.snapshot().legacyDays)
  assert.deepEqual(ledger.snapshot().sessions.s1.days[TODAY], { tokens: 25, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.deepEqual(ledger.snapshot().sessions.s3.days[TODAY], { tokens: 11, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.deepEqual(ledger.snapshot().sessions[SYNTHETIC_SESSION_ID].days[TODAY], { tokens: 7, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assertInvariant(ledger)

  // background retry rebuilds from all snapshots; all succeed -> legacyDays cleared
  await waitFor(() => ledger.mode === 'incremental' && ledger.snapshot().legacyDays === undefined, 1000)
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 103, inputTokens: 96, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 4, failure: 0,
  })
  assert.deepEqual(Object.keys(ledger.snapshot().sessions).sort(), ['s1', 's2', 's3', SYNTHETIC_SESSION_ID].sort())
  assert.deepEqual(ledger.snapshot().sessions.s1, {
    updatedAt: nowMs,
    maxSeq: 5,
    days: { [TODAY]: { tokens: 25, inputTokens: 25, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  })
  assert.equal(ledger.retryTimer, null)
  assertInvariant(ledger)

  await ledger.flush()
  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(onDisk.version, 5)
  assert.equal(onDisk.legacyDays, undefined)
  assert.ok(onDisk.sessions.s1)
  ledger.dispose()
})

test('a legacy rebuild with no candidates clears legacy data after one successful full pass', async (t) => {
  const file = tempFile(t)
  writeLedger(file, { version: 3, days: { [TODAY]: { tokens: 100, success: 2, failure: 0 } } })
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  const result = await ledger.reconcileNow({
    controller: makeController([]),
    query: { readSession: async () => ({ inheritedEventCount: 0, events: [] }) },
    todayKey: TODAY,
  })
  assert.equal(result.failures.length, 0)
  assert.equal(ledger.mode, 'incremental')
  assert.equal(ledger.snapshot().legacyDays, undefined)
  assert.equal(ledger.today(TODAY), 0)
  ledger.dispose()
})

test('live events during a reconcile pass merge by adopted snapshot: adopted seq<=max skipped, all others applied', async (t) => {
  const file = tempFile(t)
  writeLedger(file, {
    version: 5,
    sessions: {
      s1: sessionEntry(nowMs, 2, { [TODAY]: { tokens: 10, success: 1, failure: 0 } }),
      s2: sessionEntry(nowMs, 10, { [TODAY]: { tokens: 20, success: 1, failure: 0 } }),
    },
  })
  const ledger = new TodayTokensLedger(file, { maxRetries: 0 })
  ledger.load()
  const slow = deferred()
  const readCalls = []
  const query = {
    readSession: async (id) => {
      readCalls.push(id)
      if (id === 's1') return slow.promise
      throw new Error('s2 unreadable')
    },
  }
  const controller = makeController([summary('s1', changedMs), summary('s2', changedMs)])
  const pass = ledger.reconcileNow({ controller, query, todayKey: TODAY })
  await waitFor(() => readCalls.length === 2)

  ledger.recordLive('s1', 5, 50, 1, 0, atDay(0, 9)) // adopted snapshot maxSeq 5 -> skip
  ledger.recordLive('s1', 6, 30, 0, 1, atDay(0, 9)) // > snapshot max -> apply
  ledger.recordLive('s2', 3, 11, 1, 0, atDay(0, 9)) // unadopted (failed): apply even though old maxSeq 10
  ledger.recordLive('s2', null, 5, 1, 0, atDay(0, 9)) // invalid seq: apply
  ledger.recordLive('s3', 2, 13, 1, 0, atDay(0, 9)) // new session
  ledger.recordLive(null, null, 7, 1, 0, atDay(0, 9)) // synthetic
  ledger.record(3, 1, 0, atDay(0, 9)) // plain record: synthetic

  slow.resolve({ inheritedEventCount: 0, events: [usageEvent(0, 5, 100)] })
  const result = await pass
  assert.deepEqual(result.failures.map((failure) => failure.sessionId), ['s2'])
  assert.deepEqual(ledger.snapshot().sessions.s1, {
    updatedAt: changedMs,
    maxSeq: 6,
    days: { [TODAY]: { tokens: 130, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 1 } },
  })
  assert.deepEqual(ledger.snapshot().sessions.s2, {
    updatedAt: nowMs,
    maxSeq: 10,
    days: { [TODAY]: { tokens: 36, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 0 } },
  })
  assert.deepEqual(ledger.snapshot().sessions.s3, {
    updatedAt: null,
    maxSeq: 2,
    days: { [TODAY]: { tokens: 13, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  })
  assert.deepEqual(ledger.snapshot().sessions[SYNTHETIC_SESSION_ID].days[TODAY], { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 })
  assert.deepEqual(ledger.snapshotToday(), {
    date: TODAY,
    tokens: 189,
    inputTokens: 100,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    calls: 8,
    success: 7,
    failure: 1,
    days: ledger.snapshotToday().days,
  })
  assertInvariant(ledger)
  ledger.dispose()
})

test('live events outside a reconcile pass update the session partition, aggregate and disk', async (t) => {
  const file = tempFile(t)
  writeLedger(file, { version: 5, sessions: {} })
  const ledger = new TodayTokensLedger(file, { debounceMs: 60000 })
  ledger.load()
  ledger.recordLive('s1', 2, 10, 1, 0, atDay(0, 9))
  ledger.recordLive('s1', 2, 10, 1, 0, atDay(0, 9)) // same (sessionId, seq): idempotent
  ledger.recordLive('s1', 1, 0, 0, 1, atDay(0, 9)) // old seq: idempotent, never lowers maxSeq
  ledger.recordLive('s1', 3, 0, 0, 1, atDay(0, 9)) // next seq: counted, maxSeq advances
  ledger.recordLive('s2', 5, 20, 1, 0, atDay(-1, 9))
  assert.deepEqual(ledger.snapshot().sessions.s1, {
    updatedAt: null,
    maxSeq: 3,
    days: { [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 1 } },
  })
  assert.deepEqual(ledger.snapshot().sessions.s2.days[day(-1)], { tokens: 20, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.equal(ledger.today(TODAY), 10)
  assertInvariant(ledger)
  await ledger.flush()
  const reloaded = new TodayTokensLedger(file)
  reloaded.load()
  assert.deepEqual(reloaded.todayTotals(TODAY), {
    tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 1,
  })
  assert.deepEqual(reloaded.todayTotals(day(-1)), {
    tokens: 20, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0,
  })
  assertInvariant(reloaded)

  // update through an external report arrives after reload: no I/O in this path,
  // just verify reload preserves the per-session entries and derived days
  ledger.dispose()
  reloaded.dispose()
})

test('dispose aborts an in-flight reconcile, clears timers, applies pending events, flushes and is idempotent', async (t) => {
  const file = tempFile(t)
  writeLedger(file, { version: 5, sessions: {} })
  const ledger = new TodayTokensLedger(file, { debounceMs: 60000, retryDelayMs: 5, maxRetries: 2 })
  ledger.load()
  ledger.recordLive('s1', 2, 10, 1, 0, atDay(0, 9)) // schedules the debounce timer
  assert.notEqual(ledger.timer, null)
  const slow = deferred()
  const readCalls = []
  const query = {
    readSession: async (id) => {
      readCalls.push(id)
      return slow.promise
    },
  }
  const controller = makeController([summary('s1', changedMs)])
  const pass = ledger.reconcileNow({ controller, query, todayKey: TODAY })
  await waitFor(() => readCalls.length === 1)
  ledger.recordLive('s1', 5, 25, 1, 0, atDay(0, 9))
  ledger.record(7, 1, 0, atDay(0, 9))

  ledger.dispose()
  assert.equal(ledger.disposed, true)
  assert.equal(ledger.reconciling, false)
  assert.equal(ledger.timer, null)
  assert.equal(ledger.retryTimer, null)
  assert.equal(ledger.readyTimer, null)
  assert.equal(ledger.serviceWaitTimer, null)
  assert.equal(ledger.lifecycleAbort.signal.aborted, true)
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 42, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 0,
  })
  assertInvariant(ledger)
  await ledger.whenReady()
  const firstDisk = readFileSync(file, 'utf8')
  const parsed = JSON.parse(firstDisk)
  assert.equal(parsed.sessions.s1.days[TODAY].tokens, 35)
  assert.equal(parsed.sessions[SYNTHETIC_SESSION_ID].days[TODAY].tokens, 7)

  // A late read result after dispose must not change state or write again.
  slow.resolve({ inheritedEventCount: 0, events: [usageEvent(0, 9, 999)] })
  await pass
  await Promise.resolve()
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 42, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 0,
  })
  assert.equal(readFileSync(file, 'utf8'), firstDisk)
  ledger.dispose() // idempotent: no double merge or flush
  assert.equal(readFileSync(file, 'utf8'), firstDisk)
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 42, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 0,
  })
})

test('dispose of an uninitialized ledger applies queued live events, flushes and resolves readiness once', async (t) => {
  const file = tempFile(t)
  const ledger = new TodayTokensLedger(file, { readyTimeoutMs: 60000 })
  ledger.load()
  ledger.record(5, 1, 0)
  const ready = ledger.whenReady()
  ledger.dispose()
  await ready
  assert.equal(ledger.isInitialized(), false)
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0,
  })
  const first = readFileSync(file, 'utf8')
  assert.equal(JSON.parse(first).sessions[SYNTHETIC_SESSION_ID].days[TODAY].tokens, 5)
  ledger.dispose()
  assert.equal(readFileSync(file, 'utf8'), first)
})

test('cross-midnight fresh rebuild applies a pending new-day event even when its seq <= snapshot maxSeq and prunes the old window', async (t) => {
  const file = tempFile(t)
  let current = new Date(2026, 11, 15, 23, 59, 50)
  const ledger = new TodayTokensLedger(file, { clock: () => current, maxRetries: 0 })
  ledger.load()
  assert.equal(ledger.mode, 'fresh')
  const slow = deferred()
  const readCalls = []
  const controller = makeController([summary('s1', new Date(2026, 11, 15, 23, 59, 50).getTime())])
  const query = {
    readSession: async (id) => {
      readCalls.push(id)
      return slow.promise
    },
  }
  const pass = ledger.reconcileNow({ controller, query, todayKey: '2026-12-15', log: () => {} })
  await waitFor(() => readCalls.length === 1)
  current = new Date(2026, 11, 16, 0, 0, 5)
  ledger.recordLive('s1', 2, 5, 1, 0, new Date(2026, 11, 16, 0, 0, 5))
  slow.resolve({
    inheritedEventCount: 0,
    events: [
      { type: 'assistant/message', seq: 0, time: new Date(2026, 11, 9, 12, 0, 0), data: { usage: { inputTokens: 99 } } },
      { type: 'assistant/message', seq: 1, time: new Date(2026, 11, 15, 23, 59, 0), data: { usage: { inputTokens: 7 } } },
      { type: 'assistant/message', seq: 2, time: new Date(2026, 11, 16, 0, 0, 5), data: { usage: { inputTokens: 5 } } },
    ],
  })
  await pass
  assert.equal(ledger.mode, 'incremental')
  assert.equal(ledger.isInitialized(), true)
  const snapshot = ledger.snapshotToday()
  assert.equal(snapshot.date, '2026-12-16')
  assert.equal(snapshot.tokens, 5)
  assert.equal(snapshot.calls, 1)
  assert.equal(snapshot.success, 1)
  assert.equal(snapshot.days[6].date, '2026-12-16')
  assert.equal(snapshot.days[6].tokens, 5)
  assert.equal(snapshot.days[5].date, '2026-12-15')
  assert.equal(snapshot.days[5].tokens, 7)
  assert.equal(snapshot.days[0].date, '2026-12-10')
  assert.equal(ledger.today('2026-12-15'), 7)
  assert.equal(ledger.today('2026-12-09'), 0)
  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(onDisk.sessions.s1.days['2026-12-09'], undefined)
  assert.deepEqual(onDisk.sessions.s1.days['2026-12-15'], { tokens: 7, inputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.deepEqual(onDisk.sessions.s1.days['2026-12-16'], { tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assertInvariant(ledger, '2026-12-16')
  ledger.dispose()
})

test('cross-midnight incremental onSession uses the new local day, prunes the old window, and applies pending seq <= and > snapshot maxSeq on the new day', async (t) => {
  const file = tempFile(t)
  const oldUpdatedAt = new Date(2026, 11, 15, 23, 0, 0).getTime()
  const rowUpdatedAt = new Date(2026, 11, 15, 23, 59, 50).getTime()
  writeLedger(file, {
    version: 5,
    sessions: {
      s1: {
        updatedAt: oldUpdatedAt,
        maxSeq: 2,
        days: {
          '2026-12-09': { tokens: 99, success: 1, failure: 0 },
          '2026-12-15': { tokens: 10, success: 1, failure: 0 },
        },
      },
    },
  })
  let current = new Date(2026, 11, 15, 23, 59, 50)
  const ledger = new TodayTokensLedger(file, { clock: () => current, maxRetries: 0 })
  ledger.load()
  assert.equal(ledger.mode, 'incremental')
  const slow = deferred()
  const readCalls = []
  const controller = makeController([summary('s1', rowUpdatedAt)])
  const query = {
    readSession: async (id) => {
      readCalls.push(id)
      return slow.promise
    },
  }
  const pass = ledger.reconcileNow({ controller, query, todayKey: '2026-12-15', log: () => {} })
  await waitFor(() => readCalls.length === 1)
  current = new Date(2026, 11, 16, 0, 0, 5)
  // old-day snapshot event seq <= maxSeq inside the fold window: deduped
  ledger.recordLive('s1', 1, 7, 1, 0, new Date(2026, 11, 15, 23, 59, 0))
  // new-day event seq <= maxSeq: outside the fold window, must apply
  ledger.recordLive('s1', 2, 5, 1, 0, new Date(2026, 11, 16, 0, 0, 5))
  // new-day event seq > maxSeq: must apply
  ledger.recordLive('s1', 3, 9, 1, 0, new Date(2026, 11, 16, 0, 0, 6))
  // A route read may advance the day/prune the old window while the pass is
  // still in flight; the pass completion must still converge correctly.
  const midRoute = ledger.snapshotToday()
  assert.equal(midRoute.date, '2026-12-16')
  assert.equal(midRoute.tokens, 0)
  assert.equal(midRoute.days[5].date, '2026-12-15')
  assert.equal(midRoute.days[5].tokens, 10)
  assert.equal(ledger.snapshot().days['2026-12-09'], undefined)
  slow.resolve({
    inheritedEventCount: 0,
    events: [
      { type: 'assistant/message', seq: 0, time: new Date(2026, 11, 9, 12, 0, 0), data: { usage: { inputTokens: 99 } } },
      { type: 'assistant/message', seq: 1, time: new Date(2026, 11, 15, 23, 59, 0), data: { usage: { inputTokens: 7 } } },
      { type: 'assistant/message', seq: 2, time: new Date(2026, 11, 16, 0, 0, 5), data: { usage: { inputTokens: 5 } } },
    ],
  })
  await pass
  const snapshot = ledger.snapshotToday()
  assert.equal(snapshot.date, '2026-12-16')
  assert.equal(snapshot.tokens, 14)
  assert.equal(snapshot.calls, 2)
  assert.equal(snapshot.success, 2)
  assert.equal(snapshot.days[6].date, '2026-12-16')
  assert.equal(snapshot.days[6].tokens, 14)
  assert.equal(snapshot.days[5].date, '2026-12-15')
  assert.equal(snapshot.days[5].tokens, 7)
  assert.equal(ledger.today('2026-12-09'), 0)
  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(onDisk.sessions.s1.days['2026-12-09'], undefined)
  assert.deepEqual(onDisk.sessions.s1.days['2026-12-15'], { tokens: 7, inputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.deepEqual(onDisk.sessions.s1.days['2026-12-16'], { tokens: 14, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 })
  assert.equal(onDisk.sessions.s1.maxSeq, 3)
  assert.equal(onDisk.sessions.s1.updatedAt, rowUpdatedAt)
  assertInvariant(ledger, '2026-12-16')
  ledger.dispose()
})

test('cross-midnight legacy adopt clears legacyDays, prunes the old window and applies pending new-day events', async (t) => {
  const file = tempFile(t)
  writeLedger(file, {
    version: 3,
    days: {
      '2026-12-09': { tokens: 50, success: 1, failure: 0 },
      '2026-12-15': { tokens: 100, success: 2, failure: 0 },
    },
  })
  let current = new Date(2026, 11, 15, 23, 59, 50)
  const ledger = new TodayTokensLedger(file, { clock: () => current, maxRetries: 0 })
  ledger.load()
  assert.equal(ledger.mode, 'legacy')
  const slow = deferred()
  const readCalls = []
  const controller = makeController([summary('s1', new Date(2026, 11, 15, 23, 59, 50).getTime())])
  const query = {
    readSession: async (id) => {
      readCalls.push(id)
      return slow.promise
    },
  }
  const pass = ledger.reconcileNow({ controller, query, todayKey: '2026-12-15', log: () => {} })
  await waitFor(() => readCalls.length === 1)
  current = new Date(2026, 11, 16, 0, 0, 5)
  ledger.recordLive('s1', 2, 5, 1, 0, new Date(2026, 11, 16, 0, 0, 5))
  ledger.recordLive('s1', 3, 9, 1, 0, new Date(2026, 11, 16, 0, 0, 6))
  slow.resolve({
    inheritedEventCount: 0,
    events: [
      { type: 'assistant/message', seq: 0, time: new Date(2026, 11, 9, 12, 0, 0), data: { usage: { inputTokens: 99 } } },
      { type: 'assistant/message', seq: 1, time: new Date(2026, 11, 15, 23, 59, 0), data: { usage: { inputTokens: 7 } } },
      { type: 'assistant/message', seq: 2, time: new Date(2026, 11, 16, 0, 0, 5), data: { usage: { inputTokens: 5 } } },
    ],
  })
  await pass
  assert.equal(ledger.mode, 'incremental')
  assert.equal(ledger.snapshot().legacyDays, undefined)
  const snapshot = ledger.snapshotToday()
  assert.equal(snapshot.date, '2026-12-16')
  assert.equal(snapshot.tokens, 14)
  assert.equal(snapshot.days[6].tokens, 14)
  assert.equal(snapshot.days[5].date, '2026-12-15')
  assert.equal(snapshot.days[5].tokens, 7)
  assert.equal(ledger.today('2026-12-09'), 0)
  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(onDisk.version, 5)
  assert.equal(onDisk.legacyDays, undefined)
  assert.equal(onDisk.sessions.s1.days['2026-12-09'], undefined)
  assert.deepEqual(onDisk.sessions.s1.days['2026-12-15'], { tokens: 7, inputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.deepEqual(onDisk.sessions.s1.days['2026-12-16'], { tokens: 14, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 })
  assertInvariant(ledger, '2026-12-16')
  ledger.dispose()
})

test('cross-midnight incremental metadata shortcut prunes the old window under the new local day', async (t) => {
  const file = tempFile(t)
  const oldUpdatedAt = new Date(2026, 11, 15, 23, 0, 0).getTime()
  const rowUpdatedAt = new Date(2026, 11, 15, 23, 59, 50).getTime()
  writeLedger(file, {
    version: 5,
    sessions: {
      s1: {
        updatedAt: oldUpdatedAt,
        maxSeq: 5,
        days: {
          '2026-12-09': { tokens: 99, success: 1, failure: 0 },
          '2026-12-15': { tokens: 10, success: 1, failure: 0 },
        },
      },
    },
  })
  let current = new Date(2026, 11, 15, 23, 59, 50)
  const ledger = new TodayTokensLedger(file, { clock: () => current, maxRetries: 0 })
  ledger.load()
  const slow = deferred()
  const readCalls = []
  const listCalls = []
  const controller = makeController([summary('s1', rowUpdatedAt)])
  const query = {
    readSession: async (id) => {
      readCalls.push(id)
      throw new Error('must not read snapshot for a metadata shortcut')
    },
    listEvents: async (id) => {
      listCalls.push(id)
      return slow.promise
    },
  }
  const pass = ledger.reconcileNow({ controller, query, todayKey: '2026-12-15', log: () => {} })
  await waitFor(() => listCalls.length === 1)
  current = new Date(2026, 11, 16, 0, 0, 5)
  slow.resolve([
    { sessionId: 's1', seq: 1, type: 'assistant/message', time: 1 },
    { sessionId: 's1', seq: 5, type: 'assistant/message', time: 2 },
    { sessionId: 's1', seq: 6, type: 'turn/end', time: 3 },
  ])
  await pass
  assert.deepEqual(listCalls, ['s1'])
  assert.deepEqual(readCalls, [])
  const snapshot = ledger.snapshotToday()
  assert.equal(snapshot.date, '2026-12-16')
  assert.equal(snapshot.tokens, 0)
  assert.equal(snapshot.days[5].date, '2026-12-15')
  assert.equal(snapshot.days[5].tokens, 10)
  assert.equal(ledger.today('2026-12-09'), 0)
  const state = ledger.snapshot()
  assert.equal(state.days['2026-12-09'], undefined)
  assert.equal(state.sessions.s1.days['2026-12-09'], undefined)
  assert.equal(state.sessions.s1.updatedAt, rowUpdatedAt)
  assert.equal(state.sessions.s1.maxSeq, 6)
  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(onDisk.sessions.s1.days['2026-12-09'], undefined)
  assert.deepEqual(onDisk.sessions.s1.days['2026-12-15'], { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.equal(onDisk.sessions.s1.maxSeq, 6)
  assertInvariant(ledger, '2026-12-16')
  ledger.dispose()
})

test('a v4 ledger migrates to legacy with old totals served, then a full rebuild restores breakdown', async (t) => {
  const file = tempFile(t)
  writeLedger(file, {
    version: 5,
    sessions: {
      s1: sessionEntry(nowMs, 3, { [TODAY]: { tokens: 90, success: 2, failure: 0 } }),
    },
    legacyDays: { [TODAY]: { tokens: 10, success: 1, failure: 0 } },
  })
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  assert.equal(ledger.mode, 'legacy')
  assert.equal(ledger.isInitialized(), true)
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 100, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 0,
  })
  const controller = makeController([summary('s1', nowMs)])
  const query = {
    readSession: async () => ({
      inheritedEventCount: 0,
      events: [{
        type: 'assistant/message',
        time: atDay(0, 9),
        seq: 4,
        data: { usage: { inputTokens: 60, cacheReadTokens: 20, cacheWriteTokens: 10, outputTokens: 30 } },
      }],
    }),
  }
  const result = await ledger.reconcileNow({ controller, query, todayKey: TODAY })
  assert.deepEqual(result.failures, [])
  assert.equal(ledger.mode, 'incremental')
  assert.equal(ledger.snapshot().legacyDays, undefined)
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 120, inputTokens: 60, cacheReadTokens: 20, cacheWriteTokens: 10, outputTokens: 30, success: 1, failure: 0,
  })
  ledger.dispose()
})
