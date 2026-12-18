import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  LEDGER_VERSION,
  RECENT_DAYS,
  SYNTHETIC_SESSION_ID,
  localDateKey,
  isDayKey,
  shiftDateKey,
  recentWindowKeys,
  windowBounds,
  isInWindow,
  usageTokens,
  usageBreakdown,
  eventTotals,
  emptyLedger,
  emptyDay,
  aggregateDays,
  sanitizeLedger,
  parseLedgerValue,
  parseLedgerDocument,
  serializeLedger,
  deserializeLedger,
  replaceSessionPartition,
  updateSessionMeta,
  applyLiveUsage,
  applyPendingEvents,
  adoptSessionMap,
  todayTokens,
  todayTotals,
  recentDays,
} from '../host/ledger.js'

const NOW = new Date()
const TODAY = localDateKey(NOW)
const day = (delta) => shiftDateKey(TODAY, delta)

test('usageTokens sums input + output + cacheRead + cacheWrite', () => {
  assert.equal(usageTokens({ inputTokens: 10, outputTokens: 4, cacheReadTokens: 3, cacheWriteTokens: 2 }), 19)
})

test('usageTokens treats missing cache fields as 0', () => {
  assert.equal(usageTokens({ inputTokens: 10, outputTokens: 4 }), 14)
  assert.equal(usageTokens({}), 0)
  assert.equal(usageTokens(null), 0)
  assert.equal(usageTokens(undefined), 0)
})

test('usageTokens does not add reasoningTokens again', () => {
  assert.equal(usageTokens({ inputTokens: 10, outputTokens: 5, reasoningTokens: 999 }), 15)
})

test('usageTokens ignores non-finite and negative fields', () => {
  assert.equal(usageTokens({ inputTokens: NaN, outputTokens: Infinity, cacheReadTokens: -5, cacheWriteTokens: '7' }), 0)
  assert.equal(usageTokens({ inputTokens: 10, outputTokens: -3, cacheReadTokens: 2.5 }), 12.5)
})

test('localDateKey renders the local calendar day as YYYY-MM-DD', () => {
  assert.equal(localDateKey(new Date(2026, 11, 15, 1, 30)), '2026-12-15')
  assert.equal(localDateKey(new Date(2026, 0, 5, 23, 59)), '2026-01-05')
  assert.equal(localDateKey(new Date(2026, 11, 15, 0, 0, 0, 0)), '2026-12-15')
})

test('LEDGER_VERSION is 5 and the display window is 7 days', () => {
  assert.equal(LEDGER_VERSION, 5)
  assert.equal(RECENT_DAYS, 7)
  assert.deepEqual(recentWindowKeys('2026-12-15'), [
    '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15',
  ])
})

test('isDayKey validates real calendar dates, not just the regex', () => {
  for (const good of ['2026-12-15', '2024-02-29', '2026-01-01', '2026-12-31']) {
    assert.equal(isDayKey(good), true, good)
  }
  for (const bad of [
    undefined, null, '', '2026-12-1', '2026-2-15', '15-12-2026',
    '2026-02-30', '2026-02-29', '2024-02-30', '2026-13-01', '2026-00-10',
    '9999-99-99', 'not-a-date', 42,
  ]) {
    assert.equal(isDayKey(bad), false, String(bad))
  }
})

test('shiftDateKey moves whole calendar days across months, years and leap days', () => {
  assert.equal(shiftDateKey('2026-12-15', 0), '2026-12-15')
  assert.equal(shiftDateKey('2026-12-15', 1), '2026-12-16')
  assert.equal(shiftDateKey('2026-12-15', -6), '2026-12-09')
  assert.equal(shiftDateKey('2026-12-01', -1), '2026-11-30')
  assert.equal(shiftDateKey('2026-12-31', 1), '2027-01-01')
  assert.equal(shiftDateKey('2026-01-01', -1), '2025-12-31')
  assert.equal(shiftDateKey('2024-02-28', 1), '2024-02-29')
  assert.equal(shiftDateKey('2024-02-29', 1), '2024-03-01')
  assert.equal(shiftDateKey('2026-02-28', 1), '2026-03-01')
  assert.equal(shiftDateKey('2026-03-08', 1), '2026-03-09')
  assert.equal(shiftDateKey('2026-11-01', 1), '2026-11-02')
})

test('shiftDateKey rejects unreal keys and bad deltas', () => {
  for (const bad of [undefined, null, '', '2026-12-1', '2026-2-15', '15-12-2026', '2026-02-30', '2026-13-01', 'not-a-date', 42]) {
    assert.equal(shiftDateKey(bad, 1), null)
  }
  for (const badDelta of [undefined, null, NaN, Infinity, '1', 1.5]) {
    assert.equal(shiftDateKey('2026-12-15', badDelta), null)
  }
})

test('isInWindow accepts only the 7 real days ending today', () => {
  const today = '2026-12-15'
  assert.equal(isInWindow('2026-12-09', today), true)
  assert.equal(isInWindow('2026-12-15', today), true)
  assert.equal(isInWindow('2026-12-08', today), false)
  assert.equal(isInWindow('2026-12-16', today), false)
  assert.equal(isInWindow('2026-02-30', today), false)
})

