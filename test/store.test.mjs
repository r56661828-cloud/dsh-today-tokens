import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TodayTokensLedger } from '../host/store.js'
import {
  localDateKey,
  shiftDateKey,
  recentWindowKeys,
  SYNTHETIC_SESSION_ID,
  emptyLedger,
} from '../host/ledger.js'

const NOW = new Date()
const TODAY = localDateKey(NOW)
const day = (delta) => shiftDateKey(TODAY, delta)
const dayAt = (delta, h = 12) => {
  const [y, m, d] = day(delta).split('-').map(Number)
  return new Date(y, m - 1, d, h)
}

function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-today-tokens-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeLedger(file, value) {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}

/** A store loaded from an empty valid v5 file (initialized incremental). */
function initializedStore(t, options = {}) {
  const dir = tempHome(t)
  const file = join(dir, 'dsh-today-tokens', 'ledger.json')
  writeLedger(file, { version: 5, sessions: {} })
  const ledger = new TodayTokensLedger(file, options)
  ledger.load()
  return { ledger, file, dir }
}

test('record → flush → reload keeps the today value in v5 partitions', async (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'dsh-today-tokens', 'ledger.json')
  writeLedger(file, { version: 5, sessions: {} })
  const first = new TodayTokensLedger(file)
  first.load()
  first.record(100)
  first.record(23)
  await first.flush()
  assert.equal(first.today(), 123)
  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(onDisk.version, 5)
  assert.equal(onDisk.days, undefined)
  assert.deepEqual(onDisk.sessions[SYNTHETIC_SESSION_ID].days[TODAY], {
    tokens: 123, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0,
  })

  const second = new TodayTokensLedger(file)
  second.load()
  assert.equal(second.today(), 123)
  assert.equal(second.isInitialized(), true)
  assert.equal(second.mode, 'incremental')
})

test('a different calendar day does not surface old values', async (t) => {
  const { ledger, file } = initializedStore(t)
  ledger.record(100, 0, 0, dayAt(-1))
  ledger.record(7, 0, 0, dayAt(0, 1))
  await ledger.flush()

  const reloaded = new TodayTokensLedger(file)
  reloaded.load()
  assert.equal(reloaded.today(), 7)
  assert.equal(reloaded.today(day(-1)), 100)
  assert.equal(reloaded.today(day(1)), 0)
  assert.equal(reloaded.today(localDateKey(NOW)), 7)
})

test('a missing file loads as uninitialized fresh; corrupt text warns and stays uninitialized', (t) => {
  const dir = tempHome(t)
  const missing = join(dir, 'missing', 'ledger.json')
  const fresh = new TodayTokensLedger(missing)
  fresh.load()
  assert.equal(fresh.isInitialized(), false)
  assert.equal(fresh.mode, 'fresh')
  assert.deepEqual(fresh.snapshot(), emptyLedger())

  const file = join(dir, 'ledger.json')
  writeFileSync(file, '{ this is not json')
  const warnings = []
  const originalWarn = console.warn
  console.warn = (...parts) => warnings.push(parts)
  try {
    const repaired = new TodayTokensLedger(file)
    repaired.load()
    assert.equal(repaired.isInitialized(), false)
    assert.equal(repaired.mode, 'fresh')
    assert.deepEqual(repaired.snapshot(), emptyLedger())
  } finally {
    console.warn = originalWarn
  }
  assert.ok(warnings.some((parts) => parts[0] === '[dsh-today-tokens]'))
})

