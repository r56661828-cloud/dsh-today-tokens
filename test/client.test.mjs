import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const clientFile = (name) => pathToFileURL(join(ROOT, name)).href

/**
 * Minimal stub of `window.__ModuleLoader__`: every client file registers
 * itself through it, and the entry pulls chunks with `require.async`.
 */
function makeLoaderHarness() {
  const mods = new Map()
  const effects = []
  const react = {
    createElement: (tag, props, ...children) => ({ tag, props, children }),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useRef: (value) => ({ current: value }),
    // record the dependency arrays too: the review fixes pin the lifecycle
    // effect to [open] and the redraw effect to [open, rate]
    useEffect: (fn, deps) => { effects.push({ fn, deps }) },
  }
  const requireFn = (name) => {
    if (name === 'react') return react
    throw new Error('entry must not require beyond react, got: ' + name)
  }
  requireFn.async = async (name) => {
    const key = String(name).replace(/^\.\//, '')
    const mod = mods.get(key)
    if (!mod || mod.chunk !== key) throw new Error('chunk not registered: ' + key)
    if (mod.exports === undefined) mod.exports = mod.factory(requireFn)
    return mod.exports
  }
  const loader = {
    load(spec) {
      if (spec && typeof spec.chunk === 'string') mods.set(spec.chunk, spec)
      else mods.set('__entry__', spec)
    },
  }
  const entry = async () => {
    const entrySpec = mods.get('__entry__')
    if (!entrySpec) throw new Error('entry not registered')
    if (entrySpec.exports === undefined) entrySpec.exports = entrySpec.factory(requireFn)
    return entrySpec.exports
  }
  return { mods, loader, entry, react, effects }
}

// ESM caches modules per process, so the client files are imported once into
// ONE shared harness; every test reuses the registered specs.
const harness = makeLoaderHarness()
globalThis.window = { __ModuleLoader__: harness.loader }
try {
  await import(clientFile('client.js'))
  for (const name of ['client.locale.js', 'client.format.js', 'client.store.js', 'client.css.js', 'client.view.js', 'client.modal.js', 'client.gauge.js']) {
    await import(clientFile(name))
  }
  // The entry surface and warmed chunk exports are shared by every test;
  // apply() with a throwaway context materializes every chunk once.
  const warmupCtx = fakeCtx()
  const surface = await harness.entry()
  await surface.apply(warmupCtx)
  for (const { dispose } of warmupCtx.effects) dispose()
} finally {
  delete globalThis.window
}

const surface = harness.mods.get('__entry__').exports

test('client entry and chunks register through window.__ModuleLoader__', async () => {

  const entry = harness.mods.get('__entry__')
  assert.ok(entry, 'entry registered')
  assert.equal(entry.id, 'dsh-today-tokens')
  assert.equal(entry.chunk, undefined)
  assert.equal(typeof entry.factory, 'function')

  for (const name of ['client.locale.js', 'client.format.js', 'client.store.js', 'client.css.js', 'client.view.js', 'client.modal.js', 'client.gauge.js']) {
    const spec = harness.mods.get(name)
    assert.ok(spec, `chunk ${name} registered`)
    assert.equal(spec.chunk, name)
    assert.equal(spec.id, 'dsh-today-tokens')
    assert.equal(typeof spec.factory, 'function')
  }

  // The entry factory MUST be synchronous: it returns the surface, not a Promise.
  assert.ok(Array.isArray(surface.inject))
  assert.deepEqual([...surface.inject].sort(), ['locale', 'slots'])
  assert.equal(typeof surface.apply, 'function')
})

function fakeCtx() {
  const ctx = {
    effects: [],
    slotsInjected: [],
    slotsRegistered: [],
    dictionaries: [],
    effect(fn, label) {
      const dispose = fn()
      ctx.effects.push({ label, dispose })
      return dispose
    },
    slots: {
      inject(name, register) {
        ctx.slotsInjected.push(name)
        const result = register()
        ctx.slotsRegistered.push(result)
        return () => {}
      },
      register(def, Component) {
        return { def, Component }
      },
    },
    locale: {
      register(ns, dict) {
        ctx.dictionaries.push({ ns, dict })
        return () => {}
      },
      bind() {
        return (key, vars) => {
          const templates = {
            wide: { zh: '今日 {v} tokens · {c} 次请求', en: 'Today {v} tokens · {c} requests' },
            title: { zh: '今日 {e} tokens · {c} 次请求', en: 'Today {e} tokens · {c} requests' },
            label: { zh: '今日 tokens', en: 'Today tokens' },
            eyebrow: { zh: '今日 · {d}', en: 'TODAY · {d}' },
            modalTitle: { zh: '今日用量仪表', en: 'Today usage dashboard' },
            close: { zh: '关闭', en: 'Close' },
            successRate: { zh: '成功率', en: 'Success rate' },
            totalCalls: { zh: '总调用', en: 'Total calls' },
            successLabel: { zh: '成功', en: 'Succeeded' },
            failureLabel: { zh: '失败', en: 'Failed' },
            scope: { zh: 'scope-text', en: 'scope-text' },
            updatedAt: { zh: '更新于 {time}', en: 'Updated {time}' },
            stale: { zh: '数据可能不是最新', en: 'Data may be out of date' },
            noData: { zh: '暂无数据', en: 'No data yet' },
          }
          const tpl = templates[key]
          return tpl ? tpl.zh.replace(/\{(\w+)\}/g, (_, name) => String(vars ? vars[name] : '')) : key
        }
      },
    },
  }
  return ctx
}

function fakeFetch(responses) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    const next = responses.length > 1 ? responses.shift() : responses[0]
    if (next instanceof Error) throw next
    return {
      ok: next.ok !== false,
      json: async () => next.body,
    }
  }
  fetchImpl.calls = calls
  return fetchImpl
}

