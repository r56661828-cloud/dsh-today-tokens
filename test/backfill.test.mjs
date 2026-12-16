import { test } from 'node:test'
import assert from 'node:assert/strict'

import { backfillRange, backfillToday, foldSessionEvents, foldSessionEventsByDay } from '../host/backfill.js'
import { localDateKey } from '../host/ledger.js'

const TODAY = '2026-12-15'

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min)

const event = (time, seq, type, data) => ({ type, time, seq, data })
const usageEvent = (time, seq, usage, type = 'assistant/message') => event(time, seq, type, { usage })

test('foldSessionEvents sums today usage and one success per assistant message', () => {
  const events = [
    usageEvent(at(2026, 12, 15, 9), 1, { inputTokens: 10, outputTokens: 4, cacheReadTokens: 3, cacheWriteTokens: 2 }),
    usageEvent(at(2026, 12, 15, 9, 1), 2, undefined, 'turn/end'),
    usageEvent(at(2026, 12, 15, 9, 2), 3, { inputTokens: 5, reasoningTokens: 999 }),
  ]
  assert.deepEqual(foldSessionEvents(events, 0, TODAY), { tokens: 24, success: 2, failure: 0, maxSeq: 3 })
})

test('foldSessionEvents: assistant/message without usage still a success with zero tokens', () => {
  const events = [
    event(at(2026, 12, 15, 10), 1, 'assistant/message', {}),
    event(at(2026, 12, 15, 10), 2, 'assistant/message', undefined),
  ]
  assert.deepEqual(foldSessionEvents(events, 0, TODAY), { tokens: 0, success: 2, failure: 0, maxSeq: 2 })
})

test('foldSessionEvents: attempts are failures, retry events never double count', () => {
  const events = [
    event(at(2026, 12, 15, 10), 1, 'assistant/attempt', { attempt: 'stream' }),
    event(at(2026, 12, 15, 10), 2, 'llm/retry', { usage: { inputTokens: 500 } }),
    event(at(2026, 12, 15, 10), 3, 'llm/retry-started', {}),
  ]
  assert.deepEqual(foldSessionEvents(events, 0, TODAY), { tokens: 0, success: 0, failure: 1, maxSeq: 3 })
})

test('foldSessionEvents: compaction summaries count only llm-backed ones, end error is a failure', () => {
  const events = [
    event(at(2026, 12, 15, 10), 1, 'compaction/summary', { llmStreamCall: true }),
    event(at(2026, 12, 15, 10), 2, 'compaction/summary', { usage: { inputTokens: 100 } }),
    event(at(2026, 12, 15, 10), 3, 'compaction/summary', {}), // template summary: ignored
    event(at(2026, 12, 15, 10), 4, 'compaction/end', { error: 'stream aborted' }),
    event(at(2026, 12, 15, 10), 5, 'compaction/end', {}), // clean end: ignored
  ]
  assert.deepEqual(foldSessionEvents(events, 0, TODAY), { tokens: 100, success: 2, failure: 1, maxSeq: 5 })
})

test('foldSessionEvents: title requests are successes with zero tokens', () => {
  const events = [event(at(2026, 12, 15, 10), 1, 'session/title-llm-request', { title: 'x' })]
  assert.deepEqual(foldSessionEvents(events, 0, TODAY), { tokens: 0, success: 1, failure: 0, maxSeq: 1 })
})

test('foldSessionEvents drops events of other local days (every type)', () => {
  const events = [
    usageEvent(at(2026, 12, 14, 23), 1, { inputTokens: 500 }),
    event(at(2026, 12, 14, 23), 2, 'assistant/attempt', {}),
    event(at(2026, 12, 15, 0, 30), 3, 'assistant/message', { usage: { inputTokens: 7 } }),
  ]
  assert.deepEqual(foldSessionEvents(events, 0, TODAY), { tokens: 7, success: 1, failure: 0, maxSeq: 3 })
})

test('foldSessionEvents skips the first inheritedEventCount inherited events', () => {
  const inherited = [
    usageEvent(at(2026, 12, 15, 8), 1, { inputTokens: 1000 }),
    event(at(2026, 12, 15, 8, 5), 2, 'assistant/attempt', {}),
  ]
  const own = [usageEvent(at(2026, 12, 15, 9), 3, { inputTokens: 50 })]
  assert.deepEqual(foldSessionEvents([...inherited, ...own], 2, TODAY), { tokens: 50, success: 1, failure: 0, maxSeq: 3 })
})

