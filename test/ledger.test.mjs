import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  LEDGER_VERSION,
  localDateKey,
  usageTokens,
  eventTotals,
  emptyLedger,
  sanitizeLedger,
  recordUsage,
  replaceUsage,
  todayTokens,
  todayTotals,
  serializeLedger,
  deserializeLedger,
  pruneLedger,
} from '../host/ledger.js'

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

test('the ledger is version 3 and days hold {tokens, success, failure}', () => {
  assert.equal(LEDGER_VERSION, 3)
  assert.deepEqual(todayTotals(emptyLedger(), '2026-12-15'), { tokens: 0, success: 0, failure: 0 })
})

test('todayTokens accumulates per local day and resets across midnight', () => {
  let ledger = emptyLedger()
  ledger = recordUsage(ledger, '2026-12-14', 100)
  ledger = recordUsage(ledger, '2026-12-14', 50)
  ledger = recordUsage(ledger, '2026-12-15', 7)
  assert.equal(todayTokens(ledger, '2026-12-14'), 150)
  assert.equal(todayTokens(ledger, '2026-12-15'), 7)
  // 跨午夜：新的一天没有记录，显示 0
  assert.equal(todayTokens(ledger, '2026-12-16'), 0)
  assert.equal(todayTokens(emptyLedger(), '2026-12-15'), 0)
})

