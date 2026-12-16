import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TodayTokensLedger } from '../host/store.js'
import { localDateKey } from '../host/ledger.js'

function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-today-tokens-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('record → flush → reload keeps the today value', async (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'dsh-today-tokens', 'ledger.json')
  const first = new TodayTokensLedger(file)
  first.load()
  first.record(100)
  first.record(23)
  await first.flush()
  assert.equal(first.today(), 123)

  const second = new TodayTokensLedger(file)
  second.load()
  assert.equal(second.today(), 123)
})

test('a different calendar day does not surface old values', async (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'dsh-today-tokens', 'ledger.json')
  const ledger = new TodayTokensLedger(file)
  ledger.load()
  ledger.record(100, 0, 0, new Date(2026, 11, 14, 23, 0))
  ledger.record(7, 0, 0, new Date(2026, 11, 15, 1, 0))
  await ledger.flush()

  const reloaded = new TodayTokensLedger(file)
  reloaded.load()
  assert.equal(reloaded.today('2026-12-15'), 7)
  assert.equal(reloaded.today('2026-12-16'), 0)
  // "today" uses the real local calendar day: only 2026-12-15 may surface.
  assert.equal(reloaded.today(localDateKey(new Date(2026, 11, 15, 12, 0))), 7)
})

test('a corrupted ledger file on disk does not throw and starts empty', async (t) => {
  const dir = tempHome(t)
  const subdir = join(dir, 'dsh-today-tokens')
  const file = join(subdir, 'ledger.json')
  const ledger = new TodayTokensLedger(file)
  ledger.load() // creates the directory lazily
  ledger.record(5)
  await ledger.flush()
  writeFileSync(file, '{ this is not json')

  const repaired = new TodayTokensLedger(file)
  repaired.load()
  assert.equal(repaired.today(), 0)
  assert.deepEqual(repaired.snapshot(), { version: 3, days: {} })
})

test('flush writes are debounced and the file only appears after the window', async (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'dsh-today-tokens', 'ledger.json')
  const ledger = new TodayTokensLedger(file, { debounceMs: 2000 })
  ledger.load()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  ledger.record(10)
  t.mock.timers.tick(1500)
  assert.equal(existsSync(file), false)
  t.mock.timers.tick(700)
  assert.equal(existsSync(file), true)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).days[localDateKey()].tokens, 10)
})

test('dispose flushes pending writes immediately', async (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'dsh-today-tokens', 'ledger.json')
  const ledger = new TodayTokensLedger(file, { debounceMs: 60000 })
  ledger.load()
  ledger.record(11)
  ledger.dispose()
  assert.equal(existsSync(file), true)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).days[localDateKey()].tokens, 11)
})

test('flush leaves no temporary files behind', async (t) => {
  const dir = tempHome(t)
  const subdir = join(dir, 'dsh-today-tokens')
  const ledger = new TodayTokensLedger(join(subdir, 'ledger.json'))
  ledger.load()
  ledger.record(3)
  await ledger.flush()
  ledger.record(4)
  await ledger.flush()
  assert.deepEqual(readdirSync(subdir), ['ledger.json'])
  assert.equal(JSON.parse(readFileSync(join(subdir, 'ledger.json'), 'utf8')).days[localDateKey()].tokens, 7)
})

test('record prunes the ledger to the 8 most recent days', async (t) => {
  const dir = tempHome(t)
  const ledger = new TodayTokensLedger(join(dir, 'ledger.json'))
  ledger.load()
  ledger.record(1, 0, 0, new Date(2026, 11, 10))
  ledger.record(2, 0, 0, new Date(2026, 11, 11))
  ledger.record(3, 0, 0, new Date(2026, 11, 12))
  assert.deepEqual(Object.keys(ledger.snapshot().days).sort(), ['2026-12-10', '2026-12-11', '2026-12-12'])
  assert.equal(ledger.today('2026-12-12'), 3)
})

test('recent returns the 7-day window ending today, oldest first, zero-filled', (t) => {
  const dir = tempHome(t)
  const ledger = new TodayTokensLedger(join(dir, 'ledger.json'))
  ledger.load()
  const now = new Date()
  const dayAt = (delta) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + delta, 12)
  ledger.record(100, 3, 1, dayAt(-6))
  ledger.record(50, 2, 0, dayAt(0))
  const recent = ledger.recent(7)
  assert.equal(recent.length, 7)
  assert.deepEqual(recent[0], { date: localDateKey(dayAt(-6)), tokens: 100, calls: 4, success: 3, failure: 1 })
  for (let index = 1; index < 6; index += 1) {
    assert.deepEqual(recent[index], { date: localDateKey(dayAt(index - 6)), tokens: 0, calls: 0, success: 0, failure: 0 })
  }
  assert.deepEqual(recent[6], { date: localDateKey(dayAt(0)), tokens: 50, calls: 2, success: 2, failure: 0 })
})

test('record ignores zero and negative token counts without scheduling a flush', async (t) => {
  const dir = tempHome(t)
  const file = join(dir, 'dsh-today-tokens', 'ledger.json')
  const ledger = new TodayTokensLedger(file, { debounceMs: 1000 })
  ledger.load()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  ledger.record(0)
  ledger.record(-5)
  ledger.record(NaN)
  t.mock.timers.tick(5000)
  assert.equal(existsSync(file), false) // no debounced flush for empty usage
  ledger.record(5)
  t.mock.timers.tick(1500)
  assert.equal(existsSync(file), true)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).days[localDateKey()].tokens, 5)
})