test('foldSessionEvents treats an invalid inheritedEventCount as 0', () => {
  const events = [usageEvent(at(2026, 12, 15, 9), 3, { inputTokens: 50 })]
  for (const bad of [undefined, null, -2, NaN, '2', 1.5]) {
    assert.deepEqual(foldSessionEvents(events, bad, TODAY), { tokens: 50, success: 1, failure: 0, maxSeq: 3 })
  }
})

test('foldSessionEvents ignores malformed events and unusable times', () => {
  const events = [
    null,
    42,
    { type: 'assistant/message', seq: 4, time: at(2026, 12, 15, 10) }, // no data at all
    { type: 'assistant/message', seq: 5, time: 'not-a-date', data: {} },
    usageEvent(at(2026, 12, 15, 10), 6, { inputTokens: 11 }),
  ]
  assert.deepEqual(foldSessionEvents(events, 0, TODAY), { tokens: 11, success: 2, failure: 0, maxSeq: 6 })
})

test('foldSessionEvents returns an empty fold for a non-array log', () => {
  for (const bad of [null, undefined, 'x', {}]) {
    assert.deepEqual(foldSessionEvents(bad, 0, TODAY), { tokens: 0, success: 0, failure: 0, maxSeq: null })
  }
})

test('foldSessionEventsByDay buckets by the local day and keeps only the window', () => {
  const events = [
    usageEvent(at(2026, 12, 9, 22), 1, { inputTokens: 100 }), // before the window
    usageEvent(at(2026, 12, 10, 8), 2, { inputTokens: 10 }),
    event(at(2026, 12, 10, 9), 3, 'assistant/attempt', {}), // a failure on the same day
    usageEvent(at(2026, 12, 15, 10), 4, { inputTokens: 7 }), // after midnight rollover day
    usageEvent(at(2026, 12, 16, 1), 5, { inputTokens: 999 }), // after the window
  ]
  const fold = foldSessionEventsByDay(events, 0, '2026-12-10', '2026-12-15')
  assert.deepEqual(fold.days, {
    '2026-12-10': { tokens: 10, success: 1, failure: 1 },
    '2026-12-15': { tokens: 7, success: 1, failure: 0 },
  })
  assert.equal(fold.maxSeq, 5) // spans every non-inherited event, in and out of the window
})

test('foldSessionEventsByDay skips inherited events and ignores unusable input', () => {
  const inherited = [usageEvent(at(2026, 12, 15, 8), 1, { inputTokens: 1000 })]
  const own = [usageEvent(at(2026, 12, 15, 9), 3, { inputTokens: 50 })]
  const fold = foldSessionEventsByDay([...inherited, ...own], 1, '2026-12-15', '2026-12-15')
  assert.deepEqual(fold.days, { '2026-12-15': { tokens: 50, success: 1, failure: 0 } })
  assert.equal(fold.maxSeq, 3)
  for (const bad of [null, undefined, 'x', {}]) {
    assert.deepEqual(foldSessionEventsByDay(bad, 0, '2026-12-15', '2026-12-15'), { days: {}, maxSeq: null })
  }
})

test('foldSessionEventsByDay treats an unusable window bound as open-ended', () => {
  const events = [usageEvent(at(2026, 12, 10, 8), 1, { inputTokens: 10 })]
  // a missing `to` keeps everything from `from` on; a missing `from` the same
  assert.deepEqual(foldSessionEventsByDay(events, 0, '2026-12-10', undefined).days, {
    '2026-12-10': { tokens: 10, success: 1, failure: 0 },
  })
  assert.deepEqual(foldSessionEventsByDay(events, 0, undefined, '2026-12-09').days, {})
  assert.deepEqual(foldSessionEventsByDay(events, 0, undefined, undefined).days, {
    '2026-12-10': { tokens: 10, success: 1, failure: 0 },
  })
})

function fakeController(items) {
  const calls = []
  return {
    calls,
    list: async (arg, signal) => {
      calls.push({ arg, aborted: signal ? signal.aborted : undefined })
      return { items }
    },
  }
}

function fakeQuery(snapshots) {
  const calls = []
  return {
    calls,
    readSession: async (id) => {
      calls.push(id)
      const snapshot = snapshots[id]
      if (snapshot instanceof Error) throw snapshot
      return snapshot
    },
  }
}

const summary = (sessionId, updatedAt, extra = {}) => ({
  sessionId,
  updatedAt,
  blank: false,
  origin: 'user',
  ...extra,
})