test('a valid v5 file loads sanitized and immediately initialized without rebuilding', (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'ledger.json')
  const updatedAt = dayAt(0, 10).getTime()
  writeLedger(file, {
    version: 5,
    days: { [TODAY]: { tokens: 9999, success: 9, failure: 9 } }, // ignored derived field
    sessions: {
      s1: {
        updatedAt,
        maxSeq: 4,
        days: {
          [TODAY]: { tokens: 11, success: 2, failure: 1 },
          [day(-7)]: { tokens: 500, success: 1, failure: 0 },
          '2026-02-30': { tokens: 700, success: 1, failure: 0 },
        },
      },
      old: { updatedAt: dayAt(-20).getTime(), maxSeq: 1, days: { [day(-20)]: { tokens: 3, success: 1, failure: 0 } } },
    },
  })
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  assert.equal(ledger.isInitialized(), true)
  assert.equal(ledger.mode, 'incremental')
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 11, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1,
  })
  assert.equal(ledger.today(day(-7)), 0)
  assert.deepEqual(Object.keys(ledger.snapshot().sessions), ['s1'])
})

test('a legacy v3 file migrates to legacyDays and is immediately servable', async (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'ledger.json')
  writeLedger(file, {
    version: 3,
    days: { [TODAY]: { tokens: 120, success: 3, failure: 1 }, [day(-1)]: { tokens: 50, calls: 4 } },
  })
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  assert.equal(ledger.isInitialized(), true)
  assert.equal(ledger.mode, 'legacy')
  assert.deepEqual(ledger.snapshot().legacyDays[TODAY], {
    tokens: 120, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 1,
  })
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 120, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 1,
  })
  await ledger.flush()
  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(onDisk.version, 5)
  assert.equal(onDisk.legacyDays[TODAY].tokens, 120)
})

test('flush writes are debounced and the file only changes after the window', (t) => {
  const { ledger, file } = initializedStore(t, { debounceMs: 2000 })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  ledger.record(10)
  t.mock.timers.tick(1500)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).sessions, {})
  t.mock.timers.tick(700)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).sessions[SYNTHETIC_SESSION_ID].days[TODAY].tokens, 10)
})

test('dispose flushes pending writes immediately, clears timers and is idempotent', (t) => {
  const { ledger, file } = initializedStore(t, { debounceMs: 60000 })
  ledger.record(11)
  ledger.dispose()
  assert.equal(existsSync(file), true)
  const first = readFileSync(file, 'utf8')
  assert.equal(JSON.parse(first).sessions[SYNTHETIC_SESSION_ID].days[TODAY].tokens, 11)
  assert.doesNotThrow(() => ledger.dispose())
  assert.equal(readFileSync(file, 'utf8'), first)
  ledger.record(999)
  ledger.dispose()
  assert.equal(readFileSync(file, 'utf8'), first)
})

test('flush leaves no temporary files behind', async (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'dsh-today-tokens', 'ledger.json')
  writeLedger(file, { version: 5, sessions: {} })
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  ledger.record(3)
  await ledger.flush()
  ledger.record(4)
  await ledger.flush()
  assert.deepEqual(readdirSync(join(dir, 'dsh-today-tokens')), ['ledger.json'])
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).sessions[SYNTHETIC_SESSION_ID].days[TODAY].tokens, 7)
})

test('load keeps only the 7 real days ending today and record prunes relative to today', (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'ledger.json')
  const sessions = {}
  for (const delta of [-7, -6, -1, 0, 1]) {
    sessions[`s${delta}`] = {
      updatedAt: dayAt(delta).getTime(),
      maxSeq: 1,
      days: { [day(delta)]: { tokens: Math.abs(delta) + 1, success: 1, failure: 0 } },
    }
  }
  sessions.invalid = { updatedAt: null, maxSeq: 1, days: { '2026-02-30': { tokens: 9, success: 1, failure: 0 } } }
  writeLedger(file, { version: 5, sessions })
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  assert.deepEqual(Object.keys(ledger.snapshot().days).sort(), [day(-6), day(-1), day(0)].sort())
  assert.equal(ledger.today(day(-7)), 0)
  assert.equal(ledger.today(day(1)), 0)
  // a live event outside the window is dropped, and invalid days never enter
  ledger.record(50, 1, 0, dayAt(-7))
  ledger.record(60, 1, 0, dayAt(1))
  assert.equal(ledger.today(day(-7)), 0)
  assert.equal(ledger.today(day(1)), 0)
  assert.equal(ledger.today(day(-6)), 7)
  assert.equal(ledger.today(), 1)
})