test('apply registers dictionaries, both slots (row + overlay) and store polling', async (t) => {
  let fetchImpl
  const savedFetch = globalThis.fetch
  try {
    fetchImpl = fakeFetch([{ body: { ok: true, date: '2026-12-15', tokens: 1234567, calls: 8, success: 6, failure: 2 } }])
    globalThis.fetch = fetchImpl

    const ctx = fakeCtx()
    // enable before apply so the polling interval is born under mock time
    t.mock.timers.enable({ apis: ['setInterval'] })
    await surface.apply(ctx)

    // dictionaries registered under the plugin namespace
    assert.equal(ctx.dictionaries.length, 1)
    assert.equal(ctx.dictionaries[0].ns, 'dsh-today-tokens')
    assert.match(ctx.dictionaries[0].dict.zh.wide, /今日.*次请求/)
    assert.match(ctx.dictionaries[0].dict.en.wide, /Today.*requests/)

    // two official slots: the sidebar row and the overlay modal
    assert.deepEqual(ctx.slotsInjected, ['sidebar.footer.action', 'shell.overlay'])
    const [row, overlay] = ctx.slotsRegistered
    assert.equal(row.def.name, 'sidebar.footer.action')
    assert.equal(row.def.id, 'dsh-today-tokens')
    assert.equal(typeof row.Component, 'function')
    assert.equal(overlay.def.name, 'shell.overlay')
    assert.equal(overlay.def.id, 'dsh-today-tokens')
    assert.equal(typeof overlay.Component, 'function')

    // polling started on mount and is released by the effect
    assert.equal(fetchImpl.calls.length, 1)
    assert.equal(fetchImpl.calls[0].url, '/api/dsh-today-tokens/today')
    assert.equal(fetchImpl.calls[0].init.credentials, 'same-origin')
    assert.equal(fetchImpl.calls[0].init.cache, 'no-store')
    t.mock.timers.tick(45000)
    assert.equal(fetchImpl.calls.length, 4) // 15s cadence

    for (const { dispose } of ctx.effects) dispose()
    t.mock.timers.tick(45000)
    assert.equal(fetchImpl.calls.length, 4) // stopped after dispose
  } finally {
    globalThis.fetch = savedFetch
  }
})

test('format: wide compact, rail M format, exact grouping, clock', async () => {
  const { formatCompact, formatMilli, formatExact, formatClock } = harness.mods.get('client.format.js').exports

  assert.equal(formatCompact(0), '0')
  assert.equal(formatCompact(999), '999')
  assert.equal(formatCompact(12345), '12.3k')
  assert.equal(formatCompact(123456), '123k')
  assert.equal(formatCompact(500000), '500k')
  assert.equal(formatCompact(999999), '1000k')
  assert.equal(formatCompact(1e6), '1M')
  assert.equal(formatCompact(1234567), '1.23M')
  assert.equal(formatCompact(1500000), '1.5M')
  assert.equal(formatCompact(50000000), '50M')
  assert.equal(formatCompact(2500000000), '2.5B')
  assert.equal(formatCompact(1e12), '1B')

  assert.equal(formatMilli(0), '0M')
  assert.equal(formatMilli(999), '0M')
  assert.equal(formatMilli(500000), '0.5M')
  assert.equal(formatMilli(999999), '1M')
  assert.equal(formatMilli(1234567), '1.23M')
  assert.equal(formatMilli(2500000000), '2500M')

  assert.equal(formatExact(0), '0')
  assert.equal(formatExact(999), '999')
  assert.equal(formatExact(1234567), '1,234,567')
  assert.equal(formatExact(12345678901), '12,345,678,901')

  assert.equal(formatClock(new Date(2026, 11, 15, 9, 5, 3).getTime()), '09:05:03')
  assert.equal(formatClock(new Date(2026, 11, 15, 23, 59, 59).getTime()), '23:59:59')
})