test('backfillToday folds today sessions only, includes subagents, isolates read failures', async () => {
  const controller = fakeController([
    summary('s-old', at(2026, 12, 14, 23).getTime()),
    summary('s-a', at(2026, 12, 15, 10).getTime()),
    summary('s-b', at(2026, 12, 15, 11).getTime(), { origin: 'subagent' }),
    summary('s-blank', at(2026, 12, 15, 12).getTime(), { blank: true }),
    summary('s-fail', at(2026, 12, 15, 12, 30).getTime()),
  ])
  const query = fakeQuery({
    's-a': {
      inheritedEventCount: 1,
      events: [
        usageEvent(at(2026, 12, 15, 9), 1, { inputTokens: 1000 }), // inherited copy of the parent
        usageEvent(at(2026, 12, 15, 10), 5, { inputTokens: 60 }),
        usageEvent(at(2026, 12, 15, 10, 1), 8, undefined, 'turn/end'),
      ],
    },
    's-b': {
      inheritedEventCount: 0,
      events: [
        usageEvent(at(2026, 12, 15, 11), 2, { inputTokens: 40 }),
        event(at(2026, 12, 15, 11, 1), 4, 'assistant/attempt', {}), // one failure
        event(at(2026, 12, 15, 11, 2), 5, 'session/title-llm-request', {}), // one success
      ],
    },
    's-fail': new Error('log unreadable'),
  })
  const warnings = []
  const result = await backfillToday({
    controller,
    query,
    todayKey: TODAY,
    signal: new AbortController().signal,
    log: (...parts) => warnings.push(parts),
  })
  assert.deepEqual(controller.calls, [{ arg: {}, aborted: false }])
  assert.deepEqual(query.calls, ['s-a', 's-b', 's-fail'])
  assert.equal(result.ok, true)
  assert.equal(result.tokens, 100)
  assert.equal(result.success, 3)
  assert.equal(result.failure, 1)
  assert.deepEqual(result.maxSeqBySession, { 's-a': 8, 's-b': 5 })
  assert.equal(warnings.length, 1) // only the failed read warned
})

test('backfillToday is cancelled by an already-aborted signal without any read', async () => {
  const controller = fakeController([summary('s-a', at(2026, 12, 15, 10).getTime())])
  const query = fakeQuery({ 's-a': { inheritedEventCount: 0, events: [] } })
  const abort = new AbortController()
  abort.abort()
  const result = await backfillToday({
    controller,
    query,
    todayKey: TODAY,
    signal: abort.signal,
    log: () => {},
  })
  assert.equal(result.ok, false)
  assert.equal(result.tokens, 0)
  assert.equal(result.success, 0)
  assert.equal(result.failure, 0)
  assert.deepEqual(query.calls, [])
})

test('backfillToday silently skips when the optional services are missing', async () => {
  for (const services of [
    {},
    { controller: {}, query: { readSession: async () => ({}) } },
    { controller: { list: async () => ({ items: [] }) }, query: {} },
    { controller: { list: async () => ({ items: [] }) }, query: { readSession: 'no' } },
  ]) {
    const result = await backfillToday({ ...services, todayKey: TODAY, signal: undefined, log: () => {} })
    assert.equal(result.ok, false)
    assert.equal(result.tokens, 0)
    assert.equal(result.success, 0)
    assert.equal(result.failure, 0)
    assert.deepEqual(result.maxSeqBySession, {})
  }
})

test('backfillToday warns and soft-fails when listing throws', async () => {
  const controller = { list: async () => { throw new Error('list boom') } }
  const query = fakeQuery({})
  const warnings = []
  const result = await backfillToday({
    controller,
    query,
    todayKey: TODAY,
    signal: new AbortController().signal,
    log: (...parts) => warnings.push(parts),
  })
  assert.equal(result.ok, false)
  assert.equal(result.tokens, 0)
  assert.equal(result.success, 0)
  assert.equal(result.failure, 0)
  assert.equal(warnings.length, 1)
})

test('backfillToday keeps at most the requested concurrency', async () => {
  const items = Array.from({ length: 9 }, (_, i) => summary(`s-${i}`, at(2026, 12, 15, 10).getTime()))
  const controller = fakeController(items)
  let inFlight = 0
  let peak = 0
  const query = {
    readSession: async () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      return { inheritedEventCount: 0, events: [] }
    },
  }
  const result = await backfillToday({
    controller,
    query,
    todayKey: TODAY,
    signal: new AbortController().signal,
    concurrency: 3,
    log: () => {},
  })
  assert.equal(result.ok, true)
  assert.ok(peak <= 3, `expected concurrency <= 3, saw ${peak}`)
})

test('backfillToday matches sessions by the local calendar day of updatedAt', async () => {
  // updatedAt carries a full timestamp; only its local calendar day decides.
  const controller = fakeController([summary('s-a', at(2026, 12, 15, 0, 0, 0, 1).getTime())])
  const query = fakeQuery({ 's-a': { inheritedEventCount: 0, events: [usageEvent(at(2026, 12, 15, 6), 1, { inputTokens: 3 })] } })
  const result = await backfillToday({
    controller,
    query,
    todayKey: localDateKey(at(2026, 12, 15, 12)),
    signal: new AbortController().signal,
    log: () => {},
  })
  assert.equal(result.ok, true)
  assert.equal(result.tokens, 3)
  assert.equal(result.success, 1)
})