test('recent returns the 7-day window ending today, oldest first, zero-filled', (t) => {
  const { ledger } = initializedStore(t)
  ledger.record(100, 3, 1, dayAt(-6))
  ledger.record(50, 2, 0, dayAt(0))
  const recent = ledger.recent()
  assert.equal(recent.length, 7)
  assert.deepEqual(recent.map((row) => row.date), recentWindowKeys(TODAY))
  assert.deepEqual(recent[0], {
    date: day(-6), tokens: 100, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 4, success: 3, failure: 1,
  })
  for (let index = 1; index < 6; index += 1) {
    assert.deepEqual(recent[index], {
      date: day(index - 6), tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 0, success: 0, failure: 0,
    })
  }
  assert.deepEqual(recent[6], {
    date: TODAY, tokens: 50, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 2, success: 2, failure: 0,
  })
})

test('snapshotToday calls the clock once and keeps date, top-level and days[6] consistent', (t) => {
  const moment = new Date(2026, 11, 15, 12, 0, 0)
  const otherDay = new Date(2026, 11, 16, 0, 0, 1)
  const dir = tempHome(t)
  const file = join(dir, 'ledger.json')
  writeLedger(file, {
    version: 5,
    sessions: {
      s: {
        updatedAt: moment.getTime(),
        maxSeq: 2,
        days: { '2026-12-15': { tokens: 42, success: 2, failure: 1 }, '2026-12-10': { tokens: 5, success: 1, failure: 0 } },
      },
    },
  })
  const ledger = new TodayTokensLedger(file, { clock: () => moment })
  ledger.load()
  let calls = 0
  ledger.clock = () => {
    calls += 1
    return calls === 1 ? moment : otherDay
  }
  const snapshot = ledger.snapshotToday()
  assert.equal(calls, 1)
  assert.equal(snapshot.date, '2026-12-15')
  assert.deepEqual(
    {
      tokens: snapshot.tokens, inputTokens: snapshot.inputTokens, cacheReadTokens: snapshot.cacheReadTokens,
      cacheWriteTokens: snapshot.cacheWriteTokens, outputTokens: snapshot.outputTokens,
      calls: snapshot.calls, success: snapshot.success, failure: snapshot.failure,
    },
    {
      tokens: 42, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0,
      calls: 3, success: 2, failure: 1,
    },
  )
  assert.equal(snapshot.days.length, 7)
  assert.equal(snapshot.days[0].date, '2026-12-09')
  assert.equal(snapshot.days[5].date, '2026-12-14')
  assert.equal(snapshot.days[5].tokens, 0)
  assert.deepEqual(snapshot.days[6], {
    date: '2026-12-15', tokens: 42, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 3, success: 2, failure: 1,
  })
})

test('the retention window follows the clock across midnight for sessions and aggregates', (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'ledger.json')
  let current = new Date(2026, 11, 15, 12, 0, 0)
  writeLedger(file, {
    version: 5,
    sessions: {
      s: {
        updatedAt: current.getTime(),
        maxSeq: 4,
        days: {
          '2026-12-09': { tokens: 1, success: 1, failure: 0 },
          '2026-12-15': { tokens: 2, success: 1, failure: 0 },
        },
      },
    },
  })
  const ledger = new TodayTokensLedger(file, { clock: () => current })
  ledger.load()
  assert.deepEqual(Object.keys(ledger.snapshot().days).sort(), ['2026-12-09', '2026-12-15'])
  current = new Date(2026, 11, 16, 12, 0, 0)
  const snapshot = ledger.snapshotToday()
  assert.equal(snapshot.date, '2026-12-16')
  assert.deepEqual(Object.keys(ledger.snapshot().days), ['2026-12-15'])
  assert.deepEqual(Object.keys(ledger.snapshot().sessions.s.days), ['2026-12-15'])
  assert.equal(ledger.today('2026-12-09'), 0)
  assert.equal(ledger.today('2026-12-15'), 2)
  assert.equal(snapshot.tokens, 0)
  assert.equal(snapshot.days.length, 7)
  assert.equal(snapshot.days[0].date, '2026-12-10')
  assert.equal(snapshot.days[5].date, '2026-12-15')
  assert.equal(snapshot.days[5].tokens, 2)
  assert.equal(snapshot.days[6].date, '2026-12-16')
  // moving on far enough drops the entry whose updatedAt and days are both
  // outside the window
  current = new Date(2026, 11, 25, 12, 0, 0)
  assert.deepEqual(ledger.snapshot(), { version: 5, sessions: {}, days: {} })
})

