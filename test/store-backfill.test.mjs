import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'

import { TodayTokensLedger } from '../host/store.js'
import { localDateKey, shiftDateKey } from '../host/ledger.js'

// Track the real local day: a hardcoded calendar date here breaks every time
// the day rolls over. The previous-day fixture is derived relative to it, so
// the test stays safe across day/month/year boundaries.
const TODAY = localDateKey()

/** The 22:00 of the previous local calendar day. */
const YESTERDAY_EVENING = (() => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 22)
})()
const YESTERDAY = localDateKey(YESTERDAY_EVENING)

/** The date `delta` whole local calendar days from now, pinned at noon. */
const dateAt = (delta) => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + delta, 12)
}

function tempFile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-today-tokens-backfill-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'dsh-today-tokens', 'ledger.json')
}

test('a completed backfill overwrites the old today bucket (tokens/success/failure) instead of adding', () => {
  const ledger = new TodayTokensLedger(join(tmpdir(), 'unused.json'))
  ledger.record(100, 3, 1) // a previous host run's partial value
  ledger.beginBackfill()
  ledger.recordLive('s1', 5, 50, 1, 0)
  assert.deepEqual(ledger.todayTotals(TODAY), { tokens: 100, success: 3, failure: 1 }) // nothing recorded while the backfill runs
  ledger.completeBackfill({
    ok: true,
    fromKey: TODAY,
    toKey: TODAY,
    days: { [TODAY]: { tokens: 300, success: 9, failure: 2 } },
    maxSeqBySession: { s1: 10 },
  })
  assert.deepEqual(ledger.todayTotals(TODAY), { tokens: 300, success: 9, failure: 2 })
})

test('a completed backfill overwrites all 7 window days, zero-filling the days without events', () => {
  const ledger = new TodayTokensLedger(join(tmpdir(), 'unused.json'))
  // stale partial values from earlier host runs across the whole window
  for (let index = 0; index < 7; index += 1) {
    ledger.record(500 + index, 4, 1, dateAt(-index))
  }
  ledger.record(9999, 8, 8, dateAt(-8)) // outside the window: must survive
  ledger.beginBackfill()
  ledger.recordLive('s1', 20, 30, 1, 0) // seq above the snapshot: counted on top
  ledger.completeBackfill({
    ok: true,
    fromKey: shiftDateKey(TODAY, -6),
    toKey: TODAY,
    days: {
      [shiftDateKey(TODAY, -6)]: { tokens: 100, success: 2, failure: 0 },
      [TODAY]: { tokens: 60, success: 1, failure: 1 },
    },
    maxSeqBySession: { s1: 10 },
  })
  assert.deepEqual(ledger.todayTotals(shiftDateKey(TODAY, -6)), { tokens: 100, success: 2, failure: 0 })
  for (let index = 5; index >= 1; index -= 1) {
    assert.deepEqual(ledger.todayTotals(shiftDateKey(TODAY, -index)), { tokens: 0, success: 0, failure: 0 })
  }
  assert.deepEqual(ledger.todayTotals(TODAY), { tokens: 90, success: 2, failure: 1 }) // 60 + live 30/1
  assert.deepEqual(ledger.todayTotals(shiftDateKey(TODAY, -8)), { tokens: 9999, success: 8, failure: 8 })
})

test('pending live events dedupe against the snapshot max seq, for all three counters together', () => {
  const ledger = new TodayTokensLedger(join(tmpdir(), 'unused.json'))
  ledger.beginBackfill()
  ledger.recordLive('s1', 3, 70, 1, 0) // seq <= snapshot maxSeq: already inside the log snapshot
  ledger.recordLive('s1', 12, 30, 1, 0) // seq > maxSeq: not in the snapshot, must count
  ledger.recordLive('s2', 1, 11, 1, 0) // session absent from the snapshot: must count
  ledger.recordLive(null, 4, 9, 1, 0) // no session id: cannot be deduped, must count
  ledger.recordLive('s1', 'no-seq', 5, 1, 0) // unusable seq: cannot be deduped, must count
  ledger.recordLive('s1', 14, 0, 1, 0) // zero tokens with a usage event: still one success
  ledger.recordLive('s1', 15, 0, 0, 1) // a live attempt: still one failure
  ledger.record(25, 2, 0) // plain record during the backfill queues too
  ledger.completeBackfill({
    ok: true,
    fromKey: TODAY,
    toKey: TODAY,
    days: { [TODAY]: { tokens: 200, success: 10, failure: 0 } },
    maxSeqBySession: { s1: 10 },
  })
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 200 + 30 + 11 + 9 + 5 + 0 + 0 + 25,
    success: 10 + 1 + 1 + 1 + 1 + 1 + 0 + 2,
    failure: 0 + 0 + 0 + 0 + 0 + 0 + 1 + 0,
  })
})

test('a failed backfill keeps the old bucket and still counts the pending events', () => {
  const ledger = new TodayTokensLedger(join(tmpdir(), 'unused.json'))
  ledger.record(100, 3, 1)
  ledger.beginBackfill()
  ledger.recordLive('x', 1, 40, 1, 0)
  ledger.recordLive('y', 2, 0, 0, 1)
  ledger.completeBackfill({ ok: false })
  assert.deepEqual(ledger.todayTotals(TODAY), { tokens: 140, success: 4, failure: 2 })
})

