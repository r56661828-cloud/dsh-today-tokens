import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'

import { makeTodayRoute, TODAY_ROUTE_PATH } from '../host/routes.js'
import { apply, resolveDshHome } from '../index.js'
import { TodayTokensLedger } from '../host/store.js'
import { localDateKey, shiftDateKey, SYNTHETIC_SESSION_ID } from '../host/ledger.js'

const NOW = new Date()
const TODAY = localDateKey(NOW)
const day = (delta) => shiftDateKey(TODAY, delta)
const nowMs = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 10).getTime()

function fakeRes() {
  const res = {
    statusCode: 0,
    headers: null,
    body: '',
  }
  res.writeHead = (status, headers) => {
    res.statusCode = status
    res.headers = headers
  }
  res.end = (payload) => {
    res.body = payload
  }
  return res
}

const json = (res) => JSON.parse(res.body)

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-today-tokens-route-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeLedger(file, value) {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}

function initializedLedger(t, body, options = {}) {
  const dir = tempDir(t)
  const file = join(dir, 'ledger.json')
  writeLedger(file, body)
  const ledger = new TodayTokensLedger(file, options)
  ledger.load()
  return ledger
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
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

const summary = (sessionId, updatedAt) => ({ sessionId, updatedAt, blank: false, origin: 'user' })

test('makeTodayRoute shape: exact, auth required, well-known path', () => {
  const route = makeTodayRoute(new TodayTokensLedger(join(tmpdir(), 'unused.json')))
  assert.equal(route.kind, 'exact')
  assert.equal(route.auth, 'required')
  assert.equal(route.path, TODAY_ROUTE_PATH)
  assert.equal(TODAY_ROUTE_PATH, '/api/dsh-today-tokens/today')
})

test('GET as owner returns the today snapshot with tokens, calls and no-store', async (t) => {
  const ledger = initializedLedger(t, {
    version: 5,
    sessions: {
      s: {
        updatedAt: nowMs,
        maxSeq: 2,
        days: { [TODAY]: { tokens: 123, success: 2, failure: 1 } },
      },
    },
  })
  const route = makeTodayRoute(ledger)
  const res = fakeRes()
  await route.handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['cache-control'], 'no-store')
  const body = json(res)
  assert.deepEqual(
    { ok: body.ok, date: body.date, tokens: body.tokens, calls: body.calls, success: body.success, failure: body.failure },
    { ok: true, date: TODAY, tokens: 123, calls: 3, success: 2, failure: 1 },
  )
  assert.equal(body.days.length, 7)
  assert.equal(body.days[6].date, TODAY)
  assert.deepEqual(body.days[6], {
    date: TODAY, tokens: 123, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 3, success: 2, failure: 1,
  })
  for (let index = 0; index < 6; index += 1) {
    assert.deepEqual(body.days[index], {
      date: day(index - 6),
      tokens: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      calls: 0,
      success: 0,
      failure: 0,
    })
  }
  ledger.dispose()
})

test('non-owner peers get 403, non-GET gets 405, and owner check wins', async () => {
  const route = makeTodayRoute(new TodayTokensLedger(join(tmpdir(), 'unused.json')))
  for (const peer of [{ principal: { kind: 'user' } }, undefined]) {
    const res = fakeRes()
    await route.handler({ method: 'GET' }, res, peer)
    assert.equal(res.statusCode, 403)
    assert.equal(json(res).ok, false)
  }
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = fakeRes()
    await route.handler({ method }, res, { principal: { kind: 'owner' } })
    assert.equal(res.statusCode, 405)
    assert.equal(json(res).ok, false)
  }
  const res = fakeRes()
  await route.handler({ method: 'POST' }, res, { principal: { kind: 'user' } })
  assert.equal(res.statusCode, 403)
})