test('whenReady resolves immediately when initialized, and resolves the safety timeout without marking initialized', async (t) => {
  const { ledger } = initializedStore(t)
  let settled = false
  const ready = ledger.whenReady().then(() => { settled = true })
  await Promise.resolve()
  await ready
  assert.equal(settled, true)
  assert.equal(ledger.isInitialized(), true)

  const dir = tempHome(t)
  const fresh = new TodayTokensLedger(join(dir, 'missing.json'), { readyTimeoutMs: 20 })
  fresh.load()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const timed = fresh.whenReady()
  t.mock.timers.tick(20)
  await timed
  assert.equal(fresh.isInitialized(), false)
  assert.equal(fresh.mode, 'fresh')
  fresh.dispose()
})

test('whenReady resolves as soon as a fresh ledger is marked initialized', async (t) => {
  const dir = tempHome(t)
  const fresh = new TodayTokensLedger(join(dir, 'missing.json'), { readyTimeoutMs: 60000 })
  fresh.load()
  const ready = fresh.whenReady()
  fresh.markInitialized()
  await ready
  assert.equal(fresh.isInitialized(), true)
  fresh.dispose()
})

test('record ignores zero/negative/NaN amounts without scheduling a flush', (t) => {
  const { ledger, file } = initializedStore(t, { debounceMs: 1000 })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const before = readFileSync(file, 'utf8')
  ledger.record(0)
  ledger.record(-5)
  ledger.record(NaN)
  ledger.record(Infinity)
  t.mock.timers.tick(5000)
  assert.equal(readFileSync(file, 'utf8'), before)
  ledger.record(5)
  t.mock.timers.tick(1500)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).sessions[SYNTHETIC_SESSION_ID].days[TODAY].tokens, 5)
})

test('read and write failures only warn and never throw', async (t) => {
  const dir = tempHome(t)
  const warnings = []
  const originalWarn = console.warn
  console.warn = (...parts) => warnings.push(parts)
  try {
    const unreadable = new TodayTokensLedger(dir) // reading a directory fails with EISDIR
    assert.doesNotThrow(() => unreadable.load())
    assert.equal(unreadable.isInitialized(), false)
    assert.ok(warnings.length >= 1)
    // rename over the directory fails after the temp file is written
    const bad = new TodayTokensLedger(dir, { clock: () => new Date() })
    bad.load()
    await assert.doesNotReject(() => bad.flush())
    assert.ok(warnings.length >= 2)
  } finally {
    console.warn = originalWarn
  }
})

test('records queued while uninitialized are merged when fresh initialization finishes', async (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'ledger.json')
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  ledger.record(5, 1, 0)
  assert.equal(ledger.today(), 0) // queued, not visible
  await ledger.reconcileNow({ controller: undefined, query: undefined })
  assert.equal(ledger.isInitialized(), true)
  assert.equal(ledger.today(), 5)
})