test('eventTotals: assistant/message is a success, usage optional (tokens 0)', () => {
  assert.deepEqual(eventTotals('assistant/message', { usage: { inputTokens: 10, outputTokens: 4 } }), { tokens: 14, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('assistant/message', { usage: { inputTokens: 0 } }), { tokens: 0, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('assistant/message', {}), { tokens: 0, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('assistant/message', undefined), { tokens: 0, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('assistant/message', { usage: 'garbage' }), { tokens: 0, success: 1, failure: 0 })
})

test('eventTotals: assistant/attempt is one failure; llm/retry types are ignored (no double count)', () => {
  assert.deepEqual(eventTotals('assistant/attempt', { attempt: 'x' }), { tokens: 0, success: 0, failure: 1 })
  assert.equal(eventTotals('llm/retry', { usage: { inputTokens: 50 } }), null)
  assert.equal(eventTotals('llm/retry-started', {}), null)
})

test('eventTotals: compaction/summary counts only llmStreamCall or usage-object summaries', () => {
  assert.deepEqual(eventTotals('compaction/summary', { llmStreamCall: true }), { tokens: 0, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('compaction/summary', { usage: { inputTokens: 100 } }), { tokens: 100, success: 1, failure: 0 })
  assert.deepEqual(eventTotals('compaction/summary', { llmStreamCall: true, usage: { inputTokens: 50 } }), { tokens: 50, success: 1, failure: 0 })
  assert.equal(eventTotals('compaction/summary', {}), null) // template summary
  assert.equal(eventTotals('compaction/summary', { llmStreamCall: false, usage: 'garbage' }), null)
})

test('eventTotals: compaction/end failure only for a non-empty string error', () => {
  assert.deepEqual(eventTotals('compaction/end', { error: 'boom' }), { tokens: 0, success: 0, failure: 1 })
  assert.equal(eventTotals('compaction/end', { error: '' }), null)
  assert.equal(eventTotals('compaction/end', { error: 123 }), null)
  assert.equal(eventTotals('compaction/end', {}), null)
})

test('eventTotals: session/title-llm-request is one success without tokens', () => {
  assert.deepEqual(eventTotals('session/title-llm-request', { title: 'x' }), { tokens: 0, success: 1, failure: 0 })
})

test('eventTotals: hostile input and unknown types return null', () => {
  for (const bad of [null, undefined, 'made/up-type']) {
    const totals = eventTotals(bad, { usage: { inputTokens: 9 } })
    assert.equal(totals, null)
  }
})

test('recordUsage adds tokens, success and failure independently', () => {
  let ledger = emptyLedger()
  ledger = recordUsage(ledger, '2026-12-15', 10, 1, 0)
  ledger = recordUsage(ledger, '2026-12-15', 4, 1, 0)
  ledger = recordUsage(ledger, '2026-12-15', 0, 1, 0) // zero tokens still counts the success
  ledger = recordUsage(ledger, '2026-12-15', 0, 0, 1) // zero tokens, one failure
  assert.deepEqual(todayTotals(ledger, '2026-12-15'), { tokens: 14, success: 3, failure: 1 })
  assert.equal(todayTokens(ledger, '2026-12-15'), 14)
})

test('recordUsage ignores invalid amounts and dates (reference preserved)', () => {
  const ledger = recordUsage(emptyLedger(), '2026-12-15', 10, 1, 0)
  assert.equal(recordUsage(ledger, '2026-12-15', NaN, NaN, NaN), ledger)
  assert.equal(recordUsage(ledger, '2026-12-15', -1, 0, 0), ledger)
  assert.equal(recordUsage(ledger, 'not-a-date', 5, 1, 0), ledger)
  assert.equal(recordUsage(ledger, '2026-12-15', 0, 0, 0), ledger)
  assert.equal(todayTokens(recordUsage(ledger, '2026-12-15', Infinity, 0, 0), '2026-12-15'), 10)
})

test('replaceUsage overwrites the whole day with tokens, success and failure', () => {
  let ledger = recordUsage(emptyLedger(), '2026-12-15', 500, 9, 3)
  ledger = replaceUsage(ledger, '2026-12-15', 300, 7, 2)
  assert.deepEqual(todayTotals(ledger, '2026-12-15'), { tokens: 300, success: 7, failure: 2 })
  ledger = replaceUsage(ledger, '2026-12-14', NaN, undefined, undefined)
  assert.deepEqual(todayTotals(ledger, '2026-12-14'), { tokens: 0, success: 0, failure: 0 })
  assert.equal(replaceUsage(ledger, 'nope', 1, 1, 0), ledger)
})

test('legacy version-1 numeric days read as {tokens, success: 0, failure: 0}', () => {
  const ledger = sanitizeLedger({
    version: 1,
    days: {
      '2026-12-15': 10,
      '2026-12-14': 'oops',
      '2026-12-13': -3,
      'bad-key': 5,
      '2026-12-12': 1.5,
    },
  })
  assert.equal(ledger.version, LEDGER_VERSION)
  assert.deepEqual(ledger.days, {
    '2026-12-15': { tokens: 10, success: 0, failure: 0 },
    '2026-12-12': { tokens: 1.5, success: 0, failure: 0 },
  })
})

test('version-2 {tokens, calls} days migrate to success with zero failures', () => {
  const ledger = sanitizeLedger({
    days: {
      '2026-12-15': { tokens: 10, calls: 3 },
      '2026-12-14': { tokens: 'x', calls: NaN },
    },
  })
  assert.deepEqual(ledger.days, {
    '2026-12-15': { tokens: 10, success: 3, failure: 0 },
    '2026-12-14': { tokens: 0, success: 0, failure: 0 },
  })
})

test('version-3 object days sanitize per field and garbage days drop', () => {
  const ledger = sanitizeLedger({
    days: {
      '2026-12-15': { tokens: 10, success: 3, failure: 1 },
      '2026-12-14': { tokens: 'x', success: NaN, failure: -1 },
      '2026-12-13': 'nope',
      '2026-12-12': [1, 2],
      '2026-12-11': null,
    },
  })
  assert.deepEqual(ledger.days, {
    '2026-12-15': { tokens: 10, success: 3, failure: 1 },
    '2026-12-14': { tokens: 0, success: 0, failure: 0 },
  })
})

test('sanitizeLedger falls back to an empty ledger for garbage shapes', () => {
  for (const garbage of [null, undefined, 42, 'x', [], { days: 'no' }, { days: [1, 2] }]) {
    assert.deepEqual(sanitizeLedger(garbage), { version: LEDGER_VERSION, days: {} })
  }
})

test('pruneLedger keeps only the most recent maxDays calendar days', () => {
  const ledger = {
    version: 3,
    days: { '2026-12-11': 1, '2026-12-13': 3, '2026-12-12': 2, '2026-12-15': 5, '2026-12-14': 4 },
  }
  assert.deepEqual(pruneLedger(ledger, 2).days, { '2026-12-15': 5, '2026-12-14': 4 })
  assert.deepEqual(pruneLedger(ledger, 0).days, {})
})

test('deserializeLedger repairs corrupted text instead of throwing', () => {
  assert.deepEqual(deserializeLedger('not json at all'), { version: LEDGER_VERSION, days: {} })
  assert.deepEqual(deserializeLedger(''), { version: LEDGER_VERSION, days: {} })
  assert.deepEqual(
    deserializeLedger('{"days":{"2026-12-15":7}}'),
    { version: 3, days: { '2026-12-15': { tokens: 7, success: 0, failure: 0 } } },
  )
})

test('serializeLedger / deserializeLedger round-trips tokens, success and failure', () => {
  const ledger = recordUsage(recordUsage(emptyLedger(), '2026-12-15', 7, 2, 1), '2026-12-14', 3, 1, 0)
  assert.deepEqual(deserializeLedger(serializeLedger(ledger)), ledger)
})