test('a backfill result without usable window keys falls back to today only', () => {
  const ledger = new TodayTokensLedger(join(tmpdir(), 'unused.json'))
  ledger.record(10, 1, 0, dateAt(-8)) // outside the 7-day window: must survive
  ledger.beginBackfill()
  ledger.completeBackfill({ ok: true, days: { [TODAY]: { tokens: 5, success: 1, failure: 0 } } })
  assert.deepEqual(ledger.todayTotals(TODAY), { tokens: 5, success: 1, failure: 0 })
  assert.deepEqual(ledger.todayTotals(shiftDateKey(TODAY, -8)), { tokens: 10, success: 1, failure: 0 })
  assert.deepEqual(ledger.todayTotals(shiftDateKey(TODAY, -3)), { tokens: 0, success: 0, failure: 0 }) // window day zero-filled
})

test('the backfill only replaces its own day bucket and flushes right away', async (t) => {
  const file = tempFile(t)
  const ledger = new TodayTokensLedger(file, { debounceMs: 60000 })
  ledger.load()
  ledger.record(7, 1, 0, YESTERDAY_EVENING) // yesterday, must survive
  ledger.record(100, 3, 0)
  await ledger.flush()
  ledger.beginBackfill()
  ledger.recordLive('s', 2, 5, 1, 0)
  ledger.completeBackfill({
    ok: true,
    fromKey: TODAY,
    toKey: TODAY,
    days: { [TODAY]: { tokens: 300, success: 5, failure: 0 } },
    maxSeqBySession: { s: 2 },
  })
  assert.equal(existsSync(file), true) // immediate flush, not debounced
  const onDisk = JSON.parse(readFileSync(file, 'utf8')).days
  assert.deepEqual(onDisk[YESTERDAY], { tokens: 7, success: 1, failure: 0 })
  assert.deepEqual(onDisk[TODAY], { tokens: 300, success: 5, failure: 0 })
})

test('legacy ledger files on disk migrate: v1 numbers and v2 {tokens, calls}', async (t) => {
  const file = tempFile(t)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({
    version: 1,
    days: { [TODAY]: 120, '2026-12-14': { tokens: 50, calls: 4 } },
  }))
  const migrated = new TodayTokensLedger(file)
  migrated.load()
  assert.deepEqual(migrated.todayTotals(TODAY), { tokens: 120, success: 0, failure: 0 })
  assert.deepEqual(migrated.todayTotals('2026-12-14'), { tokens: 50, success: 4, failure: 0 })
  // and the migrated days keep working as v3 objects from here on
  migrated.recordLive('s', 1, 5, 1, 0)
  await migrated.flush()
  const onDisk = JSON.parse(readFileSync(file, 'utf8')).days
  assert.deepEqual(onDisk[TODAY], { tokens: 125, success: 1, failure: 0 })
  assert.deepEqual(onDisk['2026-12-14'], { tokens: 50, success: 4, failure: 0 })
})

test('the 7-day window survives pruning when days land across the window', async (t) => {
  const file = tempFile(t)
  const ledger = new TodayTokensLedger(file, { debounceMs: 60000 })
  ledger.load()
  for (let index = 0; index < 7; index += 1) {
    ledger.record(index + 1, 1, 0, dateAt(-index))
  }
  await ledger.flush()
  const reloaded = new TodayTokensLedger(file)
  reloaded.load()
  const recent = reloaded.recent(7)
  assert.equal(recent.length, 7)
  assert.deepEqual(recent[6], { date: TODAY, tokens: 1, calls: 1, success: 1, failure: 0 })
  assert.deepEqual(recent[0], { date: shiftDateKey(TODAY, -6), tokens: 7, calls: 1, success: 1, failure: 0 })
})

test('whenReady resolves after a completed backfill', async () => {
  const ledger = new TodayTokensLedger(join(tmpdir(), 'unused.json'), { readyTimeoutMs: 60000 })
  const ready = ledger.whenReady()
  ledger.beginBackfill()
  ledger.completeBackfill({
    ok: true,
    fromKey: TODAY,
    toKey: TODAY,
    days: { [TODAY]: { tokens: 3, success: 1, failure: 0 } },
    maxSeqBySession: {},
  })
  await ready
  await ledger.whenReady() // idempotent: already resolved
})

test('whenReady resolves on its safety timeout even when the backfill never completes', async (t) => {
  const ledger = new TodayTokensLedger(join(tmpdir(), 'unused.json'), { readyTimeoutMs: 50 })
  ledger.beginBackfill()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ready = ledger.whenReady()
  t.mock.timers.tick(100)
  await ready
})

test('dispose during a backfill settles the pending events, flushes and resolves ready', async (t) => {
  const file = tempFile(t)
  const ledger = new TodayTokensLedger(file, { debounceMs: 60000 })
  ledger.load()
  ledger.record(100, 2, 1)
  ledger.beginBackfill()
  ledger.recordLive('s', 1, 50, 1, 0)
  const ready = ledger.whenReady()
  ledger.dispose()
  await ready
  assert.deepEqual(ledger.todayTotals(TODAY), { tokens: 150, success: 3, failure: 1 })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).days[TODAY], { tokens: 150, success: 3, failure: 1 })
})

test('dispose clears the debounce timer and no further writes land on disk', async (t) => {
  const file = tempFile(t)
  const ledger = new TodayTokensLedger(file, { debounceMs: 1000 })
  ledger.load()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  ledger.record(11, 1, 0)
  ledger.dispose()
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).days[TODAY].tokens, 11)
  ledger.record(999, 1, 0) // after dispose: in memory only, nothing is written
  t.mock.timers.tick(5000)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).days[TODAY].tokens, 11)
})