test('window bounds and extreme year edges behave consistently', () => {
  const today = '2026-12-15'
  assert.deepEqual(windowBounds(today), { fromKey: '2026-12-09', toKey: today })
  assert.equal(windowBounds('2026-02-30'), null)
  assert.equal(windowBounds('not-a-day'), null)
  assert.equal(isInWindow(day(-6), TODAY), true)
  assert.equal(isInWindow(day(-7), TODAY), false)
  assert.equal(isInWindow(day(1), TODAY), false)
  assert.equal(isInWindow(TODAY, 'not-a-day'), false)
  assert.equal(isInWindow(`${TODAY}\n`, TODAY), false)
  assert.deepEqual(recentWindowKeys('not-a-day'), [])
  assert.equal(isInWindow('0000-01-01', '0000-01-07'), true)
  assert.equal(isInWindow('0000-01-07', '0000-01-07'), true)
  assert.equal(isInWindow('0000-01-08', '0000-01-07'), false)
  assert.equal(shiftDateKey('0000-01-01', -1), null)
  assert.equal(shiftDateKey('9999-12-31', 1), null)
  assert.equal(shiftDateKey('9999-12-31', 1e15), null)
})

test('emptyLedger is v5 with no sessions and empty derived days', () => {
  assert.deepEqual(emptyLedger(), { version: 5, sessions: {}, days: {} })
  assert.deepEqual(emptyDay(), { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 })
})

test('recentDays returns count rows oldest → newest, missing days zero-filled', () => {
  const ledger = {
    version: 5,
    days: {
      '2026-12-15': { tokens: 100, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 1 },
      '2026-12-12': { tokens: 50, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 },
    },
  }
  assert.deepEqual(recentDays(ledger, '2026-12-15'), [
    { date: '2026-12-09', tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 0, success: 0, failure: 0 },
    { date: '2026-12-10', tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 0, success: 0, failure: 0 },
    { date: '2026-12-11', tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 0, success: 0, failure: 0 },
    { date: '2026-12-12', tokens: 50, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 2, success: 2, failure: 0 },
    { date: '2026-12-13', tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 0, success: 0, failure: 0 },
    { date: '2026-12-14', tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 0, success: 0, failure: 0 },
    { date: '2026-12-15', tokens: 100, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 4, success: 3, failure: 1 },
  ])
})

test('recentDays honors count and tolerates garbage input', () => {
  const ledger = { version: 5, days: { '2026-12-15': { tokens: 7, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } } }
  assert.deepEqual(recentDays(ledger, '2026-12-15', 2), [
    { date: '2026-12-14', tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 0, success: 0, failure: 0 },
    { date: '2026-12-15', tokens: 7, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 1, success: 1, failure: 0 },
  ])
  assert.equal(recentDays(ledger, '2026-12-15', 0).length, 7)
  assert.equal(recentDays(ledger, '2026-12-15', 'x').length, 7)
  assert.equal(recentDays(null, '2026-12-15').length, 7)
  const broken = recentDays(ledger, 'nope', 3)
  assert.equal(broken.length, 3)
  for (const row of broken) {
    assert.equal(row.date, null)
    assert.equal(row.tokens, 0)
  }
})