test('an uninitialized fresh ledger makes the route wait for initialization before replying', async (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'ledger.json')
  const ledger = new TodayTokensLedger(file, { readyTimeoutMs: 60000 })
  ledger.load()
  ledger.record(10, 1, 0)
  const slow = deferred()
  const reads = []
  const pass = ledger.reconcileNow({
    controller: { list: async () => ({ items: [summary('s1', nowMs)] }) },
    query: { readSession: async (id) => { reads.push(id); return slow.promise } },
    todayKey: TODAY,
  })
  await waitFor(() => reads.length === 1)
  const route = makeTodayRoute(ledger)
  const res = fakeRes()
  const reply = route.handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
  await Promise.resolve()
  assert.equal(res.statusCode, 0) // still waiting
  slow.resolve({
    inheritedEventCount: 0,
    events: [{ type: 'assistant/message', seq: 3, time: NOW, data: { usage: { inputTokens: 20 } } }],
  })
  await pass
  await reply
  assert.equal(res.statusCode, 200)
  const body = json(res)
  assert.equal(body.tokens, 20 + 10)
  assert.equal(body.calls, 2)
  assert.equal(body.success, 2)
  assert.equal(ledger.isInitialized(), true)
  ledger.dispose()
})

test('the route returns 503 initializing when the readiness timeout expires before a fresh ledger initializes', async (t) => {
  const dir = tempDir(t)
  const ledger = new TodayTokensLedger(join(dir, 'ledger.json'), { readyTimeoutMs: 15 })
  ledger.load()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const route = makeTodayRoute(ledger)
  const res = fakeRes()
  const pending = route.handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
  t.mock.timers.tick(15)
  await pending
  assert.equal(res.statusCode, 503)
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.deepEqual(json(res), { ok: false, error: 'initializing' })
  assert.equal(ledger.isInitialized(), false)

  // finishing initialization later makes the same route servable
  await ledger.reconcileNow({ controller: undefined, query: undefined, todayKey: TODAY })
  const okRes = fakeRes()
  await route.handler({ method: 'GET' }, okRes, { principal: { kind: 'owner' } })
  assert.equal(okRes.statusCode, 200)
  ledger.dispose()
})

test('an initialized ledger serves the route immediately without awaiting a slow background reconcile', async (t) => {
  const ledger = initializedLedger(t, {
    version: 5,
    sessions: {
      s1: {
        updatedAt: nowMs,
        maxSeq: 2,
        days: { [TODAY]: { tokens: 100, success: 2, failure: 0 } },
      },
    },
  })
  const slow = deferred()
  const reads = []
  const pass = ledger.reconcileNow({
    controller: { list: async () => ({ items: [summary('s1', nowMs + 1)] }) },
    query: { readSession: async (id) => { reads.push(id); return slow.promise } },
    todayKey: TODAY,
  })
  await waitFor(() => reads.length === 1)
  const route = makeTodayRoute(ledger)
  const res = fakeRes()
  await route.handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
  assert.equal(res.statusCode, 200)
  const body = json(res)
  assert.deepEqual(
    { date: body.date, tokens: body.tokens, calls: body.calls, success: body.success, failure: body.failure },
    { date: TODAY, tokens: 100, calls: 2, success: 2, failure: 0 },
  )
  assert.equal(body.days[6].tokens, 100)
  slow.resolve({ inheritedEventCount: 0, events: [] })
  await pass
  ledger.dispose()
})

function fakeCtx(services = {}) {
  const ctx = {
    listeners: [],
    effects: [],
    routes: [],
    on(type, handler) {
      ctx.listeners.push({ type, handler })
      return () => {}
    },
    effect(fn, label) {
      const dispose = fn()
      ctx.effects.push({ label, dispose })
      return dispose
    },
    get(name) {
      return services[name]
    },
    webServer: {
      register(route) {
        ctx.routes.push(route)
        return () => {}
      },
    },
  }
  return ctx
}

async function withHome(home, fn) {
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    return await fn()
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
}

