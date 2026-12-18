import { test } from 'node:test'
import assert from 'node:assert/strict'

import { reconcilePass, COUNTING_EVENT_TYPES } from '../host/reconcile.js'
import { emptyLedger, localDateKey, shiftDateKey } from '../host/ledger.js'

const NOW = new Date()
const TODAY = localDateKey(NOW)
const day = (delta) => shiftDateKey(TODAY, delta)
const atDay = (delta, h = 12) => {
  const [y, m, d] = day(delta).split('-').map(Number)
  return new Date(y, m - 1, d, h)
}
const usageEvent = (time, seq, input, type = 'assistant/message') => ({
  type,
  time,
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
const entry = (updatedAt, maxSeq, days = {}) => ({ updatedAt, maxSeq, days: days })

function fakeController(items, calls = []) {
  return {
    calls,
    list: async (arg, signal) => {
      calls.push({ arg, aborted: signal ? signal.aborted : undefined })
      return { items }
    },
  }
}

function fakeQuery({ snapshots = {}, listEvents, calls = [], listCalls = [], warnings = [] } = {}) {
  const query = {
    calls,
    listCalls,
    readSession: async (id) => {
      calls.push(id)
      const snapshot = snapshots[id]
      if (snapshot instanceof Error) throw snapshot
      return snapshot
    },
  }
  if (listEvents !== undefined) {
    query.listEvents = async (id) => {
      listCalls.push(id)
      const value = typeof listEvents === 'function' ? listEvents(id) : listEvents
      if (value instanceof Error) throw value
      return value
    }
  }
  query.warnings = warnings
  return query
}

const baseState = (sessions) => ({ version: 5, sessions, days: {} })

test('incremental reconcile skips unchanged updatedAt without listEvents or readSession', async () => {
  const updatedAt = atDay(0).getTime()
  const listCalls = []
  const readCalls = []
  const controller = fakeController([summary('s1', updatedAt)])
  const query = fakeQuery({
    snapshots: { s1: { inheritedEventCount: 0, events: [] } },
    listEvents: [],
    calls: readCalls,
    listCalls,
  })
  const result = await reconcilePass({
    state: baseState({ s1: entry(updatedAt, 5, { [TODAY]: { tokens: 10, success: 1, failure: 0 } }) }),
    mode: 'incremental',
    controller,
    query,
    todayKey: TODAY,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.skipped, ['s1'])
  assert.deepEqual(result.sessions, {})
  assert.deepEqual(result.metadata, {})
  assert.deepEqual(listCalls, [])
  assert.deepEqual(readCalls, [])
  assert.deepEqual(controller.calls, [{ arg: {}, aborted: undefined }])
})

test('incremental reconcile reads a snapshot when updatedAt changed and replaces the partition data', async () => {
  const oldUpdatedAt = atDay(0, 9).getTime()
  const newUpdatedAt = atDay(0, 10).getTime()
  const controller = fakeController([summary('s1', newUpdatedAt)])
  const query = fakeQuery({
    snapshots: {
      s1: {
        inheritedEventCount: 1,
        events: [
          usageEvent(atDay(0, 8), 1, 1000), // inherited, skipped
          usageEvent(atDay(0, 9), 5, 60),
          usageEvent(atDay(0, 9), 8, 40),
        ],
      },
    },
  })
  const result = await reconcilePass({
    state: baseState({ s1: entry(oldUpdatedAt, 5, { [TODAY]: { tokens: 10, success: 9, failure: 0 } }) }),
    mode: 'incremental',
    controller,
    query,
    todayKey: TODAY,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(query.calls, ['s1'])
  assert.deepEqual(result.sessions.s1, {
    updatedAt: newUpdatedAt,
    maxSeq: 8,
    days: { [TODAY]: { tokens: 100, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 2, failure: 0 } },
  })
  assert.deepEqual(result.failures, [])
})

test('listEvents shortcut updates only metadata when no new counting-type event exists', async () => {
  const updatedAt = atDay(0, 10).getTime()
  const readCalls = []
  const listCalls = []
  const controller = fakeController([summary('s1', updatedAt)])
  const records = [
    { sessionId: 's1', seq: 1, type: 'assistant/message', time: 1 },
    { sessionId: 's1', seq: 5, type: 'assistant/message', time: 2 },
    { sessionId: 's1', seq: 6, type: 'turn/end', time: 3 },
    { sessionId: 's1', seq: 7, type: 'llm/retry', time: 4 },
  ]
  const query = fakeQuery({ snapshots: {}, listEvents: records, calls: readCalls, listCalls })
  const result = await reconcilePass({
    state: baseState({ s1: entry(100, 5, { [TODAY]: { tokens: 50, success: 2, failure: 0 } }) }),
    mode: 'incremental',
    controller,
    query,
    todayKey: TODAY,
  })
  assert.deepEqual(listCalls, ['s1'])
  assert.deepEqual(readCalls, [])
  assert.deepEqual(result.metadata, { s1: { updatedAt: updatedAt, maxSeq: 7 } })
  assert.deepEqual(result.sessions, {})
})

test('any new counting-type event (including data-less compaction types) forces a snapshot read', async () => {
  const updatedAt = atDay(0, 10).getTime()
  for (const type of COUNTING_EVENT_TYPES) {
    const readCalls = []
    const listCalls = []
    const controller = fakeController([summary('s1', updatedAt)])
    const query = fakeQuery({
      snapshots: { s1: { inheritedEventCount: 0, events: [usageEvent(atDay(0, 10), 6, 20, type)] } },
      listEvents: [
        { sessionId: 's1', seq: 1, type: 'assistant/message', time: 1 },
        { sessionId: 's1', seq: 6, type, time: 2 }, // no data in metadata
      ],
      calls: readCalls,
      listCalls,
    })
    const result = await reconcilePass({
      state: baseState({ s1: entry(100, 5, { [TODAY]: { tokens: 50, success: 2, failure: 0 } }) }),
      mode: 'incremental',
      controller,
      query,
      todayKey: TODAY,
    })
    assert.deepEqual(listCalls, ['s1'], type)
    assert.deepEqual(readCalls, ['s1'], type)
    assert.ok(result.sessions.s1, type)
  }
})

test('listEvents throwing or returning unusable metadata falls back to readSession', async () => {
  const updatedAt = atDay(0, 10).getTime()
  for (const listEvents of [
    new Error('listEvents boom'),
    'not-an-array',
    [{ sessionId: 's1', seq: '6', type: 'turn/end', time: 1 }],
    [null],
    [{ sessionId: 's1', seq: 6, type: 42, time: 1 }],
  ]) {
    const readCalls = []
    const listCalls = []
    const warnings = []
    const controller = fakeController([summary('s1', updatedAt)])
    const query = fakeQuery({
      snapshots: { s1: { inheritedEventCount: 0, events: [usageEvent(atDay(0, 10), 6, 20)] } },
      listEvents,
      calls: readCalls,
      listCalls,
      warnings,
    })
    const result = await reconcilePass({
      state: baseState({ s1: entry(100, 5, {}) }),
      mode: 'incremental',
      controller,
      query,
      todayKey: TODAY,
      log: (...parts) => warnings.push(parts),
    })
    assert.deepEqual(listCalls, ['s1'])
    assert.deepEqual(readCalls, ['s1'])
    assert.equal(result.sessions.s1.maxSeq, 6)
    if (listEvents instanceof Error) assert.equal(warnings.length, 1)
  }
})

test('no listEvents function reads the full snapshot normally', async () => {
  const updatedAt = atDay(0, 10).getTime()
  const readCalls = []
  const controller = fakeController([summary('s1', updatedAt)])
  const query = fakeQuery({
    snapshots: { s1: { inheritedEventCount: 0, events: [usageEvent(atDay(0, 10), 6, 20)] } },
    calls: readCalls,
  })
  const result = await reconcilePass({
    state: baseState({ s1: entry(100, 5, {}) }),
    mode: 'incremental',
    controller,
    query,
    todayKey: TODAY,
  })
  assert.deepEqual(readCalls, ['s1'])
  assert.equal(result.sessions.s1.maxSeq, 6)
  assert.equal(result.metadata.s1, undefined)
})

test('truncation signs (metadata maxSeq below entry maxSeq or empty metadata) force a snapshot read', async () => {
  const updatedAt = atDay(0, 10).getTime()
  for (const records of [
    [{ sessionId: 's1', seq: 4, type: 'turn/end', time: 1 }],
    [],
  ]) {
    const readCalls = []
    const listCalls = []
    const controller = fakeController([summary('s1', updatedAt)])
    const query = fakeQuery({
      snapshots: { s1: { inheritedEventCount: 0, events: [] } },
      listEvents: records,
      calls: readCalls,
      listCalls,
    })
    await reconcilePass({
      state: baseState({ s1: entry(100, 5, {}) }),
      mode: 'incremental',
      controller,
      query,
      todayKey: TODAY,
    })
    assert.deepEqual(listCalls, ['s1'])
    assert.deepEqual(readCalls, ['s1'])
  }
})

test('counting-type metadata at or below entry.maxSeq does not force a snapshot; later non-counting events update metadata', async () => {
  const updatedAt = atDay(0, 10).getTime()
  const readCalls = []
  const listCalls = []
  const metadataCalls = []
  const controller = fakeController([summary('s1', updatedAt)])
  const query = fakeQuery({
    snapshots: { s1: { inheritedEventCount: 0, events: [] } },
    listEvents: [
      { sessionId: 's1', seq: 1, type: 'assistant/message', time: 1 },
      { sessionId: 's1', seq: 5, type: 'assistant/message', time: 2 }, // at cutoff, not new
      { sessionId: 's1', seq: 8, type: 'turn/end', time: 3 },
    ],
    calls: readCalls,
    listCalls,
  })
  const result = await reconcilePass({
    state: baseState({ s1: entry(100, 5, { [TODAY]: { tokens: 50, success: 2, failure: 0 } }) }),
    mode: 'incremental',
    controller,
    query,
    todayKey: TODAY,
    onMetadata: (id, meta) => metadataCalls.push([id, meta]),
  })
  assert.deepEqual(listCalls, ['s1'])
  assert.deepEqual(readCalls, [])
  assert.deepEqual(result.metadata, { s1: { updatedAt, maxSeq: 8 } })
  assert.deepEqual(metadataCalls, [['s1', { updatedAt, maxSeq: 8 }]])
  assert.deepEqual(result.sessions, {})
})

test('a malformed record after a new counting event still falls back to a snapshot read', async () => {
  const updatedAt = atDay(0, 10).getTime()
  const readCalls = []
  const listCalls = []
  const controller = fakeController([summary('s1', updatedAt)])
  const query = fakeQuery({
    snapshots: { s1: { inheritedEventCount: 0, events: [usageEvent(atDay(0, 10), 6, 20)] } },
    listEvents: [
      { sessionId: 's1', seq: 6, type: 'assistant/message', time: 1 },
      { sessionId: 's1', seq: '7', type: 'turn/end', time: 2 },
    ],
    calls: readCalls,
    listCalls,
  })
  const result = await reconcilePass({
    state: baseState({ s1: entry(100, 5, {}) }),
    mode: 'incremental',
    controller,
    query,
    todayKey: TODAY,
  })
  assert.deepEqual(listCalls, ['s1'])
  assert.deepEqual(readCalls, ['s1'])
  assert.equal(result.sessions.s1.maxSeq, 6)
  assert.deepEqual(result.metadata, {})
})

test('abort while listEvents resolves prevents a snapshot read even when a new counting event exists', async () => {
  const abort = new AbortController()
  const updatedAt = atDay(0, 10).getTime()
  const readCalls = []
  const controller = fakeController([summary('s1', updatedAt)])
  const query = fakeQuery({
    snapshots: { s1: { inheritedEventCount: 0, events: [usageEvent(atDay(0, 10), 6, 20)] } },
    calls: readCalls,
  })
  query.listEvents = async () => {
    abort.abort()
    return [
      { sessionId: 's1', seq: 5, type: 'turn/end', time: 1 },
      { sessionId: 's1', seq: 6, type: 'assistant/message', time: 2 },
    ]
  }
  const result = await reconcilePass({
    state: baseState({ s1: entry(100, 5, { [TODAY]: { tokens: 50, success: 2, failure: 0 } }) }),
    mode: 'incremental',
    controller,
    query,
    todayKey: TODAY,
    signal: abort.signal,
  })
  assert.deepEqual(readCalls, [])
  assert.equal(result.aborted, true)
  assert.equal(result.ok, false)
  assert.deepEqual(result.metadata, {})
  assert.deepEqual(result.sessions, {})
})

test('an entry without trusted snapshot metadata (live-created, updatedAt null) never uses the shortcut', async () => {
  const updatedAt = atDay(0, 10).getTime()
  const readCalls = []
  const listCalls = []
  const controller = fakeController([summary('s1', updatedAt)])
  const query = fakeQuery({
    snapshots: { s1: { inheritedEventCount: 0, events: [usageEvent(atDay(0, 10), 6, 20)] } },
    listEvents: [{ sessionId: 's1', seq: 6, type: 'turn/end', time: 1 }],
    calls: readCalls,
    listCalls,
  })
  await reconcilePass({
    state: baseState({ s1: entry(null, 5, { [TODAY]: { tokens: 5, success: 1, failure: 0 } }) }),
    mode: 'incremental',
    controller,
    query,
    todayKey: TODAY,
  })
  assert.deepEqual(listCalls, [])
  assert.deepEqual(readCalls, ['s1'])
})

test('metadata shortcut requires a finite entry.maxSeq; otherwise it reads the full snapshot', async () => {
  const updatedAt = atDay(0, 10).getTime()
  for (const maxSeq of [null, undefined, '5', Infinity]) {
    const readCalls = []
    const listCalls = []
    const controller = fakeController([summary('s1', updatedAt)])
    const query = fakeQuery({
      snapshots: { s1: { inheritedEventCount: 0, events: [] } },
      listEvents: [{ sessionId: 's1', seq: 1, type: 'turn/end', time: 1 }],
      calls: readCalls,
      listCalls,
    })
    const result = await reconcilePass({
      state: baseState({
        s1: entry(100, maxSeq, { [TODAY]: { tokens: 5, success: 1, failure: 0 } }),
      }),
      mode: 'incremental',
      controller,
      query,
      todayKey: TODAY,
    })
    assert.deepEqual(listCalls, [], `maxSeq=${String(maxSeq)}`)
    assert.deepEqual(readCalls, ['s1'], `maxSeq=${String(maxSeq)}`)
    assert.deepEqual(result.metadata, {}, `maxSeq=${String(maxSeq)}`)
    assert.deepEqual(result.sessions.s1.days, {}, `maxSeq=${String(maxSeq)}`)
  }
})

test('single session failures are isolated and invalid snapshots are failures', async () => {
  const updatedAt = atDay(0, 10).getTime()
  const controller = fakeController([
    summary('s-good', updatedAt),
    summary('s-throw', updatedAt),
    summary('s-invalid', updatedAt),
    summary('s-null', updatedAt),
  ])
  const warnings = []
  const query = fakeQuery({
    snapshots: {
      's-good': { inheritedEventCount: 0, events: [usageEvent(atDay(0, 10), 1, 10)] },
      's-throw': new Error('unreadable'),
      's-invalid': { inheritedEventCount: 0, events: 'not-array' },
      's-null': null,
    },
  })
  const result = await reconcilePass({
    state: baseState({}),
    mode: 'incremental',
    controller,
    query,
    todayKey: TODAY,
    log: (...parts) => warnings.push(parts),
  })
  assert.equal(result.ok, true)
  assert.ok(result.sessions['s-good'])
  assert.deepEqual(result.failures.map((failure) => failure.sessionId).sort(), ['s-invalid', 's-null', 's-throw'])
  assert.equal(result.sessions['s-throw'], undefined)
  assert.equal(warnings.length, 3) // one warn per failed/invalid read
})

test('candidate filtering: window updatedAt, non-blank, subagents included, unusable rows skipped', async () => {
  const controller = fakeController([
    summary('s-window', atDay(-6, 0).getTime()),
    summary('s-today', atDay(0, 23).getTime()),
    summary('s-before', atDay(-7, 23).getTime()),
    summary('s-future', atDay(1, 0).getTime()),
    summary('s-blank', atDay(0).getTime(), { blank: true }),
    summary('s-sub', atDay(0).getTime(), { origin: 'subagent' }),
    { updatedAt: atDay(0).getTime(), blank: false },
    null,
    'garbage',
    summary('s-bad-time', 'not-a-date'),
  ])
  const query = fakeQuery({
    snapshots: {
      's-window': { inheritedEventCount: 0, events: [] },
      's-today': { inheritedEventCount: 0, events: [] },
      's-sub': { inheritedEventCount: 0, events: [] },
      's-bad-time': { inheritedEventCount: 0, events: [] },
    },
  })
  await reconcilePass({
    state: baseState({}),
    mode: 'fresh',
    controller,
    query,
    todayKey: TODAY,
  })
  assert.deepEqual(query.calls.sort(), ['s-sub', 's-today', 's-window'])
})

test('fresh and legacy full rebuilds read every candidate snapshot and never call listEvents', async () => {
  const updatedAt = atDay(0, 10).getTime()
  for (const mode of ['fresh', 'legacy']) {
    const readCalls = []
    const listCalls = []
    const controller = fakeController([summary('s1', updatedAt), summary('s2', updatedAt)])
    const query = fakeQuery({
      snapshots: {
        s1: { inheritedEventCount: 1, events: [usageEvent(atDay(0, 9), 1, 999), usageEvent(atDay(0, 10), 3, 10)] },
        s2: { inheritedEventCount: 0, events: [usageEvent(atDay(0, 10), 2, 20, 'assistant/attempt')] },
      },
      listEvents: [],
      calls: readCalls,
      listCalls,
    })
    const result = await reconcilePass({
      state: baseState({ s1: entry(updatedAt, 3, {}) }), // even an unchanged entry must be rebuilt
      mode,
      controller,
      query,
      todayKey: TODAY,
    })
    assert.deepEqual(readCalls.sort(), ['s1', 's2'], mode)
    assert.deepEqual(listCalls, [], mode)
    assert.deepEqual(result.sessions.s1, {
      updatedAt,
      maxSeq: 3,
      days: { [TODAY]: { tokens: 10, inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 1, failure: 0 } },
    })
    assert.deepEqual(result.sessions.s2.days[TODAY], { tokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 0, failure: 1 })
  }
})

test('missing services soft-fail as unavailable and listing failures as listingFailed', async () => {
  for (const services of [
    {},
    { controller: {}, query: { readSession: async () => ({}) } },
    { controller: { list: async () => ({ items: [] }) }, query: {} },
    { controller: { list: async () => ({ items: [] }) }, query: { readSession: 'no' } },
  ]) {
    const result = await reconcilePass({ mode: 'incremental', todayKey: TODAY, ...services })
    assert.equal(result.ok, false)
    assert.equal(result.unavailable, true)
    assert.equal(result.listingFailed, false)
  }
  const warnings = []
  const failed = await reconcilePass({
    mode: 'incremental',
    todayKey: TODAY,
    controller: { list: async () => { throw new Error('list boom') } },
    query: { readSession: async () => ({ events: [] }) },
    log: (...parts) => warnings.push(parts),
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.listingFailed, true)
  assert.equal(failed.unavailable, false)
  assert.equal(warnings.length, 1)
})

test('abort before listing makes no service calls; abort during reads stops further reads', async () => {
  const abortedController = fakeController([summary('s', atDay(0).getTime())])
  const abortedQuery = fakeQuery({ snapshots: { s: { events: [] } } })
  const pre = new AbortController()
  pre.abort()
  const preResult = await reconcilePass({
    mode: 'incremental',
    controller: abortedController,
    query: abortedQuery,
    todayKey: TODAY,
    signal: pre.signal,
  })
  assert.equal(preResult.aborted, true)
  assert.equal(preResult.ok, false)
  assert.deepEqual(abortedController.calls, [])
  assert.deepEqual(abortedQuery.calls, [])

  const abort = new AbortController()
  const readCalls = []
  const items = ['s1', 's2', 's3'].map((id) => summary(id, atDay(0).getTime()))
  const controller = fakeController(items)
  const query = {
    readSession: async (id) => {
      readCalls.push(id)
      abort.abort()
      return { inheritedEventCount: 0, events: [] }
    },
  }
  const result = await reconcilePass({
    mode: 'fresh',
    controller,
    query,
    todayKey: TODAY,
    signal: abort.signal,
    concurrency: 1,
  })
  assert.equal(result.aborted, true)
  assert.equal(result.ok, false)
  assert.deepEqual(readCalls, ['s1'])
})

test('reconcilePass enforces concurrency and reports window bounds', async () => {
  const items = Array.from({ length: 9 }, (_, i) => summary(`s-${i}`, atDay(0).getTime()))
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
  const result = await reconcilePass({
    mode: 'fresh',
    controller,
    query,
    todayKey: TODAY,
    concurrency: 3,
  })
  assert.equal(result.ok, true)
  assert.equal(result.fromKey, day(-6))
  assert.equal(result.toKey, TODAY)
  assert.ok(peak <= 3, `expected peak <= 3, saw ${peak}`)
  assert.equal(Object.keys(result.sessions).length, 9)
})

test('incremental callbacks fire as sessions settle, and failures do not stop other callbacks', async () => {
  const updatedAt = atDay(0, 10).getTime()
  const applied = []
  const metadata = []
  const controller = fakeController([
    summary('s1', updatedAt),
    summary('s2', updatedAt),
    summary('s3', updatedAt),
  ])
  const query = fakeQuery({
    snapshots: {
      s1: { inheritedEventCount: 0, events: [usageEvent(atDay(0, 10), 2, 10)] },
      s2: new Error('boom'),
      s3: { inheritedEventCount: 0, events: [usageEvent(atDay(0, 10), 4, 20)] },
    },
    listEvents: [{ sessionId: 's1', seq: 5, type: 'turn/end', time: 1 }],
  })
  // s1 has updatedAt change and listEvents metadata shows only a non-counting
  // new event -> metadata callback; s2 fails; s3 metadata exists too but we
  // make listEvents throw for it via a custom function.
  query.listEvents = async (id) => {
    if (id === 's1') return [{ sessionId: 's1', seq: 3, type: 'turn/end', time: 1 }]
    throw new Error('no metadata')
  }
  const result = await reconcilePass({
    state: baseState({ s1: entry(100, 2, {}) }),
    mode: 'incremental',
    controller,
    query,
    todayKey: TODAY,
    log: () => {},
    onSession: (id, entryValue) => applied.push([id, entryValue.maxSeq]),
    onMetadata: (id, meta) => metadata.push([id, meta.maxSeq]),
  })
  assert.deepEqual(metadata, [['s1', 3]])
  assert.deepEqual(applied.map(([id]) => id).sort(), ['s3'])
  assert.deepEqual(result.failures.map((failure) => failure.sessionId), ['s2'])
})