test('eventTotals: assistant/message is a success, usage optional (tokens 0)', () => {
  assert.deepEqual(eventTotals('assistant/message', { usage: { inputTokens: 10, outputTokens: 4 } }), { tokens: 14, inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 4, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('assistant/message', { usage: { inputTokens: 0 } }), { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('assistant/message', {}), { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('assistant/message', undefined), { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('assistant/message', { usage: 'garbage' }), { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
})

test('eventTotals: assistant/attempt is one failure; retry events ignored', () => {
  assert.deepEqual(eventTotals('assistant/attempt', { attempt: 'x' }), { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1 })
  assert.equal(eventTotals('llm/retry', { usage: { inputTokens: 50 } }), null)
  assert.equal(eventTotals('llm/retry-started', {}), null)
})

test('eventTotals: compaction summaries and end errors', () => {
  assert.deepEqual(eventTotals('compaction/summary', { llmStreamCall: true }), { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('compaction/summary', { usage: { inputTokens: 100 } }), { tokens: 100, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('compaction/summary', { llmStreamCall: true, usage: { inputTokens: 50 } }), { tokens: 50, inputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.equal(eventTotals('compaction/summary', {}), null)
  assert.equal(eventTotals('compaction/summary', { llmStreamCall: false, usage: 'garbage' }), null)
  assert.deepEqual(eventTotals('compaction/end', { error: 'boom' }), { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1 })
  assert.equal(eventTotals('compaction/end', { error: '' }), null)
  assert.equal(eventTotals('compaction/end', { error: 123 }), null)
  assert.equal(eventTotals('compaction/end', {}), null)
})

test('eventTotals: title request is one success; hostile input returns null', () => {
  assert.deepEqual(eventTotals('session/title-llm-request', { title: 'x' }), { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  for (const bad of [null, undefined, 'made/up-type']) {
    assert.equal(eventTotals(bad, { usage: { inputTokens: 9 } }), null)
  }
})

test('sanitizeLedger rebuilds the v5 aggregate from sessions and ignores persisted days', () => {
  const input = {
    version: 5,
    days: { [TODAY]: { tokens: 99999, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 99, failure: 99 } },
    sessions: {
      s1: {
        updatedAt: NOW.getTime(),
        maxSeq: 5,
        days: {
          [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
          [day(-1)]: { tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1 },
        },
      },
      s2: {
        updatedAt: null,
        maxSeq: null,
        days: { [TODAY]: { tokens: 3, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
      },
    },
  }
  const ledger = sanitizeLedger(input, TODAY)
  assert.equal(ledger.version, 5)
  assert.equal(ledger.legacyDays, undefined)
  assert.deepEqual(ledger.days[TODAY], { tokens: 13, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 })
  assert.deepEqual(ledger.days[day(-1)], { tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1 })
  assert.deepEqual(ledger.sessions.s1.days[TODAY], { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
})

test('v5 sanitization drops out-of-window, future, impossible days and cleans session entries', () => {
  const now = new Date(`${TODAY}T12:00:00`).getTime()
  const old = new Date(`${day(-20)}T12:00:00`).getTime()
  const input = {
    version: 5,
    sessions: {
      keep: {
        updatedAt: old,
        maxSeq: 2,
        days: {
          [day(-6)]: { tokens: 1, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
          [day(1)]: { tokens: 50, inputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
          [day(-7)]: { tokens: 60, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
          '2026-02-30': { tokens: 70, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
          '9999-99-99': { tokens: 80, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
        },
      },
      'keep-meta-only': { updatedAt: now, maxSeq: 7, days: { [day(-20)]: { tokens: 4, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } } },
      drop: { updatedAt: old, maxSeq: 1, days: { [day(-9)]: { tokens: 3, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } } },
      'drop-no-days': { updatedAt: null, maxSeq: 1, days: {} },
      'bad-entry': 'nope',
    },
  }
  const ledger = sanitizeLedger(input, TODAY)
  assert.deepEqual(Object.keys(ledger.sessions).sort(), ['keep', 'keep-meta-only'])
  assert.deepEqual(Object.keys(ledger.sessions.keep.days), [day(-6)])
  assert.deepEqual(ledger.sessions['keep-meta-only'].days, {})
  assert.equal(ledger.sessions['keep-meta-only'].updatedAt, now)
  assert.equal(ledger.sessions['keep-meta-only'].maxSeq, 7)
  assert.deepEqual(ledger.days, { [day(-6)]: { tokens: 1, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } })
})

test('v5 parse mode is legacy when legacyDays survives and v5 otherwise', () => {
  const withLegacy = parseLedgerValue({
    version: 5,
    sessions: { s: { updatedAt: null, maxSeq: 3, days: { [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } } } },
    legacyDays: { [TODAY]: { tokens: 20, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1 }, [day(1)]: { tokens: 999, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  }, TODAY)
  assert.equal(withLegacy.mode, 'legacy')
  assert.deepEqual(withLegacy.ledger.days[TODAY], { tokens: 30, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 1 })
  assert.equal(withLegacy.ledger.days[day(1)], undefined)
  assert.deepEqual(withLegacy.ledger.legacyDays, { [TODAY]: { tokens: 20, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1 } })

  const prunedLegacy = parseLedgerValue({
    version: 5,
    sessions: {},
    legacyDays: { [day(-20)]: { tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  }, TODAY)
  assert.equal(prunedLegacy.mode, 'v5')
  assert.equal(prunedLegacy.ledger.legacyDays, undefined)
  assert.deepEqual(prunedLegacy.ledger.days, {})
})

test('corrupt v5 documents report corrupt and sanitize to empty', () => {
  for (const bad of [
    'not json',
    '',
    'null',
    '[]',
    '{"version":4}',
    '{"version":4,"sessions":[]}',
    '{"version":4,"sessions":{},"legacyDays":[]}',
    '{"version":9,"sessions":{}}',
    '{"version":1,"days":"no"}',
  ]) {
    assert.equal(parseLedgerDocument(bad, TODAY).mode, 'corrupt', bad)
    assert.deepEqual(parseLedgerDocument(bad, TODAY).ledger, emptyLedger())
  }
  for (const garbage of [null, undefined, 42, 'x', [], { days: 'no' }, { days: [1, 2] }]) {
    assert.deepEqual(sanitizeLedger(garbage, TODAY), emptyLedger())
  }
})

test('v1 numeric days migrate into legacyDays as tokens with zero calls', () => {
  const parsed = parseLedgerValue({
    version: 1,
    days: { [TODAY]: 10, [day(-1)]: 'oops', [day(-2)]: -3, [day(-3)]: 1.5, [day(-20)]: 9, [day(1)]: 4 },
  }, TODAY)
  assert.equal(parsed.mode, 'legacy')
  assert.equal(parsed.ledger.version, 5)
  assert.deepEqual(parsed.ledger.sessions, {})
  assert.deepEqual(parsed.ledger.legacyDays, {
    [day(-3)]: { tokens: 1.5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 },
    [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 },
  })
  assert.deepEqual(parsed.ledger.days, parsed.ledger.legacyDays)
})

test('v2 {tokens, calls} days migrate calls to successes with zero failures', () => {
  const parsed = parseLedgerValue({
    version: 2,
    days: {
      [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 3 },
      [day(-1)]: { tokens: 'x', calls: NaN },
    },
  }, TODAY)
  assert.equal(parsed.mode, 'legacy')
  assert.deepEqual(parsed.ledger.legacyDays, {
    [day(-1)]: { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 },
    [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 0 },
  })
})

test('v3 object days sanitize per field and drop garbage days', () => {
  const parsed = parseLedgerValue({
    version: 3,
    days: {
      [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 1 },
      [day(-1)]: { tokens: 'x', success: NaN, failure: -1 },
      [day(-2)]: 'nope',
      [day(-3)]: [1, 2],
      [day(-4)]: null,
    },
  }, TODAY)
  assert.equal(parsed.mode, 'legacy')
  assert.deepEqual(parsed.ledger.legacyDays, {
    [day(-1)]: { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 },
    [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 1 },
  })
})

test('a version-without-days old document migrates; missing window data still needs rebuild', () => {
  const parsed = parseLedgerDocument(JSON.stringify({ days: { [TODAY]: 7 } }), TODAY)
  assert.equal(parsed.mode, 'legacy')
  assert.deepEqual(parsed.ledger.legacyDays, { [TODAY]: { tokens: 7, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 } })
  assert.deepEqual(deserializeLedger(JSON.stringify({ days: { [TODAY]: 7 } }), TODAY), parsed.ledger)
})

test('serializeLedger writes only v5 fields, excludes derived days, and includes legacyDays only when present', () => {
  const clean = parseLedgerValue({
    version: 5,
    sessions: { s: { updatedAt: null, maxSeq: 1, days: { [TODAY]: { tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } } } },
  }, TODAY).ledger
  const raw = JSON.parse(serializeLedger(clean))
  assert.deepEqual(Object.keys(raw).sort(), ['sessions', 'version'])
  assert.equal(raw.version, 5)
  assert.equal(raw.days, undefined)
  assert.deepEqual(deserializeLedger(serializeLedger(clean), TODAY), clean)

  const legacy = parseLedgerValue({ version: 3, days: { [TODAY]: { tokens: 8, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 } } }, TODAY).ledger
  const rawLegacy = JSON.parse(serializeLedger(legacy))
  assert.deepEqual(Object.keys(rawLegacy).sort(), ['legacyDays', 'sessions', 'version'])
  assert.deepEqual(deserializeLedger(serializeLedger(legacy), TODAY), legacy)
})

test('aggregateDays equals the sum of legacyDays and every session partition', () => {
  const sessions = {
    a: { updatedAt: null, maxSeq: 1, days: { [TODAY]: { tokens: 1, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 }, [day(-1)]: { tokens: 2, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1 } } },
    b: { updatedAt: null, maxSeq: 2, days: { [TODAY]: { tokens: 3, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 } } },
  }
  const legacy = { [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 }, [day(-2)]: { tokens: 4, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 1 } }
  assert.deepEqual(aggregateDays(sessions, legacy, TODAY), {
    [day(-2)]: { tokens: 4, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 1 },
    [day(-1)]: { tokens: 2, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1 },
    [TODAY]: { tokens: 14, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 0 },
  })
})

test('replaceSessionPartition subtracts the old partition and adds the new one', () => {
  let ledger = emptyLedger()
  ledger = replaceSessionPartition(ledger, 'a', {
    updatedAt: 100,
    maxSeq: 2,
    days: { [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 }, [day(-1)]: { tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1 } },
  }, TODAY)
  ledger = replaceSessionPartition(ledger, 'b', {
    updatedAt: 200,
    maxSeq: 1,
    days: { [TODAY]: { tokens: 4, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  }, TODAY)
  ledger = replaceSessionPartition(ledger, 'a', {
    updatedAt: 300,
    maxSeq: 5,
    days: { [TODAY]: { tokens: 20, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1 } },
  }, TODAY)
  assert.deepEqual(ledger.days[TODAY], { tokens: 24, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 1 })
  assert.equal(ledger.days[day(-1)], undefined)
  assert.deepEqual(ledger.sessions.a, {
    updatedAt: 300,
    maxSeq: 5,
    days: { [TODAY]: { tokens: 20, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1 } },
  })
  assert.deepEqual(ledger.days, aggregateDays(ledger.sessions, ledger.legacyDays, TODAY))
})

test('replaceSessionPartition removes a partition and keeps legacy/other contributions', () => {
  const withLegacy = parseLedgerValue({
    version: 5,
    sessions: { a: { updatedAt: null, maxSeq: 1, days: { [TODAY]: { tokens: 2, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } } } },
    legacyDays: { [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  }, TODAY).ledger
  const removed = replaceSessionPartition(withLegacy, 'a', null, TODAY)
  assert.deepEqual(removed.sessions, {})
  assert.deepEqual(removed.days[TODAY], { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 })
  assert.deepEqual(removed.legacyDays, { [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } })
})

test('updateSessionMeta changes only updatedAt/maxSeq and returns the same ledger when unchanged', () => {
  const ledger = replaceSessionPartition(emptyLedger(), 'a', {
    updatedAt: 10,
    maxSeq: 1,
    days: { [TODAY]: { tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  }, TODAY)
  const next = updateSessionMeta(ledger, 'a', { updatedAt: 20, maxSeq: 8 })
  assert.deepEqual(next.sessions.a, {
    updatedAt: 20,
    maxSeq: 8,
    days: { [TODAY]: { tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  })
  assert.equal(next.days, ledger.days)
  assert.equal(updateSessionMeta(next, 'a', { updatedAt: 20, maxSeq: 8 }), next)
  assert.equal(updateSessionMeta(next, 'missing', { updatedAt: 1, maxSeq: 1 }), next)
})

test('applyLiveUsage creates a session partition, updates aggregate and advances maxSeq', () => {
  const at = new Date(`${TODAY}T09:00:00`)
  let ledger = emptyLedger()
  ledger = applyLiveUsage(ledger, { sessionId: 's1', seq: 2, tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, TODAY)
  assert.deepEqual(ledger.sessions.s1, {
    updatedAt: null,
    maxSeq: 2,
    days: { [TODAY]: { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  })
  ledger = applyLiveUsage(ledger, { sessionId: 's1', seq: 1, tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1, at }, TODAY)
  assert.equal(ledger.sessions.s1.maxSeq, 2) // never moves backwards
  ledger = applyLiveUsage(ledger, { sessionId: 's1', seq: 7, tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, TODAY)
  assert.equal(ledger.sessions.s1.maxSeq, 7)
  ledger = applyLiveUsage(ledger, { sessionId: 's1', seq: null, tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, TODAY)
  assert.equal(ledger.sessions.s1.maxSeq, 7)
  assert.deepEqual(ledger.days[TODAY], { tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 1 })
  assert.deepEqual(ledger.days, aggregateDays(ledger.sessions, ledger.legacyDays, TODAY))
})

test('applyLiveUsage uses the synthetic partition for missing ids, and drops out-of-window days', () => {
  const at = new Date(`${TODAY}T09:00:00`)
  let ledger = emptyLedger()
  ledger = applyLiveUsage(ledger, { sessionId: null, seq: null, tokens: 7, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, TODAY)
  assert.deepEqual(Object.keys(ledger.sessions), [SYNTHETIC_SESSION_ID])
  assert.equal(ledger.sessions[SYNTHETIC_SESSION_ID].updatedAt, null)
  assert.equal(ledger.days[TODAY].tokens, 7)

  const oldAt = new Date(`${day(-10)}T09:00:00`)
  const before = ledger
  ledger = applyLiveUsage(ledger, { sessionId: 's', seq: 1, tokens: 50, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at: oldAt }, TODAY)
  assert.equal(ledger, before)
  // zero/negative totals are ignored
  const noop = applyLiveUsage(ledger, { sessionId: 's', seq: 1, tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0, at }, TODAY)
  assert.equal(noop, ledger)
})

test('applyLiveUsage dedupeSeq makes direct live updates idempotent for already-seen sequence numbers', () => {
  const at = new Date(`${TODAY}T09:00:00`)
  let ledger = emptyLedger()
  ledger = applyLiveUsage(ledger, { sessionId: 's', seq: 2, tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, TODAY, { dedupeSeq: true })
  const duplicate = applyLiveUsage(ledger, { sessionId: 's', seq: 2, tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, TODAY, { dedupeSeq: true })
  assert.equal(duplicate, ledger)
  const older = applyLiveUsage(ledger, { sessionId: 's', seq: 1, tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1, at }, TODAY, { dedupeSeq: true })
  assert.equal(older, ledger)
  const next = applyLiveUsage(ledger, { sessionId: 's', seq: 3, tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1, at }, TODAY, { dedupeSeq: true })
  assert.deepEqual(next.days[TODAY], { tokens: 15, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 1 })
  assert.equal(next.sessions.s.maxSeq, 3)
  // pending-style callers leave dedupeSeq off: an unadopted older seq still applies
  const noDedupe = applyLiveUsage(next, { sessionId: 's', seq: 1, tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, TODAY)
  assert.deepEqual(noDedupe.days[TODAY], { tokens: 15, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1 })
})

test('cross-day live updates drop out-of-window days and keep legacyDays across replaceSessionPartition', () => {
  const atBoundary = new Date(`${day(-6)}T23:59:00`)
  const atTooOld = new Date(`${day(-7)}T23:59:00`)
  const atFuture = new Date(`${day(1)}T00:00:00`)
  const legacyDay = { tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 }
  const ledger = parseLedgerValue({
    version: 5,
    sessions: {},
    legacyDays: {
      [day(-6)]: legacyDay,
      [day(-7)]: { tokens: 9, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
    },
  }, TODAY).ledger
  assert.deepEqual(ledger.legacyDays, { [day(-6)]: legacyDay })

  const event = (when) => ({ sessionId: 's', seq: null, tokens: 4, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at: when })
  let next = applyLiveUsage(ledger, event(atBoundary), TODAY)
  assert.notEqual(next, ledger)
  assert.equal(next.days[day(-6)].tokens, 9)
  assert.equal(next.days[TODAY], undefined)
  assert.equal(applyLiveUsage(next, event(atTooOld), TODAY), next)
  assert.equal(applyLiveUsage(next, event(atFuture), TODAY), next)

  next = replaceSessionPartition(next, 's', {
    updatedAt: null,
    maxSeq: null,
    days: {
      [day(-6)]: { tokens: 1, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
      [day(-7)]: { tokens: 2, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
      '2026-02-30': { tokens: 3, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
    },
  }, TODAY)
  assert.deepEqual(Object.keys(next.sessions.s.days), [day(-6)])
  assert.deepEqual(next.legacyDays, { [day(-6)]: legacyDay })
  assert.equal(next.days[day(-6)].tokens, 6)
  assert.equal(next.days[day(-7)], undefined)
  assert.deepEqual(next.days, aggregateDays(next.sessions, next.legacyDays, TODAY))
})

test('applyPendingEvents skips only adopted snapshots at or below their maxSeq and applies everything else', () => {
  const at = new Date(`${TODAY}T09:00:00`)
  let ledger = emptyLedger()
  ledger = replaceSessionPartition(ledger, 'adopted', {
    updatedAt: 1,
    maxSeq: 10,
    days: { [TODAY]: { tokens: 100, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 } },
  }, TODAY)
  ledger = replaceSessionPartition(ledger, 'old', {
    updatedAt: 1,
    maxSeq: 10,
    days: { [TODAY]: { tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  }, TODAY)
  const pending = [
    { sessionId: 'adopted', seq: 5, tokens: 70, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, // skip
    { sessionId: 'adopted', seq: 10, tokens: 10, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, // skip (<=)
    { sessionId: 'adopted', seq: 11, tokens: 30, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, // apply
    { sessionId: 'adopted', seq: null, tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1, at }, // apply
    { sessionId: 'old', seq: 3, tokens: 11, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, // unadopted: apply
    { sessionId: 'new', seq: 1, tokens: 13, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, // new session
    { sessionId: null, seq: 4, tokens: 17, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, // synthetic
  ]
  const merged = applyPendingEvents(ledger, pending, { adopted: 10 }, TODAY)
  assert.equal(merged.changed, true)
  assert.deepEqual(merged.ledger.days[TODAY], {
    tokens: 100 + 5 + 30 + 11 + 13 + 17,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    success: 2 + 1 + 1 + 1 + 1 + 1,
    failure: 1,
  })
  assert.equal(merged.ledger.sessions.new.updatedAt, null)
  assert.equal(merged.ledger.sessions.new.maxSeq, 1)
  assert.deepEqual(merged.ledger.days, aggregateDays(merged.ledger.sessions, merged.ledger.legacyDays, TODAY))

  // adopted snapshot with maxSeq null cannot dedupe any seq
  const nullAdopt = applyPendingEvents(ledger, [{ sessionId: 'old', seq: 2, tokens: 3, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }], { old: null }, TODAY)
  assert.equal(nullAdopt.ledger.days[TODAY].tokens, 5 + 100 + 3)
})

test('applyPendingEvents dedupes only events inside the adopted snapshot fold window', () => {
  const ledger = replaceSessionPartition(emptyLedger(), 'adopted', {
    updatedAt: 1,
    maxSeq: 10,
    days: { [TODAY]: { tokens: 100, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 } },
  }, TODAY)
  const nextDay = day(1)
  const yesterdayLate = new Date(`${TODAY}T23:59:00`)
  const afterMidnight = new Date(`${nextDay}T00:00:05`)
  const oldWindow = { fromKey: day(-6), toKey: TODAY }
  const pending = [
    // seq <= snapshot maxSeq, but the event's local day is outside the
    // snapshot fold window [today-6, today] -> must be applied
    { sessionId: 'adopted', seq: 10, tokens: 5, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at: afterMidnight },
    // same seq, inside the snapshot window -> already folded, skip
    { sessionId: 'adopted', seq: 10, tokens: 7, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at: yesterdayLate },
    // seq > maxSeq on the new day -> apply
    { sessionId: 'adopted', seq: 11, tokens: 3, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at: afterMidnight },
  ]
  const merged = applyPendingEvents(ledger, pending, { adopted: 10 }, nextDay, oldWindow)
  assert.deepEqual(merged.ledger.days[TODAY], { tokens: 100, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 })
  assert.deepEqual(merged.ledger.days[nextDay], { tokens: 8, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 })
  assert.deepEqual(merged.ledger.days, aggregateDays(merged.ledger.sessions, merged.ledger.legacyDays, nextDay))

  // omitted window falls back to the display window ending at todayKey
  const fallback = applyPendingEvents(ledger, [pending[0]], { adopted: 10 }, nextDay)
  assert.deepEqual(fallback.ledger.days[nextDay], undefined)
  assert.equal(fallback.changed, false)
})

test('adoptSessionMap replaces sessions, clears legacy by default, preserves synthetic', () => {
  const at = new Date(`${TODAY}T09:00:00`)
  let ledger = applyLiveUsage(emptyLedger(), { sessionId: null, seq: null, tokens: 9, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0, at }, TODAY)
  ledger = replaceSessionPartition(ledger, 'old', {
    updatedAt: 1,
    maxSeq: 1,
    days: { [TODAY]: { tokens: 50, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 } },
  }, TODAY)
  ledger = parseLedgerValue({
    version: 5,
    sessions: ledger.sessions,
    legacyDays: { [TODAY]: { tokens: 100, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  }, TODAY).ledger
  const next = adoptSessionMap(ledger, {
    fresh: { updatedAt: 2, maxSeq: 3, days: { [TODAY]: { tokens: 20, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } } },
  }, undefined, TODAY)
  assert.deepEqual(Object.keys(next.sessions).sort(), [SYNTHETIC_SESSION_ID, 'fresh'].sort())
  assert.equal(next.legacyDays, undefined)
  assert.deepEqual(next.days[TODAY], { tokens: 29, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 })
  assert.deepEqual(next.days, aggregateDays(next.sessions, next.legacyDays, TODAY))
})

test('todayTotals/todayTokens return zeros for missing or garbage buckets', () => {
  const ledger = { version: 5, days: { [TODAY]: { tokens: 12, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1 } } }
  assert.deepEqual(todayTotals(ledger, TODAY), { tokens: 12, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1 })
  assert.equal(todayTokens(ledger, TODAY), 12)
  assert.deepEqual(todayTotals(ledger, day(1)), { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 })
  assert.deepEqual(todayTotals(null, TODAY), { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0 })
})

test('usageBreakdown returns sanitized input/cacheRead/cacheWrite/output and ignores reasoning', () => {
  assert.deepEqual(
    usageBreakdown({ inputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 5, outputTokens: 3, reasoningTokens: 999 }),
    { inputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 5, outputTokens: 3 },
  )
  assert.deepEqual(usageBreakdown(null), { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 })
  assert.deepEqual(usageBreakdown(undefined), { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 })
  assert.deepEqual(
    usageBreakdown({ inputTokens: NaN, cacheReadTokens: Infinity, cacheWriteTokens: -5, outputTokens: '7' }),
    { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
  )
  assert.deepEqual(
    usageBreakdown({ inputTokens: 10, cacheReadTokens: 2.5, outputTokens: -3 }),
    { inputTokens: 10, cacheReadTokens: 2.5, cacheWriteTokens: 0, outputTokens: 0 },
  )
})

test('eventTotals carries the token breakdown for every counted event type', () => {
  assert.deepEqual(
    eventTotals('assistant/message', { usage: { inputTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 2, outputTokens: 3, reasoningTokens: 50 } }),
    { tokens: 19, inputTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 2, outputTokens: 3, success: 1, failure: 0 },
  )
  assert.deepEqual(eventTotals('assistant/attempt', {}), {
    tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1,
  })
  assert.deepEqual(eventTotals('compaction/summary', { llmStreamCall: true, usage: { inputTokens: 7, cacheReadTokens: 3 } }), {
    tokens: 10, inputTokens: 7, cacheReadTokens: 3, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0,
  })
  assert.deepEqual(eventTotals('compaction/summary', { llmStreamCall: true }), {
    tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0,
  })
  assert.deepEqual(eventTotals('compaction/end', { error: 'boom' }), {
    tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1,
  })
  assert.deepEqual(eventTotals('session/title-llm-request', {}), {
    tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0,
  })
})

test('LEDGER_VERSION is 5, emptyLedger and emptyDay carry the breakdown fields', () => {
  assert.equal(LEDGER_VERSION, 5)
  assert.deepEqual(emptyLedger(), { version: 5, sessions: {}, days: {} })
  assert.deepEqual(emptyDay(), {
    tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 0,
  })
})

test('v4 sessions and legacyDays migrate into legacyDays with zero breakdown and legacy mode', () => {
  const parsed = parseLedgerValue({
    version: 4,
    sessions: {
      s: { updatedAt: null, maxSeq: 4, days: { [TODAY]: { tokens: 10, inputTokens: 6, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 4, success: 1, failure: 0 }, [day(-1)]: { tokens: 2, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1 } } },
    },
    legacyDays: { [TODAY]: { tokens: 20, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1 }, [day(1)]: { tokens: 999, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
  }, TODAY)
  assert.equal(parsed.mode, 'legacy')
  assert.equal(parsed.ledger.version, 5)
  assert.deepEqual(parsed.ledger.sessions, {})
  assert.deepEqual(parsed.ledger.legacyDays, {
    [day(-1)]: { tokens: 2, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1 },
    [TODAY]: { tokens: 30, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 1 },
  })
  assert.deepEqual(parsed.ledger.days, parsed.ledger.legacyDays)
})

test('v5 parses as v5 when no legacyDays survive, and as legacy while legacyDays exist', () => {
  const clean = parseLedgerValue({
    version: 5,
    sessions: { s: { updatedAt: null, maxSeq: 3, days: { [TODAY]: { tokens: 10, inputTokens: 6, cacheReadTokens: 4, success: 1, failure: 0 } } } },
  }, TODAY)
  assert.equal(clean.mode, 'v5')
  assert.deepEqual(clean.ledger.days[TODAY], {
    tokens: 10, inputTokens: 6, cacheReadTokens: 4, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0,
  })
  const legacy = parseLedgerValue({
    version: 5,
    sessions: {},
    legacyDays: { [TODAY]: { tokens: 20, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1 } },
  }, TODAY)
  assert.equal(legacy.mode, 'legacy')
  assert.deepEqual(legacy.ledger.legacyDays[TODAY], {
    tokens: 20, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 1,
  })
})

test('breakdown totals flow through aggregation, replaceSessionPartition, live usage and pending merge', () => {
  const at = new Date(`${TODAY}T09:00:00`)
  const aDay = { tokens: 19, inputTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 2, outputTokens: 3, success: 1, failure: 0 }
  const bDay = { tokens: 9, inputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 0, outputTokens: 2, success: 1, failure: 0 }
  let ledger = replaceSessionPartition(emptyLedger(), 'a', { updatedAt: 1, maxSeq: 2, days: { [TODAY]: aDay } }, TODAY)
  ledger = replaceSessionPartition(ledger, 'b', { updatedAt: 1, maxSeq: 1, days: { [TODAY]: bDay } }, TODAY)
  assert.deepEqual(ledger.days[TODAY], {
    tokens: 28, inputTokens: 13, cacheReadTokens: 8, cacheWriteTokens: 2, outputTokens: 5, success: 2, failure: 0,
  })
  // replacing a subtracts its old breakdown and adds the new one
  const aNext = { tokens: 12, inputTokens: 4, cacheReadTokens: 6, cacheWriteTokens: 0, outputTokens: 2, success: 1, failure: 0 }
  ledger = replaceSessionPartition(ledger, 'a', { updatedAt: 2, maxSeq: 3, days: { [TODAY]: aNext } }, TODAY)
  assert.deepEqual(ledger.days[TODAY], {
    tokens: 21, inputTokens: 7, cacheReadTokens: 10, cacheWriteTokens: 0, outputTokens: 4, success: 2, failure: 0,
  })
  assert.deepEqual(aggregateDays(ledger.sessions, ledger.legacyDays, TODAY)[TODAY], ledger.days[TODAY])

  // live usage adds the breakdown; missing fields default to 0
  ledger = applyLiveUsage(ledger, { sessionId: 'c', seq: 1, tokens: 10, inputTokens: 4, cacheReadTokens: 5, cacheWriteTokens: 1, success: 1, failure: 0, at }, TODAY)
  ledger = applyLiveUsage(ledger, { sessionId: 'c', seq: 2, tokens: 2, outputTokens: 2, success: 1, failure: 0, at }, TODAY)
  assert.deepEqual(ledger.days[TODAY], {
    tokens: 33, inputTokens: 11, cacheReadTokens: 15, cacheWriteTokens: 1, outputTokens: 6, success: 4, failure: 0,
  })
  assert.deepEqual(ledger.sessions.c.days[TODAY], {
    tokens: 12, inputTokens: 4, cacheReadTokens: 5, cacheWriteTokens: 1, outputTokens: 2, success: 2, failure: 0,
  })

  // pending events carry their breakdown through the queue merge
  const pending = [
    { sessionId: 'c', seq: 9, tokens: 7, inputTokens: 2, cacheReadTokens: 3, outputTokens: 2, success: 1, failure: 0, at },
    { sessionId: 'c', seq: 1, tokens: 99, inputTokens: 99, success: 1, failure: 0, at }, // skipped: <= adopted maxSeq
  ]
  const merged = applyPendingEvents(ledger, pending, { c: 2 }, TODAY)
  assert.equal(merged.changed, true)
  assert.deepEqual(merged.ledger.days[TODAY], {
    tokens: 40, inputTokens: 13, cacheReadTokens: 18, cacheWriteTokens: 1, outputTokens: 8, success: 5, failure: 0,
  })
})

test('v5 serialize/deserialize round-trips breakdown days and recentDays/todayTotals expose them', () => {
  const at = new Date(`${TODAY}T09:00:00`)
  const ledger = applyLiveUsage(emptyLedger(), {
    sessionId: 's', seq: 1, tokens: 19, inputTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 2, outputTokens: 3, success: 1, failure: 0, at,
  }, TODAY)
  const raw = JSON.parse(serializeLedger(ledger))
  assert.equal(raw.version, 5)
  assert.deepEqual(raw.sessions.s.days[TODAY], {
    tokens: 19, inputTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 2, outputTokens: 3, success: 1, failure: 0,
  })
  const parsed = parseLedgerDocument(serializeLedger(ledger), TODAY)
  assert.equal(parsed.mode, 'v5')
  assert.deepEqual(parsed.ledger.days[TODAY], ledger.days[TODAY])
  assert.deepEqual(todayTotals(parsed.ledger, TODAY), ledger.days[TODAY])
  const recent = recentDays(parsed.ledger, TODAY, 2)
  assert.deepEqual(recent[0], {
    date: day(-1), tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 0, success: 0, failure: 0,
  })
  assert.deepEqual(recent[1], {
    date: TODAY, tokens: 19, inputTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 2, outputTokens: 3, calls: 1, success: 1, failure: 0,
  })
})

test('sanitizeDay preserves legacy-only tokens without inventing details and derives tokens when absent', () => {
  const ledger = sanitizeLedger({
    version: 5,
    sessions: {
      s: {
        updatedAt: null,
        maxSeq: 1,
        days: {
          [TODAY]: { inputTokens: 6, cacheReadTokens: 4, outputTokens: 2, success: 1, failure: 0 },
          [day(-1)]: { tokens: 50, inputTokens: NaN, cacheReadTokens: -1, cacheWriteTokens: '2', outputTokens: Infinity, success: 1, failure: 0 },
        },
      },
    },
  }, TODAY)
  assert.deepEqual(ledger.sessions.s.days[TODAY], {
    tokens: 12, inputTokens: 6, cacheReadTokens: 4, cacheWriteTokens: 0, outputTokens: 2, success: 1, failure: 0,
  })
  assert.deepEqual(ledger.sessions.s.days[day(-1)], {
    tokens: 50, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0,
  })
})