test('apply wires the route, listens to session events and accumulates live tokens after fresh initialization', async (t) => {
  const home = tempDir(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ctx = fakeCtx()
  await withHome(home, async () => { await apply(ctx) })
  assert.equal(ctx.routes.length, 1)
  assert.equal(ctx.routes[0].path, '/api/dsh-today-tokens/today')
  assert.deepEqual(ctx.listeners.map((l) => l.type), ['session/event'])

  const handler = ctx.listeners[0].handler
  const event = (usage) => ({ type: 'assistant/message', data: { usage }, time: NOW })
  handler({ id: 's1' }, event({ inputTokens: 100, outputTokens: 50, cacheReadTokens: 20 })) // 170, success
  handler({ id: 's2' }, event({ inputTokens: 5 })) // 5, success
  handler({ id: 's3' }, { type: 'assistant/message', data: {}, time: NOW }) // 0 tokens, success
  handler({ id: 's4' }, { type: 'turn/end', data: { usage: { inputTokens: 999 } }, time: NOW }) // ignored
  handler({ id: 's5' }, { type: 'assistant/attempt', data: { attempt: 'x' }, time: NOW }) // failure
  handler({ id: 's6' }, { type: 'llm/retry', data: { usage: { inputTokens: 999 } }, time: NOW }) // ignored
  handler({ id: 's7' }, { type: 'compaction/summary', data: { llmStreamCall: true, usage: { inputTokens: 30 } }, time: NOW })
  handler({ id: 's8' }, { type: 'compaction/summary', data: {}, time: NOW }) // ignored
  handler({ id: 's9' }, { type: 'compaction/end', data: { error: 'boom' }, time: NOW }) // failure
  handler({ id: 's10' }, { type: 'session/title-llm-request', data: {}, time: NOW }) // success, 0 tokens

  // No optional services: the bounded 10 × 500 ms wait exhausts, the fresh
  // ledger still initializes and merges the queued live events.
  const res = fakeRes()
  const pending = ctx.routes[0].handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
  for (let i = 0; i < 12; i += 1) t.mock.timers.tick(500)
  await pending
  assert.equal(res.statusCode, 200)
  const body = json(res)
  assert.deepEqual(
    { ok: body.ok, date: body.date, tokens: body.tokens, calls: body.calls, success: body.success, failure: body.failure },
    {
      ok: true,
      date: TODAY,
      tokens: 170 + 5 + 30,
      calls: 5 + 2,
      success: 5,
      failure: 2,
    },
  )
  assert.equal(body.days.length, 7)
  assert.deepEqual(body.days[6], {
    date: TODAY,
    tokens: 170 + 5 + 30,
    inputTokens: 100 + 5 + 30,
    cacheReadTokens: 20,
    cacheWriteTokens: 0,
    outputTokens: 50,
    calls: 7,
    success: 5,
    failure: 2,
  })

  ctx.effects.forEach((effect) => effect.dispose())
  const reloaded = new TodayTokensLedger(join(home, 'dsh-today-tokens', 'ledger.json'))
  reloaded.load()
  assert.equal(reloaded.today(TODAY), 170 + 5 + 30)
  assert.equal(reloaded.isInitialized(), true)
  const sessions = reloaded.snapshot().sessions
  assert.ok(sessions.s1)
  assert.ok(sessions.s7)
  reloaded.dispose()
})

test('apply reconciles fresh logs on boot and dedupes live events queued during the pass', async (t) => {
  const home = tempDir(t)
  const reads = []
  const slow = deferred()
  const controller = {
    list: async () => ({
      items: [
        summary('s-a', NOW.getTime()),
        summary('s-old', new Date(2020, 0, 1).getTime()),
        { sessionId: 's-blank', updatedAt: NOW.getTime(), blank: true },
      ],
    }),
  }
  const query = {
    readSession: async (id) => {
      reads.push(id)
      if (id !== 's-a') throw new Error('must not be read')
      return slow.promise
    },
  }
  const ctx = fakeCtx({ sessionController: controller, sessionQuery: query })
  await withHome(home, async () => { await apply(ctx) })
  await waitFor(() => reads.length === 1)

  const handler = ctx.listeners[0].handler
  const live = (seq, input) => ({
    type: 'assistant/message',
    seq,
    time: NOW,
    data: { usage: { inputTokens: input } },
  })
  handler({ id: 's-a' }, live(5, 70)) // seq <= snapshot maxSeq: skipped
  handler({ id: 's-a' }, live(6, 30)) // seq > maxSeq: counted
  handler({ id: 's-x' }, live(1, 11)) // not in snapshot: counted
  handler({ id: 's-y' }, { type: 'assistant/attempt', seq: 2, time: NOW, data: {} }) // failure
  assert.deepEqual(reads, ['s-a'])

  const res = fakeRes()
  const reply = ctx.routes[0].handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
  slow.resolve({
    inheritedEventCount: 1,
    events: [
      { type: 'assistant/message', seq: 1, time: NOW, data: { usage: { inputTokens: 1000 } } }, // inherited
      { type: 'assistant/message', seq: 5, time: NOW, data: { usage: { inputTokens: 500 } } },
    ],
  })
  await reply
  assert.equal(res.statusCode, 200)
  const body = json(res)
  assert.deepEqual(
    { ok: body.ok, date: body.date, tokens: body.tokens, calls: body.calls, success: body.success, failure: body.failure },
    {
      ok: true,
      date: TODAY,
      tokens: 500 + 30 + 11,
      calls: 4,
      success: 3,
      failure: 1,
    },
  )
  assert.deepEqual(body.days[6], {
    date: TODAY,
    tokens: 541,
    inputTokens: 541,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    calls: 4,
    success: 3,
    failure: 1,
  })
  ctx.effects.forEach((effect) => effect.dispose())
  const reloaded = new TodayTokensLedger(join(home, 'dsh-today-tokens', 'ledger.json'))
  reloaded.load()
  assert.deepEqual(reloaded.todayTotals(TODAY), { tokens: 541, inputTokens: 541, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, success: 3, failure: 1 })
  reloaded.dispose()
})

test('a legacy v3 ledger stays servable when the boot rebuild fails', async (t) => {
  const home = tempDir(t)
  const dir = join(home, 'dsh-today-tokens')
  const preloaded = {}
  for (let index = 0; index < 7; index += 1) {
    preloaded[day(-index)] = { tokens: 100 + index, success: index + 1, failure: 1 }
  }
  writeLedger(join(dir, 'ledger.json'), { version: 3, days: preloaded })

  const warnings = []
  const originalWarn = console.warn
  console.warn = (...parts) => warnings.push(parts)
  let ctx
  try {
    ctx = fakeCtx({
      sessionController: { list: async () => { throw new Error('list boom') } },
      sessionQuery: { readSession: async () => ({ events: [] }) },
    })
    await withHome(home, async () => { await apply(ctx) })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const res = fakeRes()
    await ctx.routes[0].handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
    assert.equal(res.statusCode, 200)
    const body = json(res)
    assert.deepEqual(
      { ok: body.ok, date: body.date, tokens: body.tokens, calls: body.calls, success: body.success, failure: body.failure },
      { ok: true, date: TODAY, tokens: 100, calls: 2, success: 1, failure: 1 },
    )
    assert.equal(body.days.length, 7)
    assert.deepEqual(body.days[6], { date: TODAY, tokens: 100, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 2, success: 1, failure: 1 })
    assert.deepEqual(body.days[0], { date: day(-6), tokens: 106, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, calls: 8, success: 7, failure: 1 })
  } finally {
    console.warn = originalWarn
    ctx?.effects.forEach((effect) => effect.dispose())
  }
})

test('apply without the optional services records live events and serves a fresh ledger after retry exhaustion', async (t) => {
  const home = tempDir(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ctx = fakeCtx()
  await withHome(home, async () => { await apply(ctx) })
  const handler = ctx.listeners[0].handler
  handler({ id: 's1' }, { type: 'assistant/message', seq: 1, data: { usage: { inputTokens: 42 } }, time: NOW })
  const res = fakeRes()
  const pending = ctx.routes[0].handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
  for (let i = 0; i < 12; i += 1) t.mock.timers.tick(500)
  await pending
  assert.equal(res.statusCode, 200)
  const body = json(res)
  assert.deepEqual(
    { ok: body.ok, date: body.date, tokens: body.tokens, calls: body.calls, success: body.success, failure: body.failure },
    { ok: true, date: TODAY, tokens: 42, calls: 1, success: 1, failure: 0 },
  )
  assert.equal(body.days.length, 7)
  ctx.effects.forEach((effect) => effect.dispose())
})

test('apply keeps working after dispose: listeners no longer write', async (t) => {
  const home = tempDir(t)
  const ctx = fakeCtx()
  await withHome(home, async () => { await apply(ctx) })
  const handler = ctx.listeners[0].handler
  handler({ id: 's0' }, { type: 'assistant/message', seq: 1, data: { usage: { inputTokens: 5 } }, time: NOW })
  ctx.effects.forEach((effect) => effect.dispose())

  const file = join(home, 'dsh-today-tokens', 'ledger.json')
  const before = readFileSync(file, 'utf8')
  assert.equal(JSON.parse(before).sessions.s0.days[TODAY].tokens, 5)
  assert.doesNotThrow(() => {
    handler({ id: 's1' }, { type: 'assistant/message', seq: 2, data: { usage: { inputTokens: 999 } }, time: NOW })
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(readFileSync(file, 'utf8'), before)
})

test('apply does not throw when a listener raises (guarded pipeline)', async (t) => {
  const home = tempDir(t)
  const ctx = fakeCtx()
  await withHome(home, async () => { await apply(ctx) })
  const handler = ctx.listeners[0].handler
  assert.doesNotThrow(() => {
    handler(null, undefined)
    handler({}, null)
    handler({ id: 's' }, { type: 'assistant/message', data: { usage: { inputTokens: 'x' } } })
  })
  ctx.effects.forEach((effect) => effect.dispose())
})

test('resolveDshHome honors DSH_HOME and falls back to ~/.dsh', () => {
  assert.equal(resolveDshHome({ DSH_HOME: '/tmp/somewhere ' }), '/tmp/somewhere')
  assert.equal(resolveDshHome({}), join(homedir(), '.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: '   ' }), join(homedir(), '.dsh'))
})

test('GET returns the token breakdown on the snapshot top level and every day row', async (t) => {
  const ledger = initializedLedger(t, {
    version: 5,
    sessions: {
      s: {
        updatedAt: nowMs,
        maxSeq: 2,
        days: {
          [TODAY]: { tokens: 100, inputTokens: 50, cacheReadTokens: 30, cacheWriteTokens: 10, outputTokens: 10, success: 2, failure: 1 },
        },
      },
    },
  })
  const route = makeTodayRoute(ledger)
  const res = fakeRes()
  await route.handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
  const body = json(res)
  assert.deepEqual(
    {
      inputTokens: body.inputTokens,
      cacheReadTokens: body.cacheReadTokens,
      cacheWriteTokens: body.cacheWriteTokens,
      outputTokens: body.outputTokens,
    },
    { inputTokens: 50, cacheReadTokens: 30, cacheWriteTokens: 10, outputTokens: 10 },
  )
  assert.deepEqual(body.days[6], {
    date: TODAY,
    tokens: 100,
    inputTokens: 50,
    cacheReadTokens: 30,
    cacheWriteTokens: 10,
    outputTokens: 10,
    calls: 3,
    success: 2,
    failure: 1,
  })
  for (let index = 0; index < 6; index += 1) {
    assert.deepEqual(body.days[index], {
      date: day(index - 6),
      tokens: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      calls: 0,
      success: 0,
      failure: 0,
    })
  }
  ledger.dispose()
})
