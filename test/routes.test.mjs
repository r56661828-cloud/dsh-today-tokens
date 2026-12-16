import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { makeTodayRoute, TODAY_ROUTE_PATH } from '../host/routes.js'
import { apply, resolveDshHome } from '../index.js'
import { TodayTokensLedger } from '../host/store.js'
import { localDateKey, shiftDateKey } from '../host/ledger.js'

// Track the real local day: a hardcoded calendar date here breaks every time
// the day rolls over. The bucket and the expected route `date` must both use
// the current local day, matching how the production route reads "today".
const NOW = new Date()
const TODAY = localDateKey(NOW)
const TODAY_AT_9 = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 9, 0)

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

function json(res) {
  return JSON.parse(res.body)
}

test('makeTodayRoute shape: exact, auth required, well-known path', () => {
  const route = makeTodayRoute(new TodayTokensLedger(join(tmpdir(), 'unused.json')))
  assert.equal(route.kind, 'exact')
  assert.equal(route.auth, 'required')
  assert.equal(route.path, TODAY_ROUTE_PATH)
  assert.equal(TODAY_ROUTE_PATH, '/api/dsh-today-tokens/today')
})

test('GET as owner returns the today snapshot with tokens, calls (success+failure) and no-store', async () => {
  const ledger = new TodayTokensLedger(join(tmpdir(), 'unused.json'))
  ledger.record(123, 2, 1, TODAY_AT_9)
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
  // the 7-day window rides along: oldest → newest, last equals today
  assert.equal(body.days.length, 7)
  assert.equal(body.days[6].date, TODAY)
  assert.deepEqual(body.days[6], { date: TODAY, tokens: 123, calls: 3, success: 2, failure: 1 })
  for (let index = 0; index < 6; index += 1) {
    assert.deepEqual(body.days[index], {
      date: shiftDateKey(TODAY, index - 6),
      tokens: 0,
      calls: 0,
      success: 0,
      failure: 0,
    })
  }
})

test('non-owner peers get 403', async () => {
  const route = makeTodayRoute(new TodayTokensLedger(join(tmpdir(), 'unused.json')))
  const res = fakeRes()
  await route.handler({ method: 'GET' }, res, { principal: { kind: 'user' } })
  assert.equal(res.statusCode, 403)
  assert.equal(json(res).ok, false)

  const res2 = fakeRes()
  await route.handler({ method: 'GET' }, res2, undefined)
  assert.equal(res2.statusCode, 403)
})

test('non-GET methods get 405', async () => {
  const route = makeTodayRoute(new TodayTokensLedger(join(tmpdir(), 'unused.json')))
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = fakeRes()
    await route.handler({ method }, res, { principal: { kind: 'owner' } })
    assert.equal(res.statusCode, 405)
    assert.equal(json(res).ok, false)
  }
})

test('owner check wins over the method check', async () => {
  const route = makeTodayRoute(new TodayTokensLedger(join(tmpdir(), 'unused.json')))
  const res = fakeRes()
  await route.handler({ method: 'POST' }, res, { principal: { kind: 'user' } })
  assert.equal(res.statusCode, 403)
})

function fakeCtx(services = {}) {
  const ctx = {
    listeners: [],
    effects: [],
    routes: [],
    slotsInjected: [],
    slotsRegistered: [],
    dictionaries: [],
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
    slots: {
      inject(name, register) {
        ctx.slotsInjected.push(name)
        return register()
      },
      register(def) {
        ctx.slotsRegistered.push(def)
        return () => {}
      },
    },
    locale: {
      register(ns, dict) {
        ctx.dictionaries.push({ ns, dict })
        return () => {}
      },
    },
  }
  return ctx
}