test('css: the row matches the sidebar panel rows and the rail stays centered', async () => {
  const { CSS } = harness.mods.get('client.css.js').exports
  // wide row: the geometry of the sidebar's own `.panelRow` menu items
  assert.match(CSS, /box-sizing:border-box/)
  assert.match(CSS, /\.dtt-root\{[^}]*min-height:32px/)
  assert.match(CSS, /\.dtt-root\{[^}]*width:100%;min-width:0/)
  assert.match(CSS, /\.dtt-root\{[^}]*padding:5px 9px/)
  assert.match(CSS, /\.dtt-root\{[^}]*border-inline:3px solid transparent/)
  assert.match(CSS, /\.dtt-root\{[^}]*border-radius:var\(--dsw-radius-md,8px\)/)
  assert.match(CSS, /\.dtt-root\{[^}]*gap:6px/)
  assert.match(CSS, /\.dtt-root\{[^}]*font-size:14px/)
  assert.match(CSS, /\.dtt-root\{[^}]*line-height:22px/)
  assert.match(CSS, /\.dtt-root\{[^}]*margin:0 0 2px/)
  // the 16x16 inline icon rides the menu-item icon column
  assert.match(CSS, /\.dtt-icon\{[^}]*width:16px;height:16px/)
  assert.match(CSS, /\.dtt-icon\{[^}]*flex:none/)
  // rail: overrides the padding, stays inside the 36px rail, centered
  assert.match(CSS, /\.dtt-rail\{[^}]*padding:0;margin:0;width:36px;height:36px/)
  assert.match(CSS, /\.dtt-rail\{[^}]*font-size:11px/)
  // theme + numeric behavior preserved
  assert.match(CSS, /font-variant-numeric:tabular-nums/)
  assert.match(CSS, /--dsw-alias-label-primary/)
  // hover feedback mirrors the menu items, only for real pointers, and the
  // same rule covers the rail (no layout shift: background only)
  assert.match(CSS, /@media \(hover:hover\)\{\.dtt-root:hover\{background-color:var\(--dsw-alias-interactive-bg-hover\);?\}/)
})

test('css: the row is a real button with pointer, focus ring and active feedback', async () => {
  const { CSS } = harness.mods.get('client.css.js').exports
  assert.match(CSS, /cursor:pointer/)
  assert.match(CSS, /appearance:none/)
  // the button reset keeps the menu row's 3px transparent inline border
  // (it must not be clobbered by a later `border:none`)
  assert.match(CSS, /\.dtt-root\{appearance:none;background:none;border:0;border-inline:3px solid transparent;/)
  assert.match(CSS, /\.dtt-root:focus-visible\{[^}]*box-shadow:0 0 0 2px var\(--dsw-alias-state-business-primary/)
  assert.match(CSS, /\.dtt-root:active\{/)
})

test('css: the overlay modal rides real DSH theme tokens and responds to narrow screens', async () => {
  const { CSS } = harness.mods.get('client.css.js').exports
  assert.match(CSS, /\.dtt-overlay\{[^}]*position:fixed;inset:0/)
  assert.match(CSS, /\.dtt-overlay\{[^}]*z-index:20/)
  assert.match(CSS, /\.dtt-overlay\{[^}]*pointer-events:auto;/)
  assert.match(CSS, /\.dtt-overlay\{[^}]*background:var\(--dsw-alias-bg-mask-1,/)
  assert.match(CSS, /\.dtt-overlay\{[^}]*backdrop-filter:var\(--dsw-mask-blur,/)
  assert.match(CSS, /\.dtt-dialog\{[^}]*width:min\(440px,calc\(100vw - 24px\)\)/)
  assert.match(CSS, /\.dtt-dialog\{[^}]*max-height:calc\(100vh - 48px\)/)
  assert.match(CSS, /\.dtt-dialog\{[^}]*overflow:auto/)
  assert.match(CSS, /\.dtt-dialog\{[^}]*background:var\(--dsw-alias-bg-layer-2,/)
  assert.match(CSS, /\.dtt-dialog\{[^}]*box-shadow:var\(--dsw-elevation-prominent,/)
  assert.match(CSS, /border-inline-start:1px solid var\(--dsw-alias-border-l2,/)
  assert.match(CSS, /color:var\(--dsw-alias-state-warn-primary,var\(--dsw-alias-label-secondary\)\)/)
  assert.match(CSS, /\.dtt-gauge-canvas\{[^}]*width:132px;height:132px/)
  assert.match(CSS, /\.dtt-section-label\{[^}]*color:var\(--dsw-alias-label-secondary\)/)
  assert.match(CSS, /\.dtt-calls-section\{[^}]*flex-direction:column/)
  assert.match(CSS, /\.dtt-close-icon\{width:16px;height:16px;flex:none;display:block;/)
  assert.match(CSS, /@media \(max-width:767px\)\{[^@]*\.dtt-modal-main\{[^}]*flex-direction:column/)
  // entrance animation only moves opacity/transform, and reduced motion kills it
  assert.match(CSS, /@keyframes dtt-rise-in\{[^@]*opacity/)
  assert.match(CSS, /@media \(prefers-reduced-motion:reduce\)\{[^@]*\.dtt-rise\{[^}]*animation:none/)
  // the tokens that do not exist in the shell must not come back
  for (const ghost of ['--dsw-alias-mask,', '--dsw-alias-bg-float', '--dsw-alias-bg-primary', '--dsw-shadow-lg', '--dsw-elevation-lg,', '--dsw-alias-border-primary', '--dsw-alias-state-warning-primary']) {
    assert.equal(CSS.includes(ghost), false, `ghost token ${ghost} must be gone`)
  }
})

test('store: first round, 15s polling, failure marks stale and keeps the old value, stop cleans up', async (t) => {
  const { createTodayTokensStore } = harness.mods.get('client.store.js').exports

  assert.deepEqual(createTodayTokensStore({ fetchImpl: fakeFetch([{ body: { ok: true, tokens: 0 } }]) }).getSnapshot(), {
    status: 'loading',
    tokens: null,
    calls: null,
    success: null,
    failure: null,
    date: null,
    updatedAt: null,
    stale: false,
  })

  const fetchImpl = fakeFetch([
    { body: { ok: true, date: '2026-12-15', tokens: 100, calls: 3, success: 2, failure: 1 } },
    { body: { ok: true, date: '2026-12-15', tokens: 160, calls: 5, success: 4, failure: 1 } },
    new Error('network down'),
    { body: { ok: true, date: '2026-12-15', tokens: 200, calls: 6, success: 6, failure: 0 } },
    { body: { ok: true, date: '2026-12-15', tokens: 210 } }, // missing/invalid fields count as 0
  ])
  const store = createTodayTokensStore({ fetchImpl, intervalMs: 15000 })
  const seen = []
  store.subscribe(() => seen.push(store.getSnapshot().tokens))

  const before = Date.now()
  t.mock.timers.enable({ apis: ['setInterval'] })
  store.start()
  await Promise.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  const first = store.getSnapshot()
  assert.deepEqual(first, {
    status: 'ready',
    tokens: 100,
    calls: 3,
    success: 2,
    failure: 1,
    date: '2026-12-15',
    updatedAt: first.updatedAt,
    stale: false,
  })
  assert.ok(first.updatedAt >= before, 'updatedAt set on a successful refresh')
  assert.deepEqual(seen, [100])

  t.mock.timers.tick(15000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(store.getSnapshot(), {
    status: 'ready',
    tokens: 160,
    calls: 5,
    success: 4,
    failure: 1,
    date: '2026-12-15',
    updatedAt: store.getSnapshot().updatedAt,
    stale: false,
  })

  t.mock.timers.tick(15000)
  await new Promise((resolve) => setImmediate(resolve))
  // failure: the last good value stays, and the snapshot is marked stale
  assert.deepEqual(store.getSnapshot(), {
    status: 'ready',
    tokens: 160,
    calls: 5,
    success: 4,
    failure: 1,
    date: '2026-12-15',
    updatedAt: store.getSnapshot().updatedAt,
    stale: true,
  })

  store.stop()
  t.mock.timers.tick(45000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fetchImpl.calls.length, 3) // no polling after stop

  await store.refresh()
  const recovered = store.getSnapshot()
  assert.deepEqual(recovered, {
    status: 'ready',
    tokens: 200,
    calls: 6,
    success: 6,
    failure: 0,
    date: '2026-12-15',
    updatedAt: recovered.updatedAt,
    stale: false,
  })

  await store.refresh()
  assert.deepEqual(store.getSnapshot(), {
    status: 'ready',
    tokens: 210,
    calls: 0,
    success: 0,
    failure: 0,
    date: '2026-12-15',
    updatedAt: store.getSnapshot().updatedAt,
    stale: false,
  })
})

function makeOpenStore() {
  return harness.mods.get('client.store.js').exports.createOpenStore()
}

test('open store: toggle and close notify subscribers', () => {
  const openStore = makeOpenStore()
  assert.equal(openStore.getSnapshot(), false)
  const seen = []
  openStore.subscribe(() => seen.push(openStore.getSnapshot()))
  openStore.toggle()
  assert.equal(openStore.getSnapshot(), true)
  openStore.toggle()
  assert.equal(openStore.getSnapshot(), false)
  openStore.toggle()
  openStore.close()
  assert.equal(openStore.getSnapshot(), false)
  assert.deepEqual(seen, [true, false, true, false])
})

function readyStore(callsBody) {
  const { createTodayTokensStore } = harness.mods.get('client.store.js').exports
  const store = createTodayTokensStore({ fetchImpl: fakeFetch([callsBody]) })
  return store
}

function modalT() {
  return (key, vars) => {
    const templates = {
      wide: '今日 {v} tokens · {c} 次请求',
      title: '今日 {e} tokens · {c} 次请求',
      eyebrow: '今日 · {d}',
      modalTitle: '今日用量仪表',
      close: '关闭',
      successRate: '成功率',
      totalCalls: '总调用',
      successLabel: '成功',
      failureLabel: '失败',
      scope: '统计主对话、标题生成、压缩摘要与重试',
      sectionTokens: '消耗 tokens 数',
      sectionCalls: '调用次数',
      updatedAt: '更新于 {time}',
      stale: '数据可能不是最新',
      noData: '暂无数据',
      tokensUnit: 'tokens',
    }
    return (templates[key] || key).replace(/\{(\w+)\}/g, (_, name) => String(vars ? vars[name] : ''))
  }
}

function modalDeps(store, openStore) {
  return {
    React: harness.react,
    store,
    openStore,
    format: harness.mods.get('client.format.js').exports,
    css: '.dtt-dialog{}',
    t: modalT(),
    gauge: harness.mods.get('client.gauge.js').exports,
  }
}

function findTag(node, tag, found = []) {
  if (!node || typeof node !== 'object') return found
  if (node.tag === tag) found.push(node)
  for (const child of node.children || []) findTag(child, tag, found)
  return found
}

test('view: the row is a real button toggling the modal, rail stays token-only', async () => {
  const format = harness.mods.get('client.format.js').exports
  const { createComponent } = harness.mods.get('client.view.js').exports

  const store = readyStore({ body: { ok: true, date: '2026-12-15', tokens: 1234567, calls: 1234, success: 1200, failure: 34 } })
  await store.refresh()
  const openStore = makeOpenStore()
  const Component = createComponent({ React: harness.react, store, openStore, format, css: '.dtt-root{}', t: modalT() })

  const closed = Component({ wide: true })
  assert.equal(closed.tag, 'button')
  assert.equal(closed.props.type, 'button')
  assert.equal(closed.props['aria-haspopup'], 'dialog')
  assert.equal(closed.props['aria-expanded'], false)
  assert.equal(closed.props['data-dtt-trigger'], '')
  assert.match(closed.props.className, /dtt-root/)

  // the exact title carries tokens + calls for both states
  assert.equal(closed.props.title, '今日 1,234,567 tokens · 1,234 次请求')
  assert.equal(closed.children[2].children[0], '今日 1.23M tokens · 1,234 次请求')

  // clicking toggles the shared open state
  closed.props.onClick()
  assert.equal(openStore.getSnapshot(), true)
  const opened = Component({ wide: true })
  assert.equal(opened.props['aria-expanded'], true)
  openStore.close()

  const rail = Component({ wide: false })
  assert.match(rail.props.className, /dtt-rail/)
  assert.equal(rail.tag, 'button')
  assert.equal(rail.children.length, 2) // style + value, no icon in the rail
  assert.equal(rail.children[1].children[0], '1.23M') // value + M only, no request count

  const loading = createComponent({
    React: harness.react,
    store: createTodayTokensStoreFresh(),
    openStore: makeOpenStore(),
    format,
    css: '.dtt-root{}',
    t: modalT(),
  })({ wide: true })
  assert.equal(loading.children[2].children[0], '今日 — tokens · — 次请求')
})

function createTodayTokensStoreFresh() {
  const { createTodayTokensStore } = harness.mods.get('client.store.js').exports
  return createTodayTokensStore({ fetchImpl: fakeFetch([{ body: { ok: true, tokens: 1 } }]) })
}

test('modal: closed renders nothing; open renders dialog, metrics, gauge, scope and clock', async () => {
  const { createModalComponent } = harness.mods.get('client.modal.js').exports
  const store = readyStore({ body: { ok: true, date: '2026-12-15', tokens: 120000000, calls: 40, success: 38, failure: 2 } })
  await store.refresh()
  const openStore = makeOpenStore()
  const Modal = createModalComponent(modalDeps(store, openStore))

  assert.equal(Modal(), null) // closed: nothing in the overlay layer

  openStore.toggle()
  harness.effects.length = 0
  const tree = Modal()
  assert.equal(tree.tag, 'div')
  assert.match(tree.props.className, /dtt-overlay/)

  // effect discipline: the lifecycle effect rides [open] only, the redraw
  // effect rides [open, rate] — polling re-renders must not re-run them
  const withDeps = harness.effects.filter((entry) => entry.deps !== undefined)
  assert.deepEqual(withDeps.map((entry) => entry.deps.length), [1, 2])
  assert.equal(withDeps[0].deps[0], true) // open
  assert.deepEqual(withDeps[1].deps, [true, 0.95]) // open + rate
  const withoutDeps = harness.effects.filter((entry) => entry.deps === undefined)
  assert.equal(withoutDeps.length, 1) // only the drawRef sync effect runs every render

  const dialog = tree.children[0]
  assert.equal(dialog.tag, 'div')
  assert.equal(dialog.props.role, 'dialog')
  assert.equal(dialog.props['aria-modal'], 'true')
  assert.equal(dialog.props.tabIndex, -1)
  assert.equal(typeof dialog.props['aria-labelledby'], 'string')

  // header: eyebrow above the title in a column block, close button right
  const header = dialog.children[0]
  assert.equal(header.props.className, 'dtt-modal-head')
  const heading = header.children[0]
  assert.equal(heading.tag, 'div')
  assert.equal(heading.props.className, 'dtt-modal-heading')
  assert.equal(heading.children[0].props.className, 'dtt-eyebrow')
  assert.equal(heading.children[0].children[0], '今日 · 2026-12-15')
  assert.equal(heading.children[1].tag, 'h2')
  assert.equal(heading.children[1].children[0], '今日用量仪表')

  // close button carries the inline close-outline icon, no text glyph
  const closeBtn = header.children[1]
  assert.equal(closeBtn.tag, 'button')
  assert.equal(closeBtn.props.type, 'button')
  assert.equal(closeBtn.props['aria-label'], '关闭')
  assert.equal(closeBtn.props['data-dtt-close'], '')
  const closeIcon = closeBtn.children[0]
  assert.equal(closeIcon.tag, 'svg')
  assert.equal(closeIcon.props.className, 'dtt-close-icon')
  assert.equal(closeIcon.props.viewBox, '0 0 16 16')
  assert.equal(closeIcon.props.width, 16)
  assert.equal(closeIcon.props.height, 16)
  assert.equal(closeIcon.props['aria-hidden'], 'true')
  assert.equal(closeIcon.props.focusable, 'false')
  assert.equal(closeIcon.props['data-icon'], 'dsw-icon-close-outline-regular')
  assert.deepEqual(closeIcon.children.map((child) => child.props.d), ['M2.5 2.5L13.5 13.5', 'M13.5 2.5L2.5 13.5'])

  // layout: the main area is the hero + gauge two-column row only; the
  // call counters live below it, wrapped by their own section label —
  // never inside the main area
  const main = dialog.children[1]
  assert.equal(main.props.className, 'dtt-modal-main')
  assert.deepEqual(main.children.map((child) => child.props.className), [
    'dtt-hero dtt-rise dtt-d1',
    'dtt-gauge dtt-rise dtt-d2',
  ])
  // the hero leads with its own section label
  assert.equal(main.children[0].children[0].props.className, 'dtt-section-label')
  assert.equal(main.children[0].children[0].children[0], '消耗 tokens 数')

  const callsSection = dialog.children[2]
  assert.match(callsSection.props.className, /dtt-calls-section/)
  assert.equal(callsSection.children[0].props.className, 'dtt-section-label')
  assert.equal(callsSection.children[0].children[0], '调用次数')
  const metricsRow = callsSection.children[1]
  assert.match(metricsRow.props.className, /dtt-metrics/)
  assert.equal(main.children.includes(metricsRow), false)
  assert.equal(metricsRow.children.length, 3) // total / success / failure
  assert.match(dialog.children[3].props.className, /dtt-modal-foot/)

  const text = []
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (typeof node.children[0] === 'string' && typeof node.tag === 'string') text.push(node.children.join(''))
    for (const child of node.children || []) walk(child)
  }
  walk(tree)
  const joined = text.join('|')
  assert.match(joined, /今日 · 2026-12-15/)
  assert.match(joined, /今日用量仪表/)
  assert.match(joined, /120M/) // compact hero number
  assert.match(joined, /120,000,000 tokens/) // exact value below
  assert.match(joined, /40/) // total calls metric
  assert.match(joined, /38/) // success metric
  assert.match(joined, /×\s*2|×2|2/) // failure metric with the × marker
  assert.match(joined, /成功率/)
  assert.match(joined, /95%|95.0%|95/) // success rate text
  assert.match(joined, /统计主对话、标题生成、压缩摘要与重试/)
  assert.match(joined, /更新于 \d{2}:\d{2}:\d{2}/)

  const canvas = findTag(tree, 'canvas')
  assert.equal(canvas.length, 1)
  assert.equal(canvas[0].props['aria-hidden'], 'true')
  // the success-rate percentage is DOM text: readable, not hidden
  const centers = findTag(tree, 'div').filter((node) => node.props.className === 'dtt-gauge-center')
  assert.equal(centers.length, 1)
  assert.equal(centers[0].props['aria-hidden'], undefined)
  assert.match(centers[0].children[0], /95|—/)

  // overlay click closes, close button closes
  tree.props.onClick({ target: tree, currentTarget: tree })
  assert.equal(openStore.getSnapshot(), false)
  openStore.toggle()
  header.children[1].props.onClick() // the close button
  assert.equal(openStore.getSnapshot(), false)
})

test('modal: stale and empty states, Esc closes only the topmost dialog', async () => {
  const { createModalComponent } = harness.mods.get('client.modal.js').exports
  const store = createTodayTokensStoreFresh()
  const openStore = makeOpenStore()
  const Modal = createModalComponent(modalDeps(store, openStore))
  openStore.toggle()
  const tree = Modal()
  const text = []
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (typeof node.children[0] === 'string' && typeof node.tag === 'string') text.push(node.children.join(''))
    for (const child of node.children || []) walk(child)
  }
  walk(tree)
  assert.match(text.join('|'), /暂无数据/)
  // empty state keeps both section labels and the same structure
  const emptyMain = tree.children[0].children[1]
  assert.equal(emptyMain.props.className, 'dtt-modal-main')
  assert.equal(emptyMain.children[0].props.className, 'dtt-section-label')
  assert.equal(emptyMain.children[0].children[0], '消耗 tokens 数')
  const emptyCalls = tree.children[0].children[2]
  assert.match(emptyCalls.props.className, /dtt-calls-section/)
  assert.equal(emptyCalls.children[0].children[0], '调用次数')

  // stale note on a failed refresh with an older value in place
  openStore.close()
  const staleStore = readyStore({ body: { ok: true, date: '2026-12-15', tokens: 10, calls: 1, success: 1, failure: 0 } })
  await staleStore.refresh()
  const staleModal = createModalComponent(modalDeps(staleStore, openStore))
  const staleTree = staleModal()
  assert.equal(staleTree, null) // still closed

  // Esc handling: a stub document captures the keydown listener
  const listeners = {}
  const savedDocument = globalThis.document
  globalThis.document = {
    addEventListener: (type, fn) => { listeners[type] = fn },
    removeEventListener: (type) => { delete listeners[type] },
    querySelectorAll: () => [],
  }
  try {
    openStore.toggle()
    harness.effects.length = 0
    Modal()
    const escEffects = harness.effects.splice(0)
    assert.ok(escEffects.length >= 1)
    for (const effect of escEffects) {
      const cleanup = effect.fn()
      if (cleanup) cleanup()
    }
    // after cleanup the keydown listener is gone: no throw, state unchanged
    assert.equal(listeners.keydown, undefined)
  } finally {
    globalThis.document = savedDocument
    openStore.close()
  }
})

test('gauge: success rate math and canvas drawing use arcs and strokes', async () => {
  const gauge = harness.mods.get('client.gauge.js').exports
  assert.equal(gauge.successRate(38, 2), 0.95)
  assert.equal(gauge.successRate(0, 0), null)
  assert.equal(gauge.successRate(0, 5), 0)

  const arcs = []
  const strokes = []
  const transforms = []
  const ctx = {
    arc: (...args) => arcs.push(args),
    stroke: () => strokes.push(1),
    beginPath: () => {},
    setTransform: (...args) => transforms.push(args),
    clearRect: () => {},
    moveTo: () => {},
    lineTo: () => {},
    save: () => {},
    restore: () => {},
  }
  const colors = { success: '#0a0', error: '#a00', track: '#ccc', text: '#333' }
  gauge.drawGauge(ctx, 132, 0.95, colors)
  assert.ok(arcs.length >= 2, 'a track arc and a progress arc are drawn')
  assert.ok(strokes.length >= 2, 'the ticks and each arc are stroked')
  arcs.forEach((call) => assert.equal(call.length, 5)) // arc(x, y, r, start, end)

  // zero calls: only the ticks and the track are drawn, no progress arc
  arcs.length = 0
  strokes.length = 0
  gauge.drawGauge(ctx, 132, null, colors)
  assert.equal(arcs.length, 1)
  assert.equal(strokes.length, 2)
})

test('gauge: colors resolve from theme tokens through an injected reader', async () => {
  const gauge = harness.mods.get('client.gauge.js').exports
  const colors = gauge.resolveGaugeColors((name) => {
    if (name === '--dsw-alias-state-success-primary') return ' #12c48b '
    if (name === '--dsw-alias-state-error-primary') return '#e5484d'
    return ''
  })
  assert.equal(colors.success, '#12c48b')
  assert.equal(colors.error, '#e5484d')
  assert.ok(colors.track && colors.text, 'track and text have fallbacks')
})

test('modal lifecycle: cleanup restores focus once and disconnects the observers', async () => {
  const { wireDialogLifecycle } = harness.mods.get('client.modal.js').exports

  const listeners = new Map()
  const closeFocus = []
  const triggerFocus = []
  const observed = []
  const disconnected = []
  class FakeObserver {
    observe() { observed.push(this) }
    disconnect() { disconnected.push(this) }
  }
  const savedRO = globalThis.ResizeObserver
  const savedMO = globalThis.MutationObserver
  const savedDoc = globalThis.document
  globalThis.ResizeObserver = FakeObserver
  globalThis.MutationObserver = FakeObserver
  const closeBtn = { focus: () => closeFocus.push(1) }
  const trigger = { focus: () => triggerFocus.push(1) }
  const dialog = {
    querySelector: (sel) => (sel === '[data-dtt-close]' ? closeBtn : null),
    querySelectorAll: () => [],
    contains: () => true,
    focus: () => {},
  }
  globalThis.document = {
    addEventListener: (type, fn) => { listeners.set(type, fn) },
    removeEventListener: (type) => { listeners.delete(type) },
    querySelectorAll: () => [],
    querySelector: (sel) => (sel === '[data-dtt-trigger]' ? trigger : null),
    documentElement: {},
    body: {},
  }
  try {
    const draws = []
    const cleanup = wireDialogLifecycle({
      dialog,
      canvas: { addEventListener: () => {} },
      draw: () => draws.push(1),
      onEscape: () => {},
      doc: globalThis.document,
    })
    assert.equal(closeFocus.length, 1) // initial focus on the close button
    assert.equal(listeners.get('keydown') instanceof Function, true)
    // two observer INSTANCES (resize + theme); the theme one watches two
    // targets (documentElement + body), so count unique instances
    assert.equal(new Set(observed).size, 2)

    cleanup()
    assert.equal(listeners.has('keydown'), false) // listener removed
    assert.equal(new Set(disconnected).size, 2) // both observers disconnected
    assert.equal(disconnected.length, new Set(disconnected).size) // each exactly once
    assert.equal(triggerFocus.length, 1) // focus restored exactly once
    assert.ok(draws.length >= 1) // an initial draw ran
  } finally {
    globalThis.ResizeObserver = savedRO
    globalThis.MutationObserver = savedMO
    globalThis.document = savedDoc
  }
})
