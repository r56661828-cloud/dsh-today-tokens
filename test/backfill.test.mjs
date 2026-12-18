import { test } from 'node:test'
import assert from 'node:assert/strict'

import { foldSessionEventsByDay, runPool } from '../host/backfill.js'

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min)
const event = (time, seq, type, data) => ({ type, time, seq, data })
const usageEvent = (time, seq, usage, type = 'assistant/message') => event(time, seq, type, { usage })

test('foldSessionEventsByDay sums usage, successes and failures per local day in the window', () => {
  const events = [
    usageEvent(at(2026, 12, 9, 22), 1, { inputTokens: 100 }), // before the window
    usageEvent(at(2026, 12, 10, 8), 2, { inputTokens: 10, outputTokens: 4, cacheReadTokens: 3, cacheWriteTokens: 2 }),
    usageEvent(at(2026, 12, 10, 9), 3, { inputTokens: 5, reasoningTokens: 999 }),
    event(at(2026, 12, 10, 9), 4, 'assistant/attempt', {}), // failure on the same day
    event(at(2026, 12, 10, 9), 5, 'turn/end', {}), // ignored
    event(at(2026, 12, 10, 10), 6, 'session/title-llm-request', {}),
    event(at(2026, 12, 10, 11), 7, 'compaction/summary', { llmStreamCall: true }),
    event(at(2026, 12, 10, 12), 8, 'compaction/end', { error: 'boom' }),
    usageEvent(at(2026, 12, 15, 10), 9, { inputTokens: 7 }), // rollover day
    usageEvent(at(2026, 12, 16, 1), 10, { inputTokens: 999 }), // after the window
  ]
  const fold = foldSessionEventsByDay(events, 0, '2026-12-10', '2026-12-15')
  assert.deepEqual(fold.days, {
    '2026-12-10': { tokens: 24, inputTokens: 15, cacheReadTokens: 3, cacheWriteTokens: 2, outputTokens: 4, success: 4, failure: 2 },
    '2026-12-15': { tokens: 7, inputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
  })
  assert.equal(fold.maxSeq, 10) // spans every non-inherited event, in and out of the window
})

test('foldSessionEventsByDay accumulates the token breakdown and never adds reasoningTokens', () => {
  const events = [
    usageEvent(at(2026, 12, 15, 8), 1, { inputTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 2, outputTokens: 3, reasoningTokens: 999 }),
    usageEvent(at(2026, 12, 15, 9), 2, { inputTokens: 5, outputTokens: 1 }),
    event(at(2026, 12, 15, 9), 3, 'assistant/attempt', {}),
    event(at(2026, 12, 15, 10), 4, 'compaction/summary', { llmStreamCall: true, usage: { inputTokens: 7, cacheReadTokens: 3 } }),
    event(at(2026, 12, 15, 11), 5, 'session/title-llm-request', {}),
  ]
  const fold = foldSessionEventsByDay(events, 0, '2026-12-15', '2026-12-15')
  assert.deepEqual(fold.days['2026-12-15'], {
    tokens: 35,
    inputTokens: 22,
    cacheReadTokens: 7,
    cacheWriteTokens: 2,
    outputTokens: 4,
    success: 4,
    failure: 1,
  })
})

test('foldSessionEventsByDay skips the first inheritedEventCount fork events and treats invalid counts as 0', () => {
  const inherited = [
    usageEvent(at(2026, 12, 15, 8), 1, { inputTokens: 1000 }),
    event(at(2026, 12, 15, 8, 5), 2, 'assistant/attempt', {}),
  ]
  const own = [usageEvent(at(2026, 12, 15, 9), 3, { inputTokens: 50 })]
  assert.deepEqual(foldSessionEventsByDay([...inherited, ...own], 2, '2026-12-15', '2026-12-15'), {
    days: { '2026-12-15': { tokens: 50, inputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
    maxSeq: 3,
  })
  for (const bad of [undefined, null, -2, NaN, '2', 1.5]) {
    assert.deepEqual(foldSessionEventsByDay(own, bad, '2026-12-15', '2026-12-15'), {
      days: { '2026-12-15': { tokens: 50, inputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
      maxSeq: 3,
    })
  }
})

test('foldSessionEventsByDay handles compaction/title/attempt rules and missing usage', () => {
  const events = [
    event(at(2026, 12, 15, 10), 1, 'assistant/message', {}),
    event(at(2026, 12, 15, 10), 2, 'assistant/message', { usage: { inputTokens: 9 } }),
    event(at(2026, 12, 15, 10), 3, 'assistant/attempt', { attempt: 'x' }),
    event(at(2026, 12, 15, 10), 4, 'llm/retry', { usage: { inputTokens: 500 } }),
    event(at(2026, 12, 15, 10), 5, 'compaction/summary', {}), // template: ignored
    event(at(2026, 12, 15, 10), 6, 'compaction/summary', { usage: { inputTokens: 30 } }),
    event(at(2026, 12, 15, 10), 7, 'compaction/summary', { llmStreamCall: true }),
    event(at(2026, 12, 15, 10), 8, 'compaction/end', { error: 'boom' }),
    event(at(2026, 12, 15, 10), 9, 'compaction/end', {}), // clean end: ignored
    event(at(2026, 12, 15, 10), 10, 'session/title-llm-request', {}),
  ]
  assert.deepEqual(foldSessionEventsByDay(events, 0, '2026-12-15', '2026-12-15'), {
    days: { '2026-12-15': { tokens: 39, inputTokens: 39, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 5, failure: 2 } },
    maxSeq: 10,
  })
})

test('foldSessionEventsByDay ignores malformed events and unusable times', () => {
  const events = [
    null,
    42,
    { type: 'assistant/message', seq: 4, time: at(2026, 12, 15, 10) }, // no data: still a success
    { type: 'assistant/message', seq: 5, time: 'not-a-date', data: {} },
    usageEvent(at(2026, 12, 15, 10), 6, { inputTokens: 11 }),
  ]
  assert.deepEqual(foldSessionEventsByDay(events, 0, '2026-12-15', '2026-12-15'), {
    days: { '2026-12-15': { tokens: 11, inputTokens: 11, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 } },
    maxSeq: 6,
  })
})

test('foldSessionEventsByDay returns an empty fold for non-array logs and tolerates unusable window bounds', () => {
  for (const bad of [null, undefined, 'x', {}]) {
    assert.deepEqual(foldSessionEventsByDay(bad, 0, '2026-12-15', '2026-12-15'), { days: {}, maxSeq: null })
  }
  const events = [usageEvent(at(2026, 12, 10, 8), 1, { inputTokens: 10 })]
  assert.deepEqual(foldSessionEventsByDay(events, 0, '2026-12-10', undefined).days, {
    '2026-12-10': { tokens: 10, inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
  })
  assert.deepEqual(foldSessionEventsByDay(events, 0, undefined, '2026-12-09').days, {})
  assert.deepEqual(foldSessionEventsByDay(events, 0, undefined, undefined).days, {
    '2026-12-10': { tokens: 10, inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
  })
})

test('foldSessionEventsByDay treats an impossible bound as open-ended instead of comparing garbage', () => {
  const events = [usageEvent(at(2026, 12, 10, 8), 1, { inputTokens: 10 })]
  // an impossible lower bound is ignored (open-ended below), while a valid
  // upper bound before the event still filters it out
  assert.deepEqual(foldSessionEventsByDay(events, 0, '2026-02-30', '2026-12-30').days, {
    '2026-12-10': { tokens: 10, inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 },
  })
  assert.deepEqual(foldSessionEventsByDay(events, 0, '2026-02-30', '2026-12-09').days, {})
  assert.equal(foldSessionEventsByDay(events, 0, '2026-02-30', '2026-12-30').maxSeq, 1)
})

test('runPool keeps at most the requested concurrency and handles empty input', async () => {
  const items = Array.from({ length: 9 }, (_, i) => i)
  let inFlight = 0
  let peak = 0
  const seen = []
  await runPool(items, 3, async (item) => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await new Promise((resolve) => setTimeout(resolve, 5))
    seen.push(item)
    inFlight -= 1
  })
  assert.deepEqual(seen.sort((a, b) => a - b), items)
  assert.ok(peak <= 3, `expected peak <= 3, saw ${peak}`)
  await runPool([], 3, async () => {
    throw new Error('must not run')
  })
})