test('apply wires the route, listens to session events and accumulates today tokens', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-today-tokens-apply-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const ctx = fakeCtx()
  const savedEnv = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    await apply(ctx)
  } finally {
    if (savedEnv === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedEnv
  }

  assert.equal(ctx.routes.length, 1)
  assert.equal(ctx.routes[0].path, '/api/dsh-today-tokens/today')
  assert.deepEqual(ctx.listeners.map((l) => l.type), ['session/event'])

  const handler = ctx.listeners[0].handler
  const event = (usage) => ({ type: 'assistant/message', data: { usage } })
  handler({ id: 's1' }, event({ inputTokens: 100, outputTokens: 50, cacheReadTokens: 20 })) // 170 tokens, 1 success
  handler({ id: 's2' }, event({ inputTokens: 5 })) // 子代理会话同样计入（5 tokens, 1 success）
  handler({ id: 's3' }, { type: 'assistant/message', data: {} }) // usage 缺失：仍计 1 次成功（tokens 0）
  handler({ id: 's4' }, { type: 'turn/end', data: { usage: { inputTokens: 999 } } }) // 类型不符忽略
  handler({ id: 's5' }, { type: 'assistant/attempt', data: { attempt: 'x' } }) // 1 次失败
  handler({ id: 's6' }, { type: 'llm/retry', data: { usage: { inputTokens: 999 } } }) // retry 事件不重复计
  handler({ id: 's7' }, { type: 'compaction/summary', data: { llmStreamCall: true, usage: { inputTokens: 30 } } }) // 压缩摘要：成功 + 30
  handler({ id: 's8' }, { type: 'compaction/summary', data: {} }) // 模板摘要：不计
  handler({ id: 's9' }, { type: 'compaction/end', data: { error: 'boom' } }) // 压缩失败：1 次失败
  handler({ id: 's10' }, { type: 'session/title-llm-request', data: {} }) // 标题请求：1 次成功（tokens 0）

  // 无可选回填服务：重试耗尽后按“无回填”收尾，路由等待 ready 后照常返回。
  // MockTimers 的单次 tick 不会级联触发重试期间新排的定时器，需分步推进。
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
    date: localDateKey(),
    tokens: 170 + 5 + 30,
    calls: 5 + 2,
    success: 5,
    failure: 2,
    },
  )
  assert.equal(body.days.length, 7)
  assert.deepEqual(body.days[6], {
    date: localDateKey(),
    tokens: 170 + 5 + 30,
    calls: 5 + 2,
    success: 5,
    failure: 2,
  })

  ctx.effects.forEach((effect) => effect.dispose())

  const reloaded = new TodayTokensLedger(join(home, 'dsh-today-tokens', 'ledger.json'))
  reloaded.load()
  assert.equal(reloaded.today(localDateKey()), 170 + 5 + 30)
})

test('apply backfills today from session logs and merges pending live events on first GET', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-today-tokens-backfill-apply-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const now = new Date()
  const todayKey = localDateKey(now)
  const reads = []
  const controller = {
    list: async () => ({
      items: [
        { sessionId: 's-a', updatedAt: now.getTime(), blank: false, origin: 'user' },
        { sessionId: 's-old', updatedAt: new Date(2020, 0, 1).getTime(), blank: false },
        { sessionId: 's-blank', updatedAt: now.getTime(), blank: true },
      ],
    }),
  }
  const query = {
    readSession: async (id) => {
      reads.push(id)
      if (id !== 's-a') throw new Error('must not be read')
      return {
        session: {},
        inheritedEventCount: 1,
        events: [
          { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 1000 } } }, // fork 继承事件不计
          { type: 'assistant/message', seq: 5, time: now, data: { usage: { inputTokens: 500 } } },
        ],
      }
    },
  }

  const ctx = fakeCtx({ sessionController: controller, sessionQuery: query })
  const savedEnv = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    await apply(ctx)
  } finally {
    if (savedEnv === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedEnv
  }

  const handler = ctx.listeners[0].handler
  const usageEvent = (seq, input) => ({
    type: 'assistant/message',
    seq,
    time: now,
    data: { usage: { inputTokens: input } },
  })
  handler({ id: 's-a' }, usageEvent(5, 70)) // seq <= 快照 maxSeq：三项计数都不重复
  handler({ id: 's-a' }, usageEvent(6, 30)) // seq > maxSeq：计入
  handler({ id: 's-x' }, usageEvent(1, 11)) // 未回填会话：计入
  handler({ id: 's-y' }, { type: 'assistant/attempt', seq: 2, time: now, data: {} }) // 实时失败：计入

  assert.deepEqual(reads, ['s-a']) // 只读今天、非 blank 的候选会话

  // 首次 GET 必须等待回填完成后再返回。
  const res = fakeRes()
  await ctx.routes[0].handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
  assert.equal(res.statusCode, 200)
  const body = json(res)
  assert.deepEqual(
    { ok: body.ok, date: body.date, tokens: body.tokens, calls: body.calls, success: body.success, failure: body.failure },
    {
    ok: true,
    date: todayKey,
    tokens: 500 + 30 + 11,
    calls: (1 + 1 + 1) + 1,
    success: (1 + 1 + 1),
    failure: 1,
    },
  )
  assert.equal(body.days.length, 7)
  assert.deepEqual(body.days[6], {
    date: todayKey,
    tokens: 500 + 30 + 11,
    calls: 4,
    success: 3,
    failure: 1,
  })

  ctx.effects.forEach((effect) => effect.dispose())

  const reloaded = new TodayTokensLedger(join(home, 'dsh-today-tokens', 'ledger.json'))
  reloaded.load()
  assert.equal(reloaded.today(todayKey), 500 + 30 + 11)
  assert.deepEqual(reloaded.todayTotals(todayKey), { tokens: 500 + 30 + 11, success: 3, failure: 1 })
})