test('backfillRange folds a multi-day window, candidates filtered by updatedAt inside it', async () => {
  const controller = fakeController([
    summary('s-window', at(2026, 12, 12, 10).getTime()),
    summary('s-before', at(2026, 12, 9, 10).getTime()), // updatedAt before the window
    summary('s-after', at(2026, 12, 16, 10).getTime()), // updatedAt after the window
    summary('s-blank', at(2026, 12, 12, 11).getTime(), { blank: true }),
    summary('s-sub', at(2026, 12, 15, 11).getTime(), { origin: 'subagent' }),
    summary('s-fail', at(2026, 12, 13, 10).getTime()),
  ])
  const query = fakeQuery({
    's-window': {
      inheritedEventCount: 1,
      events: [
        usageEvent(at(2026, 12, 10, 9), 1, { inputTokens: 500 }), // inherited copy
        usageEvent(at(2026, 12, 10, 10), 2, { inputTokens: 100 }),
        usageEvent(at(2026, 12, 9, 10), 3, { inputTokens: 999 }), // event day outside the window
      ],
    },
    's-sub': {
      inheritedEventCount: 0,
      events: [
        usageEvent(at(2026, 12, 15, 11), 2, { inputTokens: 40 }),
        event(at(2026, 12, 15, 11, 1), 3, 'assistant/attempt', {}),
      ],
    },
    's-fail': new Error('log unreadable'),
  })
  const warnings = []
  const result = await backfillRange({
    controller,
    query,
    fromKey: '2026-12-10',
    toKey: '2026-12-15',
    signal: new AbortController().signal,
    log: (...parts) => warnings.push(parts),
  })
  assert.deepEqual(query.calls, ['s-window', 's-sub', 's-fail'])
  assert.equal(result.ok, true)
  assert.equal(result.fromKey, '2026-12-10')
  assert.equal(result.toKey, '2026-12-15')
  assert.deepEqual(result.days, {
    '2026-12-10': { tokens: 100, success: 1, failure: 0 },
    '2026-12-15': { tokens: 40, success: 1, failure: 1 },
  })
  assert.deepEqual(result.maxSeqBySession, { 's-window': 3, 's-sub': 3 })
  assert.equal(warnings.length, 1) // only the failed read warned
})

test('backfillRange soft-fails on abort, missing services and failed listings', async () => {
  const good = { controller: fakeController([summary('s', at(2026, 12, 12, 10).getTime())]), query: fakeQuery({}) }
  // aborted before the walk: nothing is read
  const abort = new AbortController()
  abort.abort()
  const aborted = await backfillRange({
    ...good,
    fromKey: '2026-12-10',
    toKey: '2026-12-15',
    signal: abort.signal,
    log: () => {},
  })
  assert.equal(aborted.ok, false)
  assert.deepEqual(good.query.calls, [])
  // missing or unusable service pair
  for (const services of [{}, { controller: {} }, { query: { readSession: async () => ({}) } }]) {
    const result = await backfillRange({ ...services, fromKey: '2026-12-10', toKey: '2026-12-15', signal: undefined, log: () => {} })
    assert.equal(result.ok, false)
    assert.deepEqual(result.days, {})
  }
  // listing failure warns and soft-fails
  const warnings = []
  const failing = await backfillRange({
    controller: { list: async () => { throw new Error('list boom') } },
    query: fakeQuery({}),
    fromKey: '2026-12-10',
    toKey: '2026-12-15',
    signal: new AbortController().signal,
    log: (...parts) => warnings.push(parts),
  })
  assert.equal(failing.ok, false)
  assert.equal(warnings.length, 1)
})

test('backfillToday stays a single-day fold over the range helper', async () => {
  const controller = fakeController([summary('s', at(2026, 12, 15, 10).getTime())])
  const query = fakeQuery({
    's': {
      inheritedEventCount: 0,
      events: [
        usageEvent(at(2026, 12, 14, 23), 1, { inputTokens: 999 }),
        usageEvent(at(2026, 12, 15, 10), 2, { inputTokens: 60 }),
      ],
    },
  })
  const result = await backfillToday({
    controller,
    query,
    todayKey: TODAY,
    signal: new AbortController().signal,
    log: () => {},
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result, { ok: true, tokens: 60, success: 1, failure: 0, maxSeqBySession: { s: 2 } })
})