test('record and recordLive carry token breakdown through flush, reload and pending merge', async (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'dsh-today-tokens', 'ledger.json')
  writeLedger(file, { version: 5, sessions: {} })
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  ledger.record(10, 1, 0, dayAt(0), { inputTokens: 6, cacheReadTokens: 4 })
  ledger.recordLive('s1', 1, 8, 1, 0, dayAt(0), { inputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 1, outputTokens: 2 })
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 18, inputTokens: 8, cacheReadTokens: 7, cacheWriteTokens: 1, outputTokens: 2, success: 2, failure: 0,
  })
  await ledger.flush()
  const onDisk = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(onDisk.version, 5)
  assert.deepEqual(onDisk.sessions[SYNTHETIC_SESSION_ID].days[TODAY], {
    tokens: 10, inputTokens: 6, cacheReadTokens: 4, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0,
  })
  assert.deepEqual(onDisk.sessions.s1.days[TODAY], {
    tokens: 8, inputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 1, outputTokens: 2, success: 1, failure: 0,
  })
  const reloaded = new TodayTokensLedger(file)
  reloaded.load()
  assert.equal(reloaded.mode, 'incremental')
  assert.deepEqual(reloaded.snapshotToday().days[6], {
    date: TODAY, tokens: 18, inputTokens: 8, cacheReadTokens: 7, cacheWriteTokens: 1, outputTokens: 2, calls: 2, success: 2, failure: 0,
  })
  const snap = reloaded.snapshotToday()
  assert.deepEqual(
    { inputTokens: snap.inputTokens, cacheReadTokens: snap.cacheReadTokens, cacheWriteTokens: snap.cacheWriteTokens, outputTokens: snap.outputTokens },
    { inputTokens: 8, cacheReadTokens: 7, cacheWriteTokens: 1, outputTokens: 2 },
  )
  reloaded.dispose()

  // queued live events keep their breakdown while the ledger is uninitialized
  const pendingFile = join(dir, 'pending', 'ledger.json')
  const pending = new TodayTokensLedger(pendingFile)
  pending.load()
  pending.recordLive('s2', 1, 12, 1, 0, dayAt(0), { inputTokens: 2, cacheReadTokens: 8, cacheWriteTokens: 0, outputTokens: 2 })
  assert.equal(pending.pending.length, 1)
  assert.deepEqual(
    { tokens: pending.pending[0].tokens, inputTokens: pending.pending[0].inputTokens, cacheReadTokens: pending.pending[0].cacheReadTokens, cacheWriteTokens: pending.pending[0].cacheWriteTokens, outputTokens: pending.pending[0].outputTokens },
    { tokens: 12, inputTokens: 2, cacheReadTokens: 8, cacheWriteTokens: 0, outputTokens: 2 },
  )
  pending.dispose()
  const afterPending = new TodayTokensLedger(pendingFile)
  afterPending.load()
  assert.deepEqual(afterPending.todayTotals(TODAY), {
    tokens: 12, inputTokens: 2, cacheReadTokens: 8, cacheWriteTokens: 0, outputTokens: 2, success: 1, failure: 0,
  })
  afterPending.dispose()
})

test('recordLive treats a breakdown-only event as non-empty and sanitizes invalid breakdown fields', async (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'dsh-today-tokens', 'ledger.json')
  writeLedger(file, { version: 5, sessions: {} })
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  ledger.recordLive('s', 1, 0, 0, 0, dayAt(0), {
    inputTokens: 3,
    cacheReadTokens: NaN,
    cacheWriteTokens: -1,
    outputTokens: '5',
  })
  assert.deepEqual(ledger.todayTotals(TODAY), {
    tokens: 3, inputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0,
  })
  // all-zero breakdown without tokens/success/failure is ignored
  ledger.recordLive('s', 2, 0, 0, 0, dayAt(0), { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 })
  assert.equal(ledger.todayTotals(TODAY).tokens, 3)
  assert.equal(ledger.snapshot().sessions.s.maxSeq, 1)
  await ledger.flush()
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(raw.sessions.s.days[TODAY], {
    tokens: 3, inputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0,
  })
  ledger.dispose()
})