test('a failed boot backfill keeps the preloaded window instead of zeroing it', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-today-tokens-failed-backfill-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  // preload the ledger with a full window of old (biased but real) values
  const now = new Date()
  const todayKey = localDateKey(now)
  const dir = join(home, 'dsh-today-tokens')
  mkdirSync(dir, { recursive: true })
  const preloaded = {}
  for (let index = 0; index < 7; index += 1) {
    preloaded[shiftDateKey(todayKey, -index)] = { tokens: 100 + index, success: index + 1, failure: 1 }
  }
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ version: 3, days: preloaded }))

  // the listing fails: backfillRange soft-fails, the old buckets must stand
  const ctx = fakeCtx({
    sessionController: { list: async () => { throw new Error('list boom') } },
    sessionQuery: { readSession: async () => ({ events: [] }) },
  })
  const savedEnv = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    await apply(ctx)
  } finally {
    if (savedEnv === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedEnv
  }

  const res = fakeRes()
  await ctx.routes[0].handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
  assert.equal(res.statusCode, 200)
  const body = json(res)
  assert.deepEqual(
    { ok: body.ok, date: body.date, tokens: body.tokens, calls: body.calls, success: body.success, failure: body.failure },
    { ok: true, date: todayKey, tokens: 100, calls: 2, success: 1, failure: 1 },
  )
  assert.equal(body.days.length, 7)
  assert.deepEqual(body.days[6], { date: todayKey, tokens: 100, calls: 2, success: 1, failure: 1 })
  assert.deepEqual(body.days[0], { date: shiftDateKey(todayKey, -6), tokens: 106, calls: 8, success: 7, failure: 1 })

  ctx.effects.forEach((effect) => effect.dispose())
})

test('apply without the backfill services still records live events after retries exhaust', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-today-tokens-no-svc-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const ctx = fakeCtx() // ctx.get returns undefined: services are simply absent
  const savedEnv = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    await apply(ctx)
  } finally {
    if (savedEnv === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedEnv
  }

  const handler = ctx.listeners[0].handler
  handler({ id: 's1' }, { type: 'assistant/message', seq: 1, data: { usage: { inputTokens: 42 } } })

  const res = fakeRes()
  const pending = ctx.routes[0].handler({ method: 'GET' }, res, { principal: { kind: 'owner' } })
  for (let i = 0; i < 12; i += 1) t.mock.timers.tick(500)
  await pending
  assert.equal(res.statusCode, 200)
  const body = json(res)
  assert.deepEqual(
    { ok: body.ok, date: body.date, tokens: body.tokens, calls: body.calls, success: body.success, failure: body.failure },
    { ok: true, date: localDateKey(), tokens: 42, calls: 1, success: 1, failure: 0 },
  )
  assert.equal(body.days.length, 7)

  ctx.effects.forEach((effect) => effect.dispose())
})

test('apply keeps working after dispose: listeners no longer write', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-today-tokens-dispose-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const ctx = fakeCtx()
  const savedEnv = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    await apply(ctx)
  } finally {
    if (savedEnv === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedEnv
  }

  const handler = ctx.listeners[0].handler
  handler({ id: 's0' }, { type: 'assistant/message', seq: 1, data: { usage: { inputTokens: 5 } } })
  ctx.effects.forEach((effect) => effect.dispose()) // dispose 立即落盘

  const file = join(home, 'dsh-today-tokens', 'ledger.json')
  const before = readFileSync(file, 'utf8')
  assert.equal(JSON.parse(before).days[localDateKey()].tokens, 5)
  assert.doesNotThrow(() => {
    handler({ id: 's1' }, { type: 'assistant/message', seq: 2, data: { usage: { inputTokens: 999 } } })
  })
  t.mock.timers.tick(10000)
  assert.equal(readFileSync(file, 'utf8'), before) // dispose 后不再写盘
})

test('apply does not throw when a listener raises (guarded pipeline)', async (t) => {
  const ctx = fakeCtx()
  await apply(ctx)
  const handler = ctx.listeners[0].handler
  assert.doesNotThrow(() => {
    handler(null, undefined)
    handler({}, null)
    handler({ id: 's' }, { type: 'assistant/message', data: { usage: { inputTokens: 'x' } } })
  })
})

test('resolveDshHome honors DSH_HOME and falls back to ~/.dsh', () => {
  assert.equal(resolveDshHome({ DSH_HOME: '/tmp/somewhere ' }), '/tmp/somewhere')
  assert.equal(resolveDshHome({}), join(homedir(), '.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: '   ' }), join(homedir(), '.dsh'))
})
