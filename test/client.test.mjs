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
    createElement: (tag, props, ...children) => {
      // freeze like React dev does: real elements and their props/children
      // are frozen, so any plugin-side mutation of an `h()` result throws
      // (strict mode) instead of silently corrupting the render tree
      const element = { tag, props, children }
      Object.freeze(children)
      if (props !== null && typeof props === 'object') Object.freeze(props)
      Object.freeze(element)
      return element
    },
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useRef: (value) => ({ current: value }),
    // record the dependency arrays too: the review fixes pin the lifecycle
    // effect to [open] and the redraw effect to [open, snapshot]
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
  for (const name of ['client.locale.js', 'client.format.js', 'client.store.js', 'client.css.js', 'client.view.js', 'client.modal.js', 'client.gauge.js', 'client.chart.js']) {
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

  for (const name of ['client.locale.js', 'client.format.js', 'client.store.js', 'client.css.js', 'client.view.js', 'client.modal.js', 'client.gauge.js', 'client.chart.js']) {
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
            loading: { zh: '正在玩命计算中...', en: 'Crunching the numbers...' },
            weekTitle: { zh: '近 7 日', en: 'Last 7 days' },
            weekTotal: { zh: '合计 {v} tokens · {c} 次请求', en: 'Total {v} tokens · {c} requests' },
            weekTotalTitle: { zh: '近 7 日合计 {e} tokens · {c} 次请求', en: '7-day total {e} tokens · {c} requests' },
            detailsShow: { zh: '查看明细', en: 'View details' },
            detailsBack: { zh: '返回图表', en: 'Back to chart' },
            legendTokens: { zh: 'Tokens（柱）', en: 'Tokens (bars)' },
            legendCalls: { zh: '请求数（线）', en: 'Requests (line)' },
            weekEmpty: { zh: '近 7 日暂无数据', en: 'No data in the last 7 days' },
            colDate: { zh: '日期', en: 'Date' },
            colTokens: { zh: 'Tokens', en: 'Tokens' },
            colCalls: { zh: '请求', en: 'Requests' },
            colSuccess: { zh: '成功', en: 'Succeeded' },
            colFailure: { zh: '失败', en: 'Failed' },
            todayDate: { zh: '今天 {d}', en: 'Today {d}' },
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
    assert.equal(ctx.dictionaries[0].dict.zh.detailsShow, '查看明细')
    assert.equal(ctx.dictionaries[0].dict.zh.detailsBack, '返回图表')
    assert.equal(ctx.dictionaries[0].dict.en.detailsShow, 'View details')
    assert.equal(ctx.dictionaries[0].dict.en.detailsBack, 'Back to chart')
    assert.equal(ctx.dictionaries[0].dict.zh.detailsHide, undefined)
    assert.equal(ctx.dictionaries[0].dict.en.detailsHide, undefined)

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
  assert.equal(formatCompact(100000000), '100M') // strict boundary: exactly 100M stays M
  assert.equal(formatCompact(100000001), '1亿')
  assert.equal(formatCompact(131031123), '1.31亿')
  assert.equal(formatCompact(130000000), '1.3亿')
  assert.equal(formatCompact(200000000), '2亿')
  assert.equal(formatCompact(2500000000), '25亿')
  assert.equal(formatCompact(1e12), '10000亿')
  assert.equal(formatCompact(-1), '0')
  assert.equal(formatCompact(NaN), '0')

  assert.equal(formatMilli(0), '0M')
  assert.equal(formatMilli(999), '0M')
  assert.equal(formatMilli(500000), '0.5M')
  assert.equal(formatMilli(999999), '1M')
  assert.equal(formatMilli(1234567), '1.23M')
  assert.equal(formatMilli(100000000), '100M') // strict boundary: exactly 100M stays M
  assert.equal(formatMilli(100000001), '1亿')
  assert.equal(formatMilli(131031123), '1.31亿')
  assert.equal(formatMilli(130000000), '1.3亿')
  assert.equal(formatMilli(200000000), '2亿')
  assert.equal(formatMilli(2500000000), '25亿')
  assert.equal(formatMilli(1e12), '10000亿')
  assert.equal(formatMilli(-1), '0M')
  assert.equal(formatMilli(NaN), '0M')

  assert.equal(formatExact(0), '0')
  assert.equal(formatExact(999), '999')
  assert.equal(formatExact(1234567), '1,234,567')
  assert.equal(formatExact(12345678901), '12,345,678,901')

  assert.equal(formatClock(new Date(2026, 11, 15, 9, 5, 3).getTime()), '09:05:03')
  assert.equal(formatClock(new Date(2026, 11, 15, 23, 59, 59).getTime()), '23:59:59')
})

test('format: formatMonthDay splits the key textually and degrades safely', async () => {
  const { formatMonthDay } = harness.mods.get('client.format.js').exports
  assert.equal(formatMonthDay('2026-12-15'), '12-15')
  assert.equal(formatMonthDay('2026-01-05'), '01-05')
  assert.equal(formatMonthDay('2024-02-29'), '02-29')
  for (const bad of [undefined, null, '', '2026-12-1', '15-12-2026', '2026-13-01', '2026-02-30', 'not-a-date', 42, {}]) {
    assert.equal(formatMonthDay(bad), '—')
  }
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
  assert.match(CSS, /\.dtt-dialog\{[^}]*width:min\(600px,calc\(100vw - 24px\)\)/)
  assert.match(CSS, /\.dtt-dialog\{[^}]*max-height:calc\(100vh - 48px\)/)
  assert.match(CSS, /\.dtt-dialog\{[^}]*overflow:auto/)
  assert.match(CSS, /\.dtt-dialog\{[^}]*background:var\(--dsw-alias-bg-layer-2,/)
  assert.match(CSS, /\.dtt-dialog\{[^}]*box-shadow:var\(--dsw-elevation-prominent,/)
  assert.match(CSS, /border-inline-start:1px solid var\(--dsw-alias-border-l2,/)
  assert.match(CSS, /color:var\(--dsw-alias-state-warn-primary,var\(--dsw-alias-label-secondary\)\)/)
  assert.match(CSS, /\.dtt-gauge-canvas\{[^}]*width:120px;height:120px/)
  // the hero number shrank to make room for the 7-day section
  assert.match(CSS, /\.dtt-hero-num\{[^}]*font-size:44px/)
  assert.match(CSS, /\.dtt-section-label\{[^}]*color:var\(--dsw-alias-label-secondary\)/)
  assert.match(CSS, /\.dtt-calls-section\{[^}]*flex-direction:column/)
  assert.match(CSS, /\.dtt-close-icon\{width:16px;height:16px;flex:none;display:block;/)
  // near-7-days views: the chart view (legend + chart/empty) and the
  // details card are mutually exclusive; hiding the chart view keeps its
  // canvas mounted but display:none so the ResizeObserver stays bound.
  assert.match(CSS, /\.dtt-week-body\{[^}]*width:100%/)
  assert.match(CSS, /\.dtt-week-chart\{[^}]*display:flex;flex-direction:column;gap:10px/)
  assert.match(CSS, /\.dtt-week-chart\[hidden\]\{display:none;\}/)
  assert.doesNotMatch(CSS, /\.dtt-details-closed/)
  assert.doesNotMatch(CSS, /\.dtt-details\{/)
  // narrow screens: today area stacks, details scroll; the chart keeps
  // its full height so switching views never changes the dialog height
  assert.match(CSS, /@media \(max-width:559px\)\{[^@]*\.dtt-today\{[^}]*flex-direction:column/)
  // pin the whole one-line media block: a broken block close would leave a
  // stray global rule and an orphan `}`
  assert.match(CSS, /@media \(max-width:559px\)\{\.dtt-today\{flex-direction:column;align-items:stretch;\}\}/)
  assert.doesNotMatch(CSS, /@media \(max-width:559px\)\{[^@]*\.dtt-chart-canvas/)
  assert.doesNotMatch(CSS, /height:160px/)
  // the stylesheet stays brace-balanced (no orphan closing rule anywhere)
  assert.equal(CSS.split('{').length, CSS.split('}').length)
  assert.match(CSS, /\.dtt-details-scroll\{[^}]*overflow-x:auto/)
  assert.match(CSS, /\.dtt-details-card\{[^}]*overflow:hidden/)
  assert.match(CSS, /\.dtt-details-card\{[^}]*border:1px solid var\(--dsw-alias-border-l2,/)
  assert.match(CSS, /\.dtt-details-card\{[^}]*border-radius:12px/)
  assert.match(CSS, /\.dtt-details-card\{[^}]*background:color-mix\(in srgb,var\(--dsw-alias-label-primary,#fff\) 2\.5%,transparent\)/)
  assert.match(CSS, /\.dtt-table th\{[^}]*height:30px/)
  assert.match(CSS, /\.dtt-table th\{[^}]*padding:0 12px/)
  assert.match(CSS, /\.dtt-table th\{[^}]*font-size:11px/)
  assert.match(CSS, /\.dtt-table th\{[^}]*color:color-mix\(in srgb,var\(--dsw-alias-label-tertiary\) 78%,transparent\)/)
  assert.match(CSS, /\.dtt-table th\{[^}]*background:color-mix\(in srgb,var\(--dsw-alias-label-primary,#fff\) 2%,transparent\)/)
  assert.match(CSS, /\.dtt-table th\{[^}]*border-bottom:1px solid var\(--dsw-alias-border-l2,/)
  assert.match(CSS, /\.dtt-table td\{[^}]*height:30px/)
  assert.match(CSS, /\.dtt-table td\{[^}]*padding:0 12px/)
  assert.match(CSS, /\.dtt-table td\{[^}]*border-bottom-color:color-mix\(in srgb,var\(--dsw-alias-border-l2,rgba\(128,128,128,0\.25\)\) 55%,transparent\)/)
  assert.match(CSS, /\.dtt-table td\{[^}]*transition:background-color 130ms ease,box-shadow 130ms ease/)
  assert.match(CSS, /\.dtt-table th\.dtt-th-num\{text-align:end;\}/)
  assert.match(CSS, /\.dtt-table td\.dtt-td-num\{text-align:end;\}/)
  assert.match(CSS, /\.dtt-table td\.dtt-td-tokens\{font-weight:500;\}/)
  assert.match(CSS, /\.dtt-table td\.dtt-td-failure\{color:var\(--dsw-alias-state-error-primary,/)
  assert.match(CSS, /\.dtt-table td\.dtt-td-zero\{color:var\(--dsw-alias-label-tertiary\);\}/)
  assert.match(CSS, /\.dtt-today-chip\{[^}]*border-radius:999px/)
  assert.match(CSS, /\.dtt-table tbody tr\.dtt-tr-today td\{background:color-mix\(in srgb,var\(--dsw-alias-state-business-primary,#3b82f6\) 6%,transparent\);\}/)
  assert.match(CSS, /\.dtt-table tbody tr\.dtt-tr-today td:first-child\{box-shadow:inset 2px 0 0 var\(--dsw-alias-state-business-primary,#3b82f6\);\}/)
  assert.match(CSS, /@media \(hover:hover\)\{\.dtt-table tbody tr:hover td\{background:var\(--dsw-alias-interactive-bg-hover\);\}\.dtt-table tbody tr:hover td:first-child\{box-shadow:inset 2px 0 0 var\(--dsw-alias-state-business-primary,#3b82f6\);\}\}/)
  assert.match(CSS, /\.dtt-table tbody tr:last-child td\{border-bottom:none;\}/)
  assert.doesNotMatch(CSS, /\.dtt-table[^{]*\{[^}]*cursor:pointer/)
  assert.match(CSS, /@media \(prefers-reduced-motion:reduce\)\{[^@]*\.dtt-table td\{transition:none;\}/)
  // loading placeholder: centered spinner block + reduced-motion shutdown
  assert.match(CSS, /\.dtt-loading\{[^}]*align-items:center/)
  assert.match(CSS, /\.dtt-spinner\{[^}]*animation:dtt-spin/)
  // DSH sets a global superellipse corner-shape; the round spinner must opt out
  // explicitly or border-radius:50% renders as a squircle.
  assert.match(CSS, /\.dtt-spinner\{[^}]*corner-shape:round/)
  assert.match(CSS, /\.dtt-tooltip\{[^}]*pointer-events:none/)
  assert.match(CSS, /\.dtt-tooltip\{[^}]*position:absolute/)
  assert.match(CSS, /\.dtt-tooltip\{[^}]*z-index:1/)
  // the card fades in/out through a visible class: hidden base state,
  // shown while hovering; the transition only moves opacity/visibility —
  // the inline left/top stays instant so following the pointer never lags
  assert.match(CSS, /\.dtt-tooltip\{[^}]*opacity:0;/)
  assert.match(CSS, /\.dtt-tooltip\{[^}]*visibility:hidden;/)
  // ECharts-like timing: 0.2s cubic-bezier fade, 100ms hideDelay on the
  // way out (visibility clears after the delay finishes)
  assert.match(CSS, /\.dtt-tooltip\{[^}]*transition:opacity 200ms cubic-bezier\(0\.23,1,0\.32,1\) 100ms,visibility 0s linear 300ms;/)
  assert.match(CSS, /\.dtt-tooltip-visible\{opacity:1;visibility:visible;transition:opacity 200ms cubic-bezier\(0\.23,1,0\.32,1\) 0s,visibility 0s linear 0s;\}/)
  // reduced motion switches the fade off: the card shows/hides instantly
  assert.match(CSS, /@media \(prefers-reduced-motion:reduce\)\{[^@]*\.dtt-tooltip\{transition:none;\}/)
  // the card is placed by the inline left/top style that follows the
  // pointer: the stylesheet must not pin a top edge or re-center it
  // behind that inline style
  assert.doesNotMatch(CSS, /\.dtt-tooltip\{[^}]*top:/)
  assert.doesNotMatch(CSS, /\.dtt-tooltip\{[^}]*transform:/)
  assert.match(CSS, /\.dtt-table\{[^}]*min-width:380px/)
  assert.match(CSS, /\.dtt-chart-canvas\{[^}]*width:100%;height:223px/)
  assert.match(CSS, /\.dtt-legend-swatch\{[^}]*background:var\(--dsw-alias-state-business-primary/)
  assert.match(CSS, /\.dtt-legend-line\{[^}]*border-top:2px solid var\(--dsw-alias-label-primary/)
  assert.match(CSS, /\.dtt-table td\{[^}]*font-variant-numeric:tabular-nums/)
  assert.match(CSS, /@media \(prefers-reduced-motion:reduce\)\{[^@]*\.dtt-spinner\{[^}]*animation:none/)
  // entrance animation only moves opacity/transform, and reduced motion kills it
  assert.match(CSS, /@keyframes dtt-rise-in\{[^@]*opacity/)
  assert.match(CSS, /@media \(prefers-reduced-motion:reduce\)\{[^@]*\.dtt-rise\{[^}]*animation:none/)
  // the tokens that do not exist in the shell must not come back
  for (const ghost of ['--dsw-alias-mask,', '--dsw-alias-bg-float', '--dsw-alias-bg-primary', '--dsw-shadow-lg', '--dsw-elevation-lg,', '--dsw-alias-border-primary', '--dsw-alias-state-warning-primary']) {
    assert.equal(CSS.includes(ghost), false, `ghost token ${ghost} must be gone`)
  }
})

test('css: view-switch icons and equal-height chart / details views', async () => {
  const { CSS } = harness.mods.get('client.css.js').exports
  const { CHART_HEIGHT } = harness.mods.get('client.modal.js').exports
  // the rendered chart height matches the stylesheet rule
  assert.equal(CHART_HEIGHT, 223)
  assert.match(CSS, /\.dtt-chart-canvas\{display:block;width:100%;height:223px;\}/)
  // the switch icon is a static inline SVG: no rotating chevron leftovers
  assert.match(CSS, /\.dtt-details-icon\{width:12px;height:12px;flex:none;display:block;\}/)
  assert.doesNotMatch(CSS, /\.dtt-chevron/)
  assert.doesNotMatch(CSS, /@media \(prefers-reduced-motion:reduce\)\{[^@]*chevron/)
  // 223px canvas + 16px legend line-height + 10px week-chart gap = 249px,
  // the measured height of the details card (table rows are all 30px).
  assert.match(CSS, /\.dtt-week-chart\{width:100%;display:flex;flex-direction:column;gap:10px;\}/)
  assert.match(CSS, /\.dtt-legend-item\{[^}]*line-height:16px/)
  // the all-zero empty state occupies the same 223px box as the canvas so
  // the dialog height also stays put when toggling a zero week
  assert.match(CSS, /\.dtt-empty-week\{[^}]*box-sizing:border-box;[^}]*min-height:223px/)
  assert.match(CSS, /\.dtt-empty-week\{[^}]*display:flex;align-items:center;justify-content:center/)
  // details table geometry: 1 header + 7 rows, every row fixed at 30px
  assert.match(CSS, /\.dtt-table th\{[^}]*height:30px/)
  assert.match(CSS, /\.dtt-table td\{[^}]*height:30px/)
  // horizontal scrolling on narrow screens must not grow the card through
  // a layout-taking scrollbar: rows keep 30px and the bar stays hidden
  assert.match(CSS, /\.dtt-details-scroll\{[^}]*overflow-x:auto;[^}]*scrollbar-width:none;/)
  assert.match(CSS, /\.dtt-details-scroll::-webkit-scrollbar\{display:none;\}/)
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
    days: null,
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
    days: null,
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
    days: null,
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
    days: null,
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
    days: null,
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
    days: null,
    updatedAt: store.getSnapshot().updatedAt,
    stale: false,
  })
})

test('store: the days window is parsed oldest → newest and degrades on bad shapes', async () => {
  const { createTodayTokensStore } = harness.mods.get('client.store.js').exports

  const fetchImpl = fakeFetch([
    // dates arrive unsorted; dirty rows drop or zero-fill
    { body: {
      ok: true,
      date: '2026-12-15',
      tokens: 100,
      calls: 3,
      success: 2,
      failure: 1,
      days: [
        { date: '2026-12-15', tokens: 100, success: 2, failure: 1 },
        { date: '2026-12-09', tokens: -5, calls: NaN, success: NaN, failure: NaN }, // bad amounts → 0
        { date: '2026-12-14', tokens: 40, calls: 2, success: 2, failure: 0 },
        { date: 'not-a-date', tokens: 99 }, // dropped
        'garbage', // dropped
        { date: '2026-12-13' }, // calls missing → success+failure = 0
      ],
    } },
  ])
  const store = createTodayTokensStore({ fetchImpl })
  await store.refresh()
  const snapshot = store.getSnapshot()
  assert.deepEqual(snapshot.days, [
    { date: '2026-12-09', tokens: 0, calls: 0, success: 0, failure: 0 },
    { date: '2026-12-13', tokens: 0, calls: 0, success: 0, failure: 0 },
    { date: '2026-12-14', tokens: 40, calls: 2, success: 2, failure: 0 },
    { date: '2026-12-15', tokens: 100, calls: 3, success: 2, failure: 1 },
  ])

  // non-array shapes degrade to null; missing days stay null
  const nullStore = createTodayTokensStore({ fetchImpl: fakeFetch([{ body: { ok: true, tokens: 1, days: 'no' } }]) })
  await nullStore.refresh()
  assert.equal(nullStore.getSnapshot().days, null)
})

test('store: unchanged days do not emit, changed days do; failures keep ready days stale', async (t) => {
  const { createTodayTokensStore } = harness.mods.get('client.store.js').exports
  const days = [
    { date: '2026-12-14', tokens: 10, calls: 1, success: 1, failure: 0 },
    { date: '2026-12-15', tokens: 20, calls: 2, success: 2, failure: 0 },
  ]
  const sameTopLevel = { ok: true, date: '2026-12-15', tokens: 20, calls: 2, success: 2, failure: 0 }
  // pin Date.now: two identical bodies must then be snapshot-identical
  t.mock.timers.enable({ apis: ['Date'] })
  const fetchImpl = fakeFetch([
    { body: { ...sameTopLevel, days } },
    { body: { ...sameTopLevel, days } }, // identical: no subscriber notification
    { body: { ...sameTopLevel, days: days.map((d) => ({ ...d, tokens: d.tokens + 5 })) } }, // days changed, top level identical: must emit
    new Error('network down'),
    { body: { ...sameTopLevel, days } }, // recovers: stale clears
  ])
  const store = createTodayTokensStore({ fetchImpl })
  const seen = []
  store.subscribe(() => seen.push(store.getSnapshot()))
  await store.refresh()
  assert.equal(seen.length, 1)

  await store.refresh() // identical body (pinned clock): the deep days compare keeps it quiet
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].days, days)

  await store.refresh() // only the days changed: the comparison includes them and emits
  assert.equal(seen.length, 2)
  assert.deepEqual(seen[1].days, days.map((d) => ({ ...d, tokens: d.tokens + 5 })))
  assert.equal(seen[1].tokens, 20)

  await store.refresh() // failure: keep the last good value, mark stale, keep days
  assert.deepEqual(
    { tokens: store.getSnapshot().tokens, stale: store.getSnapshot().stale, days: store.getSnapshot().days },
    { tokens: 20, stale: true, days: store.getSnapshot().days },
  )
  assert.equal(seen.length, 3)

  await store.refresh()
  assert.equal(store.getSnapshot().stale, false)
  assert.equal(seen.length, 4)
  t.mock.timers.reset()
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
      scope: '口径：主对话与 LLM 压缩摘要计 tokens；标题生成计为 1 次成功请求，但不计 tokens、无失败记录；重试尝试计为失败，重试事件不重复计。',
      sectionTokens: '消耗 tokens 数',
      sectionCalls: '调用次数',
      updatedAt: '更新于 {time}',
      stale: '数据可能不是最新',
      tokensUnit: 'tokens',
      loading: '正在玩命计算中...',
      weekTitle: '近 7 日',
      weekTotal: '合计 {v} tokens · {c} 次请求',
      weekTotalTitle: '近 7 日合计 {e} tokens · {c} 次请求',
      detailsShow: '查看明细',
      detailsBack: '返回图表',
      legendTokens: 'Tokens（柱）',
      legendCalls: '请求数（线）',
      weekEmpty: '近 7 日暂无数据',
      colDate: '日期',
      colTokens: 'Tokens',
      colCalls: '请求',
      colSuccess: '成功',
      colFailure: '失败',
      todayDate: '今天 {d}',
      todayMark: '今天',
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
    chart: harness.mods.get('client.chart.js').exports,
  }
}

/**
 * Minimal stateful React + DOM + rAF stand-in for tests that need the
 * modal's effects to actually run (open/close lifecycle, gauge sweep,
 * hover animation). The harness restores every global it touches.
 */
function createStatefulModalHarness(store, openStore, options = {}) {
  const { createModalComponent } = harness.mods.get('client.modal.js').exports
  let hookCursor = 0
  const refSlots = []
  const pendingEffects = []
  const statefulReact = {
    createElement: harness.react.createElement,
    useSyncExternalStore: harness.react.useSyncExternalStore,
    useRef(value) {
      const slot = hookCursor
      hookCursor += 1
      if (!refSlots[slot]) refSlots[slot] = { current: value }
      return refSlots[slot]
    },
    useEffect(fn, deps) { pendingEffects.push({ fn, deps }) },
  }
  const deps = modalDeps(store, openStore)
  const gaugeCalls = []
  const gaugeSpy = {
    ...deps.gauge,
    drawGauge(ctx, size, rate, colors, progress) {
      gaugeCalls.push({ size, rate, progress, argc: arguments.length })
      return deps.gauge.drawGauge(ctx, size, rate, colors, progress)
    },
  }
  const chartCalls = []
  const chartSpy = {
    ...deps.chart,
    drawChart(ctx, geometry, days, options) {
      chartCalls.push({ options, geometry, days })
    },
  }
  const Modal = createModalComponent({
    ...deps,
    React: statefulReact,
    gauge: gaugeSpy,
    chart: chartSpy,
  })

  const makeCanvas = (clientWidth, clientHeight) => {
    const state = {
      clientWidth,
      clientHeight,
      widthSets: 0,
      heightSets: 0,
      clearRects: 0,
      clientWidthReads: 0,
      clientHeightReads: 0,
    }
    const ctx = {
      clearRect() { state.clearRects += 1 },
      fillRect() {},
      fillText() {},
      arc() {},
      fill() {},
      stroke() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      setTransform() {},
      set globalAlpha(value) { this._globalAlpha = value },
      get globalAlpha() { return this._globalAlpha },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: '',
      font: '',
      textAlign: '',
    }
    let width = 0
    let height = 0
    const canvas = {
      get clientWidth() { state.clientWidthReads += 1; return state.clientWidth },
      get clientHeight() { state.clientHeightReads += 1; return state.clientHeight },
      state,
      getContext: () => ctx,
      addEventListener: () => {},
    }
    Object.defineProperty(canvas, 'width', {
      get: () => width,
      set: (value) => { width = value; state.widthSets += 1 },
    })
    Object.defineProperty(canvas, 'height', {
      get: () => height,
      set: (value) => { height = value; state.heightSets += 1 },
    })
    return canvas
  }
  const gaugeCanvas = makeCanvas(120, 120)
  const chartCanvas = makeCanvas(560, 180)
  const gaugeCenter = options.gaugeCenter || { textContent: '' }
  const tooltip = { style: {}, offsetWidth: 150, offsetHeight: 110 }
  const chartBlock = {
    clientWidth: 560,
    clientHeight: 180,
    getBoundingClientRect: () => ({ width: 560, height: 180, top: 200 }),
  }
  const dialog = {
    clientTop: 0,
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => true,
    focus: () => {},
    getBoundingClientRect: () => ({ width: 560, height: 400, top: 50 }),
  }
  const bindRefs = (node) => {
    if (!node || typeof node !== 'object') return
    const ref = node.props && node.props.ref
    const className = node.props && typeof node.props.className === 'string' ? node.props.className : ''
    if (ref) {
      if (node.tag === 'canvas' && className.includes('dtt-gauge-canvas')) ref.current = gaugeCanvas
      else if (className.includes('dtt-gauge-center')) ref.current = gaugeCenter
      else if (node.tag === 'canvas' && className.includes('dtt-chart-canvas')) ref.current = chartCanvas
      else if (className.includes('dtt-tooltip')) ref.current = tooltip
      else if (className === 'dtt-chart') ref.current = chartBlock
      else if (className.includes('dtt-dialog')) ref.current = dialog
    }
    for (const child of node.children || []) bindRefs(child)
  }
  const render = () => {
    hookCursor = 0
    pendingEffects.length = 0
    const tree = Modal()
    bindRefs(tree)
    return { tree, effects: pendingEffects.splice(0) }
  }
  const effectDeps = []
  const effectCleanups = []
  const runEffects = (rendered, first = false) => {
    rendered.effects.forEach((effect, index) => {
      if (effect.deps === undefined) {
        const cleanup = effect.fn()
        if (typeof cleanup === 'function') effectCleanups[index] = cleanup
        return
      }
      const previous = effectDeps[index]
      const changed = first || !previous || effect.deps.length !== previous.length
        || effect.deps.some((value, slot) => !Object.is(value, previous[slot]))
      if (!changed) return
      const oldCleanup = effectCleanups[index]
      effectCleanups[index] = undefined
      if (typeof oldCleanup === 'function') oldCleanup()
      const cleanup = effect.fn()
      if (typeof cleanup === 'function') effectCleanups[index] = cleanup
      effectDeps[index] = effect.deps
    })
  }

  const mutationCallbacks = []
  const resizeCallbacks = []
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; mutationCallbacks.push(callback) }
    observe() {}
    disconnect() {}
  }
  class FakeResizeObserver {
    constructor(callback) { this.callback = callback; resizeCallbacks.push(callback) }
    observe() {}
    disconnect() {}
  }
  const savedDocument = globalThis.document
  const savedMutationObserver = globalThis.MutationObserver
  const savedResizeObserver = globalThis.ResizeObserver
  const savedRaf = globalThis.requestAnimationFrame
  const savedCancelRaf = globalThis.cancelAnimationFrame
  const savedMatchMedia = globalThis.matchMedia
  const dprReads = { count: 0 }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.ResizeObserver = FakeResizeObserver
  globalThis.document = {
    createElement: () => ({ style: {} }),
    body: { appendChild: () => {}, removeChild: () => {} },
    documentElement: {},
    defaultView: {
      get devicePixelRatio() { dprReads.count += 1; return 1 },
      getComputedStyle: () => ({ getPropertyValue: () => '#123456' }),
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  const rafCallbacks = new Map()
  const canceledRaf = []
  let nextRafId = 0
  globalThis.requestAnimationFrame = (callback) => {
    nextRafId += 1
    rafCallbacks.set(nextRafId, callback)
    return nextRafId
  }
  globalThis.cancelAnimationFrame = (id) => {
    canceledRaf.push(id)
    rafCallbacks.delete(id)
  }
  const runRaf = (timestamp) => {
    const callbacks = [...rafCallbacks.values()]
    rafCallbacks.clear()
    for (const callback of callbacks) callback(timestamp)
    return callbacks.length
  }
  const restore = () => {
    globalThis.document = savedDocument
    globalThis.MutationObserver = savedMutationObserver
    globalThis.ResizeObserver = savedResizeObserver
    globalThis.requestAnimationFrame = savedRaf
    globalThis.cancelAnimationFrame = savedCancelRaf
    if (savedMatchMedia === undefined) delete globalThis.matchMedia
    else globalThis.matchMedia = savedMatchMedia
  }
  return {
    Modal,
    render,
    runEffects,
    runRaf,
    restore,
    gaugeCalls,
    chartCalls,
    gaugeCanvas,
    gaugeCenter,
    chartCanvas,
    dprReads,
    rafCallbacks,
    canceledRaf,
    resizeCallbacks,
    mutationCallbacks,
  }
}

function findTag(node, tag, found = []) {
  if (!node || typeof node !== 'object') return found
  if (node.tag === tag) found.push(node)
  for (const child of node.children || []) findTag(child, tag, found)
  return found
}

/** One full 7-day window fixture: 2026-12-09 .. 2026-12-15, oldest first. */
const WEEK_DAYS = [
  ['2026-12-09', 0, 0, 0, 0],
  ['2026-12-10', 12000, 2, 2, 0],
  ['2026-12-11', 30000, 4, 3, 1],
  ['2026-12-12', 0, 0, 0, 0],
  ['2026-12-13', 54000, 6, 6, 0],
  ['2026-12-14', 45000, 5, 4, 1],
  ['2026-12-15', 96000, 10, 9, 1],
].map(([date, tokens, calls, success, failure]) => ({ date, tokens, calls, success, failure }))

const WEEK_ZERO_DAYS = WEEK_DAYS.map((day) => ({ ...day, tokens: 0, calls: 0, success: 0, failure: 0 }))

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

test('modal: closed renders nothing; open renders the full dashboard with chart/details view switching', async () => {
  const { createModalComponent } = harness.mods.get('client.modal.js').exports
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 120000000, calls: 40, success: 38, failure: 2, days: WEEK_DAYS },
  })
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
  // effect rides [open, snapshot, expanded] — every snapshot refresh
  // repaints the canvases even when the success rate is unchanged, and
  // hover changes stay on the chart-only animation path (no full redraw)
  const withDeps = harness.effects.filter((entry) => entry.deps !== undefined)
  assert.deepEqual(withDeps.map((entry) => entry.deps.length), [2, 3, 1, 3])
  assert.equal(withDeps[0].deps[0], true) // open
  assert.equal(withDeps[0].deps[1], true) // loaded (the gauge sweep starts once data paints)
  assert.equal(withDeps[1].deps[0], true) // open
  assert.equal(withDeps[1].deps[1], true) // loaded (the chart draw starts once data paints)
  assert.equal(withDeps[1].deps[2], false) // details expanded (returning replays the draw)
  assert.equal(withDeps[2].deps[0], true) // open
  assert.equal(withDeps[3].deps[0], true) // open
  assert.equal(withDeps[3].deps[1], store.getSnapshot()) // the snapshot itself
  assert.equal(withDeps[3].deps[2], false) // details expanded
  const withoutDeps = harness.effects.filter((entry) => entry.deps === undefined)
  assert.equal(withoutDeps.length, 1) // only the drawRef sync effect runs every render

  const dialog = tree.children[0]
  assert.equal(dialog.tag, 'div')
  // the ready branch's overlay must carry the real dialog element too
  assert.match(dialog.props.className, /dtt-dialog/)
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

  // layout: header, today's area (numbers column + gauge), divider, 7-day
  // section (with the views inside it), footer — no separate details
  // section stacked below the week section
  assert.equal(dialog.children.length, 5)
  const today = dialog.children[1]
  assert.equal(today.props.className, 'dtt-today')
  assert.deepEqual(today.children.map((child) => child.props.className), [
    'dtt-today-main',
    'dtt-gauge dtt-rise dtt-d2',
  ])
  // the numbers column stacks the hero (with its own section label) and the
  // three counters; the gauge is NOT inside it
  const todayMain = today.children[0]
  assert.equal(todayMain.children[0].children[0].props.className, 'dtt-section-label')
  assert.equal(todayMain.children[0].children[0].children[0], '消耗 tokens 数')

  const callsSection = todayMain.children[1]
  assert.match(callsSection.props.className, /dtt-calls-section/)
  assert.equal(callsSection.children[0].props.className, 'dtt-section-label')
  assert.equal(callsSection.children[0].children[0], '调用次数')
  const metricsRow = callsSection.children[1]
  assert.match(metricsRow.props.className, /dtt-metrics/)
  assert.equal(today.children.includes(metricsRow), false)
  assert.equal(metricsRow.children.length, 3) // total / success / failure
  assert.equal(dialog.children[2].tag, 'hr')
  assert.equal(dialog.children[2].props.className, 'dtt-divider')

  // the near-7-days section: title + total row + details button + legend
  const week = dialog.children[3]
  assert.equal(week.tag, 'section')
  assert.match(week.props.className, /dtt-week/)
  const weekHead = week.children[0]
  assert.match(weekHead.props.className, /dtt-week-head/)
  const weekHeading = weekHead.children[0]
  assert.equal(weekHeading.children[0].children[0], '近 7 日')
  const weekTotal = weekHeading.children[1]
  assert.match(weekTotal.props.className, /dtt-week-total/)
  assert.equal(weekTotal.children[0], '合计 237k tokens · 27 次请求')
  assert.equal(weekTotal.props.title, '近 7 日合计 237,000 tokens · 27 次请求')
  assert.equal(weekTotal.props['aria-label'], '近 7 日合计 237,000 tokens · 27 次请求')
  const detailsBtn = weekHead.children[1]
  assert.equal(detailsBtn.tag, 'button')
  assert.equal(detailsBtn.props['aria-expanded'], false)
  assert.equal(detailsBtn.props['aria-controls'], 'dtt-week-body')
  assert.equal(detailsBtn.children[0].children[0], '查看明细')
  const assertSwitchIcon = (button, iconName) => {
    assert.equal(button.children.length, 2)
    const icon = button.children[1]
    assert.equal(icon.tag, 'svg')
    assert.equal(icon.props.className, 'dtt-details-icon')
    assert.equal(icon.props['data-dtt-icon'], iconName)
    assert.equal(icon.props.viewBox, '0 0 12 12')
    assert.equal(icon.props.width, 12)
    assert.equal(icon.props.height, 12)
    assert.equal(icon.props.fill, 'none')
    assert.equal(icon.props.stroke, 'currentColor')
    assert.ok(icon.props.strokeWidth >= 1.3 && icon.props.strokeWidth <= 1.5)
    assert.equal(icon.props.strokeLinecap, 'round')
    assert.equal(icon.props.strokeLinejoin, 'round')
    assert.equal(icon.props['aria-hidden'], 'true')
    assert.equal(icon.props.focusable, 'false')
    assert.ok(icon.children.length >= 1, 'the icon carries real geometry')
    assert.equal(JSON.stringify(button).includes('dtt-chevron'), false)
  }
  // chart view: 「查看明细」on the left, a table icon on the right
  assertSwitchIcon(detailsBtn, 'table')

  const weekBody = week.children[1]
  assert.equal(weekBody.props.id, 'dtt-week-body')
  assert.match(weekBody.props.className, /dtt-week-body/)
  assert.equal(weekBody.children.length, 1) // chart view only; no table
  const weekChart = weekBody.children[0]
  assert.match(weekChart.props.className, /dtt-week-chart/)
  assert.equal(weekChart.props.hidden, false)

  // legend: swatch = Tokens (bars), line = requests (line)
  const legend = weekChart.children[0]
  assert.match(legend.props.className, /dtt-legend/)
  assert.equal(legend.children.length, 2)
  assert.match(legend.children[0].props.className, /dtt-legend-item/)
  assert.equal(legend.children[0].children[0].props.className, 'dtt-legend-swatch')
  assert.equal(legend.children[0].children[1], 'Tokens（柱）')
  assert.equal(legend.children[1].children[0].props.className, 'dtt-legend-line')
  assert.equal(legend.children[1].children[1], '请求数（线）')

  // the chart container rides a canvas and the always-mounted tooltip:
  // hidden (no visible class) while nothing hovers, so the first hover
  // can fade the card in through the CSS transition
  const chartBlock = weekChart.children[1]
  assert.match(chartBlock.props.className, /dtt-chart/)
  assert.equal(typeof chartBlock.props.onPointerMove, 'function')
  assert.equal(typeof chartBlock.props.onPointerDown, 'function')
  assert.equal(typeof chartBlock.props.onPointerLeave, 'function')
  assert.equal(findTag(chartBlock, 'canvas').length, 1)
  assert.equal(findTag(chartBlock, 'canvas')[0].props.className, 'dtt-chart-canvas')
  assert.equal(findTag(chartBlock, 'canvas')[0].props['aria-hidden'], 'true')
  assert.equal(chartBlock.children.length, 2) // canvas + hidden tooltip
  const hiddenTooltip = findTag(chartBlock, 'div').find((node) => node.props.className === 'dtt-tooltip')
  assert.ok(hiddenTooltip, 'the tooltip stays mounted for the fade transition')
  assert.equal(hiddenTooltip.props.className, 'dtt-tooltip')

  // chart view by default: no details table anywhere in the dialog
  assert.equal(findTag(dialog, 'table').length, 0)

  // switching to details hides the chart view (legend + chart stay mounted
  // for the canvas lifecycle) and renders the card-wrapped table: 7 rows,
  // newest (today) first, exact values, date text and today chip as
  // separate nodes
  detailsBtn.props.onClick()
  const expandedTree = Modal()
  const expandedDialog = expandedTree.children[0]
  assert.equal(expandedDialog.children.length, 5) // still no sibling details section
  const expandedWeek = expandedDialog.children[3]
  const expandedWeekBody = expandedWeek.children[1]
  assert.equal(expandedWeekBody.props.id, 'dtt-week-body')
  const expandedChartView = expandedWeekBody.children[0]
  assert.equal(expandedChartView.props.hidden, true)
  assert.match(expandedChartView.props.className, /dtt-week-chart/)
  assert.ok(findTag(expandedChartView, 'div').find((node) => node.props.className === 'dtt-legend'))
  assert.equal(findTag(expandedChartView, 'canvas').length, 1)
  const detailsCard = expandedWeekBody.children[1]
  assert.equal(detailsCard.props.className, 'dtt-details-card')
  const detailsScroll = detailsCard.children[0]
  assert.equal(detailsScroll.props.className, 'dtt-details-scroll')
  const table = detailsScroll.children[0]
  assert.equal(table.props.className, 'dtt-table')
  const bodyRows = findTag(table, 'tbody')[0].children
  assert.equal(bodyRows.length, 7)
  assert.deepEqual(bodyRows.map((row) => row.props.key), WEEK_DAYS.map((day) => day.date).reverse())
  for (const row of bodyRows) {
    assert.equal(row.tag, 'tr')
    assert.equal(row.props.onPointerEnter, undefined)
    assert.equal(row.props.onPointerLeave, undefined)
    assert.equal(row.props.role, undefined)
    assert.equal(row.props.onClick, undefined)
  }
  assert.match(bodyRows[0].props.className, /dtt-tr-today/)
  assert.equal(bodyRows[6].props.className, undefined)
  assert.equal(bodyRows[0].children[0].props.className, 'dtt-td-date')
  assert.deepEqual(bodyRows[0].children[0].children.map((node) => node.props.className), ['dtt-td-date-text', 'dtt-today-chip'])
  assert.equal(bodyRows[0].children[0].children[0].children[0], '12-15')
  assert.equal(bodyRows[0].children[0].children[1].children[0], '今天')
  assert.equal(bodyRows[0].children[1].props.className, 'dtt-td-num dtt-td-tokens')
  assert.deepEqual(bodyRows[0].children.slice(1).map((cell) => cell.children[0]), ['96,000', '10', '9', '1'])
  assert.match(bodyRows[0].children[4].props.className, /dtt-td-failure/)
  assert.doesNotMatch(bodyRows[0].children[4].props.className, /dtt-td-zero/)
  assert.equal(bodyRows[6].children[0].children.length, 1)
  assert.equal(bodyRows[6].children[0].children[0].props.className, 'dtt-td-date-text')
  assert.equal(bodyRows[6].children[0].children[0].children[0], '12-09')
  assert.deepEqual(bodyRows[6].children.slice(1).map((cell) => cell.children[0]), ['0', '0', '0', '0'])
  assert.match(bodyRows[6].children[4].props.className, /dtt-td-zero/)
  assert.doesNotMatch(bodyRows[6].children[4].props.className, /dtt-td-failure/)
  // the view switch button flips its label and state
  const expandedBtn = expandedWeek.children[0].children[1]
  assert.equal(expandedBtn.props['aria-expanded'], true)
  assert.equal(expandedBtn.props['aria-controls'], 'dtt-week-body')
  assert.equal(expandedBtn.children[0].children[0], '返回图表')
  // details view: 「返回图表」on the left, a chart icon on the right
  assertSwitchIcon(expandedBtn, 'chart')
  // switching back shows the chart view again and removes the table
  expandedBtn.props.onClick()
  const backTree = Modal()
  const backWeekBody = backTree.children[0].children[3].children[1]
  assert.equal(backWeekBody.children[0].props.hidden, false)
  assert.equal(backWeekBody.children[0].children[0].props.className, 'dtt-legend')
  assert.equal(findTag(backTree, 'table').length, 0)
  const backBtn = backTree.children[0].children[3].children[0].children[1]
  assert.equal(backBtn.props['aria-expanded'], false)
  assert.equal(backBtn.children[0].children[0], '查看明细')
  assertSwitchIcon(backBtn, 'table')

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
  assert.match(joined, /1\.2亿/) // compact hero number (strictly above 100M)
  assert.match(joined, /120,000,000 tokens/) // exact value below
  assert.match(joined, /40/) // total calls metric
  assert.match(joined, /38/) // success metric
  assert.match(joined, /×\s*2|×2|2/) // failure metric with the × marker
  assert.match(joined, /成功率/)
  assert.match(joined, /95%|95.0%|95/) // success rate text
  assert.match(joined, /标题生成计为 1 次成功请求，但不计 tokens、无失败记录/)
  assert.match(joined, /更新于 \d{2}:\d{2}:\d{2}/)

  const canvases = findTag(tree, 'canvas')
  assert.equal(canvases.length, 2) // gauge + chart
  assert.equal(canvases.every((node) => node.props['aria-hidden'] === 'true'), true)
  assert.deepEqual(canvases.map((node) => node.props.className), ['dtt-gauge-canvas', 'dtt-chart-canvas'])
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

test('modal: loading shows only the header plus the spinner placeholder with the exact text', async () => {
  const { createModalComponent } = harness.mods.get('client.modal.js').exports
  const store = createTodayTokensStoreFresh() // never refreshed: still loading
  const openStore = makeOpenStore()
  const Modal = createModalComponent(modalDeps(store, openStore))
  openStore.toggle()
  const tree = Modal()
  // the loading branch's overlay must carry the real dialog element
  const dialog = tree.children[0]
  assert.match(dialog.props.className, /dtt-dialog/)
  assert.equal(dialog.props.role, 'dialog')

  const loading = dialog.children[1]
  assert.match(loading.props.className, /dtt-loading/)
  assert.equal(loading.props.role, 'status')
  assert.equal(loading.props['aria-live'], 'polite')
  // the exact required copy, three ASCII full stops
  assert.equal(loading.children[1].children[0], '正在玩命计算中...')
  assert.match(loading.children[0].props.className, /dtt-spinner/)

  // nothing else renders while loading: no today numbers, no 7-day block,
  // no canvas, no details, no footer
  assert.equal(dialog.children.length, 2)
  assert.equal(findTag(tree, 'canvas').length, 0)
  const text = []
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (typeof node.children[0] === 'string' && typeof node.tag === 'string') text.push(node.children.join(''))
    for (const child of node.children || []) walk(child)
  }
  walk(tree)
  const joined = text.join('|')
  assert.equal(joined.includes('近 7 日'), false)
  assert.equal(joined.includes('查看明细'), false)
  assert.equal(joined.includes('成功率'), false)
  assert.equal(joined.includes('1.2亿'), false)

  // old host compatibility: the route answered today's numbers but without
  // the `days` array — that snapshot is NOT loaded; the loading placeholder
  // stands instead of branding the whole window as zero
  const noDaysStore = readyStore({ body: { ok: true, date: '2026-12-15', tokens: 120000000, calls: 40, success: 38, failure: 2 } })
  await noDaysStore.refresh()
  assert.equal(noDaysStore.getSnapshot().status, 'ready')
  assert.equal(noDaysStore.getSnapshot().days, null)
  const noDaysModal = createModalComponent(modalDeps(noDaysStore, openStore))
  const noDaysTree = noDaysModal()
  const noDaysDialog = noDaysTree.children[0]
  assert.match(noDaysDialog.props.className, /dtt-dialog/)
  assert.match(noDaysDialog.children[1].props.className, /dtt-loading/)
  assert.equal(noDaysDialog.children[1].props.role, 'status')
  assert.equal(noDaysDialog.children[1].children[1].children[0], '正在玩命计算中...')
  assert.equal(noDaysDialog.children.length, 2) // header + loading body only
  assert.equal(findTag(noDaysTree, 'canvas').length, 0)
  const noDaysText = []
  const walkNoDays = (node) => {
    if (!node || typeof node !== 'object') return
    if (typeof node.children[0] === 'string' && typeof node.tag === 'string') noDaysText.push(node.children.join(''))
    for (const child of node.children || []) walkNoDays(child)
  }
  walkNoDays(noDaysTree)
  const noDaysJoined = noDaysText.join('|')
  assert.equal(noDaysJoined.includes('近 7 日'), false)
  assert.equal(noDaysJoined.includes('合计 0'), false)
  assert.equal(noDaysJoined.includes('成功率'), false)
})

test('modal: a zero week shows the empty state and keeps the totals and details button', async () => {
  const { createModalComponent } = harness.mods.get('client.modal.js').exports
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 0, calls: 0, success: 0, failure: 0, days: WEEK_ZERO_DAYS },
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const Modal = createModalComponent(modalDeps(store, openStore))
  openStore.toggle()
  const tree = Modal()
  const week = tree.children[0].children[3]
  const weekChart = week.children[1].children[0]
  assert.equal(weekChart.props.hidden, false)
  const empty = weekChart.children[1]
  assert.match(empty.props.className, /dtt-empty-week/)
  assert.equal(empty.children[0], '近 7 日暂无数据')
  assert.equal(findTag(week, 'canvas').length, 0)
  const weekTotal = week.children[0].children[0].children[1]
  assert.equal(weekTotal.children[0], '合计 0 tokens · 0 次请求')
  const zeroDetailsBtn = week.children[0].children[1]
  assert.equal(zeroDetailsBtn.tag, 'button') // details button stays
  assert.equal(zeroDetailsBtn.children[1].props['data-dtt-icon'], 'table')

  // details view still works on a zero week: the empty state is hidden with
  // the chart view and only the 7 zero rows show
  week.children[0].children[1].props.onClick()
  const detailsTree = Modal()
  const detailsWeek = detailsTree.children[0].children[3]
  const detailsWeekBody = detailsWeek.children[1]
  assert.equal(detailsWeekBody.children[0].props.hidden, true)
  assert.ok(findTag(detailsWeekBody.children[0], 'div').find((node) => node.props.className === 'dtt-empty-week'))
  assert.equal(detailsWeek.children[0].children[1].children[1].props['data-dtt-icon'], 'chart')
  assert.equal(findTag(detailsWeekBody, 'table').length, 1)
  assert.equal(findTag(detailsWeekBody, 'tbody')[0].children.length, 7)
})

test('modal: hovering the chart shows the tooltip, leaving hides it, hover maps to the nearest day', async () => {
  const { createModalComponent } = harness.mods.get('client.modal.js').exports
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 120000000, calls: 40, success: 38, failure: 2, days: WEEK_DAYS },
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const Modal = createModalComponent(modalDeps(store, openStore))
  openStore.toggle()
  const tree = Modal()
  const chartBlock = findTag(tree, 'div').find((node) => node.props.className === 'dtt-chart')
  // 320px wide: 7 slots over a 216px plot → a day is 30.857px wide
  const target = { clientWidth: 320, clientHeight: 180 }
  const slotCenterOf = (index) => 52 + ((320 - 52 - 52) / 7) * (index + 0.5)

  // hover the last day (today): tooltip with exact values + the 今天 marker
  chartBlock.props.onPointerMove({ offsetX: slotCenterOf(6), currentTarget: target })
  const hovered = Modal()
  const tooltip = findTag(hovered, 'div').find((node) => String(node.props.className).includes('dtt-tooltip'))
  assert.ok(tooltip, 'tooltip renders while hovering')
  assert.match(tooltip.props.className, /dtt-tooltip-visible/)
  // the card follows the pointer. The tooltip is not mounted yet (fake
  // React), so the conservative fallback size (150×110) drives the
  // placement: 252.57 + 12 + 150 overflows the 320px container → the
  // card flips to the pointer's left; this event has no pointer y, so
  // the card rides vertically centered
  assert.deepEqual(tooltip.props.style, { left: '91px', top: '35px' })
  const tooltipText = []
  const walkTooltip = (node) => {
    if (!node || typeof node !== 'object') return
    if (typeof node.children[0] === 'string' && typeof node.tag === 'string') tooltipText.push(node.children.join(''))
    for (const child of node.children || []) walkTooltip(child)
  }
  walkTooltip(tooltip)
  const joined = tooltipText.join('|')
  assert.match(joined, /今天 12-15/)
  assert.match(joined, /96,000/) // exact tokens
  assert.match(joined, /10/) // requests
  assert.match(joined, /9/) // success
  assert.match(joined, /1/) // failure

  // pointer down maps too, and hovering an earlier day swaps the content
  chartBlock.props.onPointerDown({ offsetX: slotCenterOf(1), currentTarget: target })
  const day1 = Modal()
  const tooltip1 = findTag(day1, 'div').find((node) => String(node.props.className).includes('dtt-tooltip'))
  // 98.29 + 12 + 150 fits inside 320px: the card stays on the right
  assert.deepEqual(tooltip1.props.style, { left: '110px', top: '35px' })
  const text1 = []
  walkTooltipNode(tooltip1)
  function walkTooltipNode(node) {
    if (!node || typeof node !== 'object') return
    if (typeof node.children[0] === 'string' && typeof node.tag === 'string') text1.push(node.children.join(''))
    for (const child of node.children || []) walkTooltipNode(child)
  }
  assert.match(text1.join('|'), /12-10/)
  assert.doesNotMatch(text1.join('|'), /今天/)

  // moving inside the same date slot keeps following the pointer — the
  // position updates even though the hovered day (and content) does not
  const tooltipTextOf = (tree) => {
    const node = findTag(tree, 'div').find((item) => String(item.props.className).includes('dtt-tooltip'))
    const text = []
    const walk = (item) => {
      if (!item || typeof item !== 'object') return
      if (typeof item.children[0] === 'string' && typeof item.tag === 'string') text.push(item.children.join(''))
      for (const child of item.children || []) walk(child)
    }
    walk(node)
    return { node, text: text.join('|') }
  }
  // x=150 and x=155 both hit day 3 (12-12): the card rides the pointer
  chartBlock.props.onPointerMove({ offsetX: 150, currentTarget: target })
  const same1 = tooltipTextOf(Modal())
  assert.match(same1.text, /12-12/)
  assert.deepEqual(same1.node.props.style, { left: '162px', top: '35px' })
  chartBlock.props.onPointerMove({ offsetX: 155, offsetY: 120, currentTarget: target })
  const same2 = tooltipTextOf(Modal())
  assert.equal(same2.text, same1.text) // content untouched within the slot
  // y=120 is too high in the container: 120 - 110 - 12 < 0 → pinned to 0
  assert.deepEqual(same2.node.props.style, { left: '167px', top: '0px' })
  // the pointer y drives the top edge: the card's bottom edge rides
  // exactly gap px above the pointer (175 - 110 - 12 = 53)
  chartBlock.props.onPointerMove({ offsetX: 150, offsetY: 175, currentTarget: target })
  const above = tooltipTextOf(Modal())
  assert.equal(above.text, same1.text)
  assert.deepEqual(above.node.props.style, { left: '162px', top: '53px' })

  // leaving the chart starts the fade-out: the tooltip stays mounted at
  // the last position with the last hovered day's content, only the
  // visible class drops (opacity fades after the 100ms hideDelay,
  // visibility clears once the fade finished)
  chartBlock.props.onPointerLeave()
  const left = Modal()
  const fading = tooltipTextOf(left)
  assert.ok(fading.node, 'the tooltip stays mounted while fading out')
  assert.equal(fading.node.props.className, 'dtt-tooltip')
  assert.match(fading.text, /12-12/) // the last hovered day's content lingers
  assert.deepEqual(fading.node.props.style, { left: '162px', top: '53px' }) // position kept
})

test('modal: chart and details are mutually exclusive views; rows no longer drive chart emphasis', async () => {
  const { createModalComponent } = harness.mods.get('client.modal.js').exports
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 120000000, calls: 40, success: 38, failure: 2, days: WEEK_DAYS },
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const deps = modalDeps(store, openStore)
  const highlightTargets = []
  const chartSpy = {
    ...deps.chart,
    hoverWeightTargets(count, index) {
      highlightTargets.push([count, index])
      return deps.chart.hoverWeightTargets(count, index)
    },
  }
  const Modal = createModalComponent({ ...deps, chart: chartSpy })
  openStore.toggle()
  const tree = Modal()
  const detailsBtn = findTag(tree, 'button').find((node) => node.props['aria-controls'] === 'dtt-week-body')
  assert.ok(detailsBtn, 'the view switch controls the week body')
  const tooltipOf = (current) => findTag(current, 'div').find((node) => String(node.props.className).includes('dtt-tooltip'))
  const target = { clientWidth: 320, clientHeight: 180 }
  const slotCenterOf = (index) => 52 + ((320 - 52 - 52) / 7) * (index + 0.5)

  // chart view first: hovering the chart still drives its own emphasis
  const chartBlock = findTag(tree, 'div').find((node) => node.props.className === 'dtt-chart')
  chartBlock.props.onPointerMove({ offsetX: slotCenterOf(2), currentTarget: target })
  assert.deepEqual(highlightTargets.at(-1), [7, 2])
  const hoveredChart = Modal()
  assert.match(tooltipOf(hoveredChart).props.className, /dtt-tooltip-visible/)

  // switching to details hides the chart view (legend + chart + tooltip)
  // and drops the chart hover/tooltip state
  detailsBtn.props.onClick()
  const detailsTree = Modal()
  const weekBody = findTag(detailsTree, 'div').find((node) => node.props.id === 'dtt-week-body')
  const chartView = weekBody.children[0]
  assert.equal(chartView.props.hidden, true)
  assert.ok(findTag(chartView, 'div').find((node) => node.props.className === 'dtt-legend'))
  assert.equal(findTag(chartView, 'canvas').length, 1)
  const detailsCard = weekBody.children[1]
  assert.equal(detailsCard.props.className, 'dtt-details-card')
  const clearTip = tooltipOf(detailsTree)
  assert.equal(clearTip.props.className, 'dtt-tooltip')
  assert.deepEqual(clearTip.children, [])

  // rows are read-only cells with no pointer handlers driving the chart
  const rows = findTag(detailsTree, 'tbody')[0].children
  assert.equal(rows.length, 7)
  for (const row of rows) {
    assert.equal(row.props.onPointerEnter, undefined)
    assert.equal(row.props.onPointerLeave, undefined)
    assert.equal(row.props.onClick, undefined)
    assert.equal(row.props.role, undefined)
  }
  const targetCallsAfterSwitch = highlightTargets.length
  assert.equal(highlightTargets.at(-1).length, 2)

  // switching back shows the chart again; table disappears and chart hover
  // works normally with no row-based fallback
  const backBtn = findTag(detailsTree, 'button').find((node) => node.props['aria-controls'] === 'dtt-week-body')
  assert.equal(backBtn.children[0].children[0], '返回图表')
  backBtn.props.onClick()
  const backTree = Modal()
  const backBody = findTag(backTree, 'div').find((node) => node.props.id === 'dtt-week-body')
  assert.equal(backBody.children[0].props.hidden, false)
  assert.equal(findTag(backTree, 'table').length, 0)
  assert.equal(findTag(backTree, 'button').find((node) => node.props['aria-controls'] === 'dtt-week-body').children[0].children[0], '查看明细')
  const backChart = findTag(backTree, 'div').find((node) => node.props.className === 'dtt-chart')
  backChart.props.onPointerMove({ offsetX: slotCenterOf(4), currentTarget: target })
  assert.deepEqual(highlightTargets.at(-1), [7, 4])
  assert.ok(highlightTargets.length > targetCallsAfterSwitch)
  assert.match(tooltipOf(Modal()).props.className, /dtt-tooltip-visible/)
})

test('modal: hover animation frames reuse cached colors and repaint only the chart canvas', async () => {
  const { createModalComponent } = harness.mods.get('client.modal.js').exports
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 120000000, calls: 40, success: 38, failure: 2, days: WEEK_DAYS },
  })
  await store.refresh()
  const openStore = makeOpenStore()

  // A tiny stateful React stand-in: stable refs across renders and effects
  // that the test runs explicitly once the tree's refs are bound.
  let hookCursor = 0
  const refSlots = []
  const pendingEffects = []
  const statefulReact = {
    createElement: harness.react.createElement,
    useSyncExternalStore: harness.react.useSyncExternalStore,
    useRef(value) {
      const slot = hookCursor
      hookCursor += 1
      if (!refSlots[slot]) refSlots[slot] = { current: value }
      return refSlots[slot]
    },
    useEffect(fn, deps) { pendingEffects.push({ fn, deps }) },
  }
  const deps = modalDeps(store, openStore)
  const drawOptions = []
  const drawGeometries = []
  const chartSpy = {
    ...deps.chart,
    drawChart(ctx, geometry, days, options) {
      drawOptions.push(options)
      drawGeometries.push(geometry)
      return deps.chart.drawChart(ctx, geometry, days, options)
    },
  }
  const Modal = createModalComponent({ ...deps, React: statefulReact, chart: chartSpy })
  openStore.toggle()

  const makeContext = (state) => ({
    clearRect() { state.clearRects += 1 },
    fillRect() {},
    fillText() {},
    arc() {},
    fill() {},
    stroke() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    setTransform() {},
    set globalAlpha(value) { this._globalAlpha = value },
    get globalAlpha() { return this._globalAlpha },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: '',
    font: '',
    textAlign: '',
  })
  function fakeCanvas(clientWidth, clientHeight) {
    const state = { clientWidth, clientHeight, widthSets: 0, heightSets: 0, clearRects: 0 }
    const ctx = makeContext(state)
    let width = 0
    let height = 0
    const canvas = {
      get clientWidth() { return state.clientWidth },
      get clientHeight() { return state.clientHeight },
      state,
      getContext: () => ctx,
      addEventListener: () => {},
    }
    Object.defineProperty(canvas, 'width', {
      get: () => width,
      set: (value) => { width = value; state.widthSets += 1 },
    })
    Object.defineProperty(canvas, 'height', {
      get: () => height,
      set: (value) => { height = value; state.heightSets += 1 },
    })
    return canvas
  }
  const gaugeCanvas = fakeCanvas(120, 120)
  const chartCanvas = fakeCanvas(560, 180)
  let tooltipSizeReads = 0
  const tooltip = { style: {} }
  Object.defineProperty(tooltip, 'offsetWidth', {
    get: () => { tooltipSizeReads += 1; return 150 },
  })
  Object.defineProperty(tooltip, 'offsetHeight', {
    get: () => { tooltipSizeReads += 1; return 110 },
  })
  const layoutReads = { chartRect: 0, dialogRect: 0 }
  const chartBlock = {
    clientWidth: 560,
    clientHeight: 180,
    getBoundingClientRect: () => { layoutReads.chartRect += 1; return { top: 200 } },
  }
  const dialog = {
    clientTop: 0,
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => true,
    focus: () => {},
    getBoundingClientRect: () => { layoutReads.dialogRect += 1; return { top: 50 } },
  }

  function bindRefs(node) {
    if (!node || typeof node !== 'object') return
    const ref = node.props && node.props.ref
    const className = node.props && typeof node.props.className === 'string' ? node.props.className : ''
    if (ref) {
      if (node.tag === 'canvas' && className.includes('dtt-gauge-canvas')) ref.current = gaugeCanvas
      else if (node.tag === 'canvas' && className.includes('dtt-chart-canvas')) ref.current = chartCanvas
      else if (className.includes('dtt-tooltip')) ref.current = tooltip
      else if (className === 'dtt-chart') ref.current = chartBlock
      else if (className.includes('dtt-dialog')) ref.current = dialog
    }
    for (const child of node.children || []) bindRefs(child)
  }
  const render = () => {
    hookCursor = 0
    pendingEffects.length = 0
    const tree = Modal()
    bindRefs(tree)
    return { tree, effects: pendingEffects.splice(0) }
  }

  const counts = { getComputedStyle: 0 }
  const mutationCallbacks = []
  const resizeCallbacks = []
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; mutationCallbacks.push(callback) }
    observe() {}
    disconnect() {}
  }
  class FakeResizeObserver {
    constructor(callback) { this.callback = callback; resizeCallbacks.push(callback) }
    observe() {}
    disconnect() {}
  }
  const savedDocument = globalThis.document
  const savedMutationObserver = globalThis.MutationObserver
  const savedResizeObserver = globalThis.ResizeObserver
  const savedRaf = globalThis.requestAnimationFrame
  const savedCancelRaf = globalThis.cancelAnimationFrame
  const savedMatchMedia = globalThis.matchMedia
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.ResizeObserver = FakeResizeObserver
  globalThis.document = {
    createElement: () => ({ style: {} }),
    body: { appendChild: () => {}, removeChild: () => {} },
    documentElement: {},
    defaultView: {
      devicePixelRatio: 1,
      getComputedStyle: () => {
        counts.getComputedStyle += 1
        return { getPropertyValue: () => '#123456' }
      },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  const rafCallbacks = new Map()
  let nextRafId = 0
  globalThis.requestAnimationFrame = (callback) => {
    nextRafId += 1
    rafCallbacks.set(nextRafId, callback)
    return nextRafId
  }
  globalThis.cancelAnimationFrame = (id) => { rafCallbacks.delete(id) }
  try {
    const effectDeps = []
    const effectCleanups = []
    const runRenderEffects = (rendered, first = false) => {
      rendered.effects.forEach((effect, index) => {
        if (effect.deps === undefined) {
          effect.fn()
          return
        }
        const previous = effectDeps[index]
        const changed = first || !previous || effect.deps.length !== previous.length
          || effect.deps.some((value, slot) => !Object.is(value, previous[slot]))
        if (!changed) return
        const oldCleanup = effectCleanups[index]
        effectCleanups[index] = undefined
        if (typeof oldCleanup === 'function') oldCleanup()
        const cleanup = effect.fn()
        if (typeof cleanup === 'function') effectCleanups[index] = cleanup
        effectDeps[index] = effect.deps
      })
    }
    const initial = render()
    runRenderEffects(initial, true)
    // Let the gauge's open sweep finish before measuring the chart-only
    // hover loop: the two animations own separate rAF handles.
    assert.equal(rafCallbacks.size, 2, 'opening schedules the gauge sweep and the chart draw')
    const openFrames = [...rafCallbacks.values()]
    rafCallbacks.clear()
    for (const frame of openFrames) frame(performance.now() + 2000)
    assert.equal(rafCallbacks.size, 0, 'both open animations complete with no further frames')
    assert.equal(resizeCallbacks.length, 1, 'one resize observer watches the mounted canvases')
    const chartBlockNode = findTag(initial.tree, 'div').find((node) => node.props.className === 'dtt-chart')
    assert.ok(chartBlockNode, 'the chart pointer surface exists')

    // Reset the counters after the initial open paint; the next paints are
    // the hover animation frames under test.
    counts.getComputedStyle = 0
    gaugeCanvas.state.clearRects = 0
    chartCanvas.state.clearRects = 0
    chartCanvas.state.widthSets = 0
    chartCanvas.state.heightSets = 0

    const slotCenterOf = (index, width = 560) => 52 + ((width - 52 - 52) / 7) * (index + 0.5)
    chartBlockNode.props.onPointerMove({
      offsetX: slotCenterOf(2),
      offsetY: 120,
      currentTarget: { clientWidth: 560, clientHeight: 180 },
    })
    assert.ok(rafCallbacks.size >= 1, 'the hover animation scheduled a frame')
    let frames = 0
    for (let index = 0; index < 5; index += 1) {
      const callbacks = [...rafCallbacks.values()]
      rafCallbacks.clear()
      for (const callback of callbacks) {
        callback(performance.now())
        frames += 1
      }
    }
    assert.equal(frames, 5)
    assert.equal(counts.getComputedStyle, 0, 'hover frames must reuse cached theme colors')
    assert.equal(gaugeCanvas.state.clearRects, 0, 'hover frames must not repaint the gauge')
    assert.equal(chartCanvas.state.clearRects, 5, 'the chart still repaints each animation frame')
    assert.equal(chartCanvas.state.widthSets, 0, 'an unchanged canvas must keep its backing store')
    assert.equal(chartCanvas.state.heightSets, 0, 'an unchanged canvas must keep its backing store')

    // Moving inside one slot follows the pointer using the cached tooltip
    // box and floor: no offsetWidth or getBoundingClientRect reads per event,
    // and no extra full redraw.
    tooltipSizeReads = 0
    layoutReads.chartRect = 0
    layoutReads.dialogRect = 0
    const chartPaintsBeforeMove = chartCanvas.state.clearRects
    for (let index = 0; index < 10; index += 1) {
      chartBlockNode.props.onPointerMove({
        offsetX: slotCenterOf(2) + index * 0.5,
        offsetY: 120,
        currentTarget: { clientWidth: 560, clientHeight: 180 },
      })
    }
    assert.equal(tooltipSizeReads, 0, 'same-slot moves must reuse the cached tooltip size')
    assert.equal(layoutReads.chartRect, 0, 'same-slot moves must not re-read the chart rect')
    assert.equal(layoutReads.dialogRect, 0, 'same-slot moves must not re-read the dialog rect')
    assert.equal(chartCanvas.state.clearRects, chartPaintsBeforeMove, 'same-slot moves must not repaint')

    // Entering the details view while a hover animation is in flight clears
    // the hover/tooltip state, stops the animation and leaves the mounted
    // canvas alone while it is hidden (display:none → client size 0).
    const detailsBtn = findTag(initial.tree, 'button').find((node) => node.props['aria-controls'] === 'dtt-week-body')
    assert.ok(detailsBtn, 'the view switch controls the week body')
    assert.ok(rafCallbacks.size >= 1, 'the hover animation is still scheduled before switching')
    const chartPaintsBeforeDetails = chartCanvas.state.clearRects
    const drawCountBeforeDetails = drawOptions.length
    const widthSetsBeforeDetails = chartCanvas.state.widthSets
    detailsBtn.props.onClick()
    assert.equal(rafCallbacks.size, 0, 'entering details stops any in-flight hover animation')
    chartCanvas.state.clientWidth = 0
    chartCanvas.state.clientHeight = 0
    const expanded = render()
    runRenderEffects(expanded)
    assert.equal(chartCanvas.state.clearRects, chartPaintsBeforeDetails, 'hidden details view must not repaint the chart')
    assert.equal(drawOptions.length, drawCountBeforeDetails, 'hidden details view must not draw the chart')
    assert.equal(chartCanvas.state.widthSets, widthSetsBeforeDetails, 'hidden details view must not resize the backing store')
    const detailsWeekBody = findTag(expanded.tree, 'div').find((node) => node.props.id === 'dtt-week-body')
    const detailsChartView = detailsWeekBody.children[0]
    assert.equal(detailsChartView.props.hidden, true)
    assert.ok(findTag(detailsChartView, 'div').find((node) => node.props.className === 'dtt-legend'))
    const rows = findTag(expanded.tree, 'tbody')[0].children
    assert.equal(rows.length, 7)
    for (const row of rows) {
      assert.equal(row.props.onPointerEnter, undefined)
      assert.equal(row.props.onPointerLeave, undefined)
    }
    const detailsTip = findTag(expanded.tree, 'div').find((node) => String(node.props.className).includes('dtt-tooltip'))
    assert.equal(detailsTip.props.className, 'dtt-tooltip')
    assert.deepEqual(detailsTip.children, [], 'entering details clears the lingering tooltip content')

    // A hidden ResizeObserver tick (size 0) must not poison the cached
    // width/height with the fallback 320px nor draw the hidden chart.
    resizeCallbacks[0]()
    assert.equal(chartCanvas.state.clearRects, chartPaintsBeforeDetails, 'hidden resize must skip the chart')
    assert.equal(drawOptions.length, drawCountBeforeDetails, 'hidden resize must not draw the chart')

    // Returning to the chart re-measures the now-visible canvas instead of
    // reusing a stale/default width, and clears the hover emphasis.
    chartCanvas.state.clientWidth = 600
    chartCanvas.state.clientHeight = 180
    const returnBtn = findTag(expanded.tree, 'button').find((node) => node.props['aria-controls'] === 'dtt-week-body')
    returnBtn.props.onClick()
    const returned = render()
    runRenderEffects(returned)
    assert.equal(drawGeometries.at(-1).width, 600, 'returning to the chart measures its live width')
    assert.equal(drawGeometries.at(-1).height, 180)
    assert.ok(chartCanvas.state.clearRects > chartPaintsBeforeDetails, 'returning repaints the chart')
    assert.equal(drawOptions.at(-1).progress, 0, 'returning restarts the chart draw from zero')
    assert.equal(rafCallbacks.size, 2, 'returning schedules the gauge sweep and the chart draw')
    const returnedFrames = [...rafCallbacks.values()]
    rafCallbacks.clear()
    for (const frame of returnedFrames) frame(performance.now() + 2000)
    assert.equal(rafCallbacks.size, 0, 'both returned animations complete')
    assert.equal(drawOptions.at(-1).progress, 1, 'the returned chart draw ends at full progress')
    assert.equal(chartCanvas.state.widthSets, 1, 'the canvas backing store follows the remeasured width')
    const returnedWeekBody = findTag(returned.tree, 'div').find((node) => node.props.id === 'dtt-week-body')
    assert.equal(returnedWeekBody.children[0].props.hidden, false)
    assert.equal(findTag(returned.tree, 'table').length, 0)
    assert.equal(drawOptions.at(-1).hoverWeights.every((weight) => weight === 0), true, 'returning shows no stale emphasis')
    assert.deepEqual(drawOptions.at(-1).hoverBand, { visible: false, position: 0 })

    // The original ResizeObserver still observes the mounted canvas: later
    // resizes redraw at the new width.
    chartCanvas.state.clientWidth = 520
    const paintsBeforeResize = chartCanvas.state.clearRects
    resizeCallbacks[0]()
    assert.equal(drawGeometries.at(-1).width, 520, 'the canvas keeps following later resizes')
    assert.equal(chartCanvas.state.clearRects, paintsBeforeResize + 1)

    // Hover works normally again after returning, with reduced motion
    // completing the emphasis synchronously for exact assertions.
    globalThis.matchMedia = () => ({ matches: true })
    const returnedChartNode = findTag(returned.tree, 'div').find((node) => node.props.className === 'dtt-chart')
    returnedChartNode.props.onPointerMove({
      offsetX: slotCenterOf(4, 520),
      offsetY: 120,
      currentTarget: { clientWidth: 520, clientHeight: 180 },
    })
    assert.deepEqual(drawOptions.at(-1).hoverWeights, [0, 0, 0, 0, 1, 0, 0])
    assert.deepEqual(drawOptions.at(-1).hoverBand, { visible: true, position: 4 })
    const hoveredBack = render()
    runRenderEffects(hoveredBack)
    const hoveredBackTip = findTag(hoveredBack.tree, 'div').find((node) => String(node.props.className).includes('dtt-tooltip'))
    assert.match(hoveredBackTip.props.className, /dtt-tooltip-visible/)
    if (savedMatchMedia === undefined) delete globalThis.matchMedia
    else globalThis.matchMedia = savedMatchMedia

    // A theme change invalidates the cached colors and repaints both
    // canvases, but a one-off color read must not reallocate them either.
    counts.getComputedStyle = 0
    gaugeCanvas.state.clearRects = 0
    chartCanvas.state.clearRects = 0
    chartCanvas.state.widthSets = 0
    assert.equal(mutationCallbacks.length, 1)
    mutationCallbacks[0]()
    assert.equal(counts.getComputedStyle, 1, 'a theme change reads the tokens once')
    assert.equal(gaugeCanvas.state.clearRects, 1, 'the gauge repaints on a theme change')
    assert.equal(chartCanvas.state.clearRects, 1, 'the chart repaints on a theme change')
    assert.equal(chartCanvas.state.widthSets, 0, 'a repaint without resize keeps the backing store')
  } finally {
    globalThis.document = savedDocument
    globalThis.MutationObserver = savedMutationObserver
    globalThis.ResizeObserver = savedResizeObserver
    globalThis.requestAnimationFrame = savedRaf
    globalThis.cancelAnimationFrame = savedCancelRaf
    if (savedMatchMedia === undefined) delete globalThis.matchMedia
    else globalThis.matchMedia = savedMatchMedia
  }
})

test('modal: stale note rides ready data; Esc closes and cleanup resets transient state', async () => {
  const { createModalComponent } = harness.mods.get('client.modal.js').exports
  const { createTodayTokensStore } = harness.mods.get('client.store.js').exports
  // a ready snapshot whose refresh failed afterwards: stale flag, days kept
  const staleStore = createTodayTokensStore({
    fetchImpl: fakeFetch([
      { body: { ok: true, date: '2026-12-15', tokens: 10, calls: 1, success: 1, failure: 0, days: WEEK_DAYS } },
      new Error('network down'),
    ]),
  })
  await staleStore.refresh()
  await staleStore.refresh() // the second refresh fails: stale flag rides the ready data
  const openStore = makeOpenStore()
  const Modal = createModalComponent(modalDeps(staleStore, openStore))
  openStore.toggle()
  const tree = Modal()
  const text = []
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (typeof node.children[0] === 'string' && typeof node.tag === 'string') text.push(node.children.join(''))
    for (const child of node.children || []) walk(child)
  }
  walk(tree)
  assert.match(text.join('|'), /数据可能不是最新/)
  // ready data still renders in full
  assert.match(text.join('|'), /近 7 日/)
  assert.match(tree.children[0].children[1].props.className, /dtt-today/)
  const staleCalls = tree.children[0].children[1].children[0].children[1]
  assert.match(staleCalls.props.className, /dtt-calls-section/)
  assert.equal(staleCalls.children[0].children[0], '调用次数')

  // Esc handling: a stub document captures the keydown listener
  const listeners = {}
  const savedDocument = globalThis.document
  globalThis.document = {
    addEventListener: (type, fn) => { listeners[type] = fn },
    removeEventListener: (type) => { delete listeners[type] },
    querySelectorAll: () => [],
  }
  try {
    openStore.close()
    // switch to details + hover first: cleanup on close must reset both
    const freshOpenStore = makeOpenStore()
    const freshDeps = modalDeps(await createReadyStoreWithDays(), freshOpenStore)
    const targetCalls = []
    const freshChartSpy = {
      ...freshDeps.chart,
      hoverWeightTargets(count, index) {
        targetCalls.push([count, index])
        return freshDeps.chart.hoverWeightTargets(count, index)
      },
    }
    const freshModal = createModalComponent({ ...freshDeps, chart: freshChartSpy })
    freshOpenStore.toggle()
    const freshTree = freshModal()
    const chartBlock = findTag(freshTree, 'div').find((node) => node.props.className === 'dtt-chart')
    chartBlock.props.onPointerMove({ offsetX: 200, currentTarget: { clientWidth: 320, clientHeight: 180 } })
    assert.match(findTag(freshModal(), 'div').find((node) => String(node.props.className).includes('dtt-tooltip')).props.className, /dtt-tooltip-visible/)
    const detailsBtn = freshTree.children[0].children[3].children[0].children[1]
    detailsBtn.props.onClick()
    const expandedFresh = freshModal()
    const expandedDialog = expandedFresh.children[0]
    assert.equal(expandedDialog.children.length, 5)
    const expandedWeekBody = expandedDialog.children[3].children[1]
    assert.equal(expandedWeekBody.props.id, 'dtt-week-body')
    assert.equal(expandedWeekBody.children[0].props.hidden, true)
    assert.equal(findTag(expandedWeekBody, 'table').length, 1)
    // entering details cleared the chart hover before cleanup
    const expandedTip = findTag(expandedFresh, 'div').find((node) => node.props.className === 'dtt-tooltip')
    assert.equal(expandedTip.props.className, 'dtt-tooltip')
    assert.deepEqual(expandedTip.children, [])
    // run the lifecycle effect and its cleanup: details + hover reset for the next open
    harness.effects.length = 0
    freshModal()
    const lifecycleEffects = harness.effects.splice(0)
    assert.ok(lifecycleEffects.length >= 1)
    for (const effect of lifecycleEffects) {
      const cleanup = effect.fn()
      if (cleanup) cleanup()
    }
    const reopened = freshModal()
    const reopenedWeekBody = findTag(reopened, 'div').find((node) => node.props.id === 'dtt-week-body')
    assert.equal(reopenedWeekBody.children[0].props.hidden, false)
    assert.equal(findTag(reopened, 'table').length, 0)
    const reopenedBtn = findTag(reopened, 'button').find((node) => node.props['aria-controls'] === 'dtt-week-body')
    assert.equal(reopenedBtn.props['aria-expanded'], false)
    assert.equal(reopenedBtn.children[0].children[0], '查看明细')
    // the tooltip stays mounted (ready for the next fade-in) but hidden,
    // and the closure state is reset: no visible class, no stale content
    const reopenedTip = findTag(reopened, 'div').find((node) => node.props.className === 'dtt-tooltip')
    assert.ok(reopenedTip, 'the tooltip stays mounted for the next fade-in')
    assert.equal(reopenedTip.props.className, 'dtt-tooltip')
    assert.deepEqual(reopenedTip.children, [])
    // chart hover still works after the cleanup, and leaving clears it
    const reopenedChart = findTag(reopened, 'div').find((node) => node.props.className === 'dtt-chart')
    targetCalls.length = 0
    reopenedChart.props.onPointerMove({ offsetX: 200, currentTarget: { clientWidth: 320, clientHeight: 180 } })
    assert.ok(targetCalls.some(([count, index]) => count === 7 && typeof index === 'number'))
    reopenedChart.props.onPointerLeave()
    assert.deepEqual(targetCalls.at(-1), [7, null])
    // after cleanup the keydown listener is gone: no throw, state unchanged
    assert.equal(listeners.keydown, undefined)
  } finally {
    globalThis.document = savedDocument
    openStore.close()
  }
})

async function createReadyStoreWithDays() {
  const store = readyStore({ body: { ok: true, date: '2026-12-15', tokens: 100, calls: 4, success: 3, failure: 1, days: WEEK_DAYS } })
  await store.refresh()
  return store
}

test('gauge: success rate math, track and progress arcs, with no tick marks', async () => {
  const gauge = harness.mods.get('client.gauge.js').exports
  assert.equal(gauge.successRate(38, 2), 0.95)
  assert.equal(gauge.successRate(0, 0), null)
  assert.equal(gauge.successRate(0, 5), 0)

  const arcs = []
  const strokes = []
  const transforms = []
  let moveToCalls = 0
  let lineToCalls = 0
  const ctx = {
    arc: (...args) => arcs.push(args),
    stroke: () => strokes.push(1),
    beginPath: () => {},
    setTransform: (...args) => transforms.push(args),
    clearRect: () => {},
    moveTo: () => { moveToCalls += 1 },
    lineTo: () => { lineToCalls += 1 },
    save: () => {},
    restore: () => {},
  }
  const colors = { success: '#0a0', error: '#a00', track: '#ccc', text: '#333' }
  gauge.drawGauge(ctx, 132, 0.95, colors)
  assert.equal(moveToCalls, 0, 'the 24 radial tick marks are gone (no moveTo spokes)')
  assert.equal(lineToCalls, 0, 'the 24 radial tick marks are gone (no lineTo spokes)')
  assert.equal(arcs.length, 3, 'track + failure + success arcs are drawn')
  assert.equal(strokes.length, 3, 'only the track and the two arcs are stroked')
  arcs.forEach((call) => assert.equal(call.length, 5)) // arc(x, y, r, start, end)
  const fullCircle = Math.PI * 2
  const start = -Math.PI / 2
  assert.equal(arcs[0][3], 0, 'the track is the full circle')
  assert.equal(arcs[0][4], fullCircle)
  assert.ok(Math.abs(arcs[1][3] - (start + fullCircle * 0.95)) < 1e-9, 'failure arc starts after success')
  assert.ok(Math.abs(arcs[1][4] - (start + fullCircle)) < 1e-9, 'failure arc ends at full circle')
  assert.equal(arcs[2][3], start, 'success arc starts at the top')
  assert.ok(Math.abs(arcs[2][4] - (start + fullCircle * 0.95)) < 1e-9, 'success arc ends at the rate')

  // default progress is 1, matching an explicit progress of 1 exactly
  const defaultArcs = arcs.map((call) => [...call])
  arcs.length = 0
  strokes.length = 0
  gauge.drawGauge(ctx, 132, 0.95, colors, 1)
  assert.deepEqual(arcs, defaultArcs, 'progress=1 matches the default full draw')
  assert.equal(strokes.length, 3)

  // mid-progress truncates both arcs around the circle from the top
  arcs.length = 0
  strokes.length = 0
  gauge.drawGauge(ctx, 132, 0.95, colors, 0.5)
  assert.equal(arcs.length, 3)
  assert.equal(strokes.length, 3)
  assert.equal(arcs[0][4], fullCircle, 'the track stays complete')
  assert.ok(Math.abs(arcs[1][3] - (start + fullCircle * 0.95 * 0.5)) < 1e-9)
  assert.ok(Math.abs(arcs[1][4] - (start + fullCircle * 0.5)) < 1e-9)
  assert.equal(arcs[2][3], start)
  assert.ok(Math.abs(arcs[2][4] - (start + fullCircle * 0.95 * 0.5)) < 1e-9)

  // progress 0 draws only the full track
  arcs.length = 0
  strokes.length = 0
  gauge.drawGauge(ctx, 132, 0.95, colors, 0)
  assert.equal(arcs.length, 1, 'progress 0 leaves only the track')
  assert.equal(strokes.length, 1)
  assert.equal(arcs[0][4], fullCircle)

  // zero calls: only the full track is drawn, no progress arc
  arcs.length = 0
  strokes.length = 0
  gauge.drawGauge(ctx, 132, null, colors)
  assert.equal(arcs.length, 1)
  assert.equal(strokes.length, 1)
  assert.equal(arcs[0][4], fullCircle)

  // a clean day (rate 1) draws the track and only the success arc
  arcs.length = 0
  strokes.length = 0
  gauge.drawGauge(ctx, 132, 1, colors)
  assert.equal(arcs.length, 2)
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

test('modal: the gauge sweep plays per open and per return from details; refresh, resize and theme changes keep it', async () => {
  const { createTodayTokensStore } = harness.mods.get('client.store.js').exports
  const store = createTodayTokensStore({
    fetchImpl: fakeFetch([
      { body: { ok: true, date: '2026-12-15', tokens: 100, calls: 4, success: 3, failure: 1, days: WEEK_DAYS } },
      { body: { ok: true, date: '2026-12-15', tokens: 160, calls: 5, success: 4, failure: 1, days: WEEK_DAYS } },
      { body: { ok: true, date: '2026-12-15', tokens: 200, calls: 6, success: 5, failure: 1, days: WEEK_DAYS } },
    ]),
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const env = createStatefulModalHarness(store, openStore)
  try {
    const base = performance.now()
    openStore.toggle()
    const opened = env.render()
    env.runEffects(opened, true)
    assert.ok(env.gaugeCalls.length >= 1, 'opening paints the gauge')
    assert.equal(env.gaugeCalls[0].progress, 0, 'the sweep starts empty (track only)')
    assert.ok(env.gaugeCalls.every((call) => call.progress < 1), 'no full ring before the animation advances')
    assert.equal(env.gaugeCenter.textContent, '0%', 'the center percentage starts at 0%')
    assert.equal(env.rafCallbacks.size, 2, 'opening schedules the gauge sweep and the chart draw')
    const firstRafIds = [...env.rafCallbacks.keys()]
    assert.equal(new Set(firstRafIds).size, 2, 'the gauge and chart own separate rAF handles')

    // advance partway through the sweep
    env.runRaf(base + 200)
    const mid = env.gaugeCalls.at(-1).progress
    assert.ok(mid > 0 && mid < 1, `mid-sweep progress is partial (got ${mid})`)
    const initialRate = 3 / 4
    assert.equal(
      env.gaugeCenter.textContent,
      `${Number((initialRate * 100 * mid).toFixed(1))}%`,
      'mid-sweep percentage scales with the sweep progress',
    )
    assert.equal(env.rafCallbacks.size, 2, 'both animations keep one frame scheduled mid-sweep')
    const nextRafIds = [...env.rafCallbacks.keys()]
    assert.ok(nextRafIds.every((id) => !firstRafIds.includes(id)), 'each frame schedules a fresh handle')

    // a polling snapshot refresh mid-sweep repaints at the live progress
    // and must not restart the sweep or schedule a second frame loop
    const callsBeforeRefresh = env.gaugeCalls.length
    await store.refresh()
    const refreshed = env.render()
    env.runEffects(refreshed)
    assert.ok(env.gaugeCalls.length > callsBeforeRefresh, 'the refresh repaints the gauge')
    assert.ok(
      env.gaugeCalls.slice(callsBeforeRefresh).every((call) => call.progress === mid),
      'refresh repaints at the live progress instead of restarting at 0',
    )
    assert.equal(
      env.gaugeCenter.textContent,
      `${Number((4 / 5 * 100 * mid).toFixed(1))}%`,
      'a refresh mid-sweep scales the new rate by the live progress, never jumping to the final value',
    )
    assert.equal(env.rafCallbacks.size, 2, 'refresh does not schedule a second gauge sweep')
    assert.deepEqual([...env.rafCallbacks.keys()], nextRafIds, 'the original frame handles stay owned by the animations')

    // finish the sweep: the final frame paints progress 1 and stops
    env.runRaf(base + 1200)
    assert.equal(env.gaugeCalls.at(-1).progress, 1, 'the sweep ends at full progress')
    assert.equal(env.gaugeCenter.textContent, '80%', 'the completed sweep shows the final percentage')
    assert.equal(env.rafCallbacks.size, 0, 'no frame remains after the sweep completes')

    // a later polling refresh (rate changed) still does not replay it
    const callsBeforeLaterRefresh = env.gaugeCalls.length
    await store.refresh()
    const laterRefresh = env.render()
    env.runEffects(laterRefresh)
    assert.ok(env.gaugeCalls.length > callsBeforeLaterRefresh)
    assert.ok(env.gaugeCalls.slice(callsBeforeLaterRefresh).every((call) => call.progress === 1))
    assert.equal(env.gaugeCenter.textContent, '83.3%', 'a completed sweep keeps showing the full new rate')
    assert.equal(env.rafCallbacks.size, 0, 'a completed sweep is not restarted by polling')

    // entering the details view keeps the visible gauge done (no replay)
    const detailsBtn = findTag(laterRefresh.tree, 'button')
      .find((node) => node.props['aria-controls'] === 'dtt-week-body')
    assert.ok(detailsBtn)
    const callsBeforeDetails = env.gaugeCalls.length
    detailsBtn.props.onClick()
    const detailsTree = env.render()
    env.runEffects(detailsTree)
    assert.ok(env.gaugeCalls.length > callsBeforeDetails)
    assert.ok(env.gaugeCalls.slice(callsBeforeDetails).every((call) => call.progress === 1))
    assert.equal(env.gaugeCenter.textContent, '83.3%', 'entering details leaves the percentage at the final value')
    assert.equal(env.rafCallbacks.size, 0, 'entering details does not replay the sweep')

    // returning to the chart replays the gauge sweep from 0 alongside the chart draw
    const backBtn = findTag(detailsTree.tree, 'button')
      .find((node) => node.props['aria-controls'] === 'dtt-week-body')
    assert.ok(backBtn)
    const callsBeforeBack = env.gaugeCalls.length
    backBtn.props.onClick()
    const backTree = env.render()
    env.runEffects(backTree)
    assert.ok(env.gaugeCalls.length > callsBeforeBack)
    assert.equal(env.gaugeCalls.at(-1).progress, 0, 'returning restarts the gauge sweep from empty')
    assert.equal(env.gaugeCenter.textContent, '0%', 'returning resets the percentage to 0%')
    assert.equal(env.rafCallbacks.size, 2, 'returning schedules the gauge sweep and the chart draw')
    env.runRaf(performance.now() + 1200)
    assert.equal(env.gaugeCalls.at(-1).progress, 1, 'the replayed gauge sweep reaches full progress')
    assert.equal(env.gaugeCenter.textContent, '83.3%', 'the replayed sweep returns to the final percentage')
    assert.equal(env.rafCallbacks.size, 0, 'both returned animations complete with no leftover frame')

    // resize and theme-change repaints keep the finished state
    const callsBeforeResize = env.gaugeCalls.length
    env.resizeCallbacks[0]()
    assert.ok(env.gaugeCalls.length > callsBeforeResize)
    assert.equal(env.gaugeCalls.at(-1).progress, 1)
    assert.equal(env.rafCallbacks.size, 0, 'resize does not replay the sweep')
    const callsBeforeTheme = env.gaugeCalls.length
    env.mutationCallbacks[0]()
    assert.ok(env.gaugeCalls.length > callsBeforeTheme)
    assert.equal(env.gaugeCalls.at(-1).progress, 1)
    assert.equal(env.rafCallbacks.size, 0, 'theme change does not replay the sweep')

    // closing ends the open cycle; reopening plays the sweep again
    openStore.close()
    const closed = env.render()
    env.runEffects(closed)
    const base2 = performance.now()
    openStore.toggle()
    const reopened = env.render()
    env.runEffects(reopened)
    assert.equal(env.rafCallbacks.size, 2, 'reopening starts a fresh gauge sweep and chart draw')
    assert.equal(env.gaugeCalls.at(-1).progress, 0, 'the fresh sweep restarts from empty')
    assert.equal(env.gaugeCenter.textContent, '0%', 'the reopened sweep shows 0%')
    env.runRaf(base2 + 200)
    assert.ok(env.gaugeCalls.at(-1).progress > 0 && env.gaugeCalls.at(-1).progress < 1)
    assert.equal(
      env.gaugeCenter.textContent,
      `${Number((5 / 6 * 100 * env.gaugeCalls.at(-1).progress).toFixed(1))}%`,
      'the reopened sweep percentage follows the live progress',
    )

    // closing mid-sweep cancels the in-flight gauge and chart frames
    const activeIds = [...env.rafCallbacks.keys()]
    assert.equal(activeIds.length, 2)
    openStore.close()
    const closedMid = env.render()
    env.runEffects(closedMid)
    assert.equal(env.rafCallbacks.size, 0, 'closing cancels the in-flight gauge and chart frames')
    for (const activeId of activeIds) {
      assert.ok(env.canceledRaf.includes(activeId), 'every rAF handle is cancelled on close')
    }

    // reopening after a cancelled sweep still animates from 0 to 1
    const base3 = performance.now()
    openStore.toggle()
    const reopenedAgain = env.render()
    env.runEffects(reopenedAgain)
    assert.equal(env.rafCallbacks.size, 2, 'reopening after a cancelled sweep starts again')
    assert.equal(env.gaugeCalls.at(-1).progress, 0)
    assert.equal(env.gaugeCenter.textContent, '0%')
    env.runRaf(base3 + 1200)
    assert.equal(env.gaugeCalls.at(-1).progress, 1)
    assert.equal(env.gaugeCenter.textContent, '83.3%')
    assert.equal(env.rafCallbacks.size, 0)
  } finally {
    env.restore()
  }
})

test('modal: a loading open starts the gauge sweep only when ready data paints', async () => {
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 100, calls: 4, success: 3, failure: 1, days: WEEK_DAYS },
  })
  const openStore = makeOpenStore()
  const env = createStatefulModalHarness(store, openStore)
  try {
    openStore.toggle()
    const loading = env.render()
    env.runEffects(loading, true)
    assert.equal(findTag(loading.tree, 'canvas').length, 0, 'loading renders no gauge canvas')
    assert.equal(env.gaugeCalls.length, 0, 'the gauge is not drawn while loading')
    assert.equal(env.rafCallbacks.size, 0, 'no gauge animation is scheduled while loading')
    assert.equal(env.gaugeCenter.textContent, '', 'no gauge center exists while loading (null rate is safe)')

    await store.refresh()
    const base = performance.now()
    const ready = env.render()
    env.runEffects(ready)
    assert.ok(findTag(ready.tree, 'canvas').length >= 2, 'ready data mounts the gauge and chart canvases')
    assert.ok(env.gaugeCalls.length >= 1, 'ready data paints the gauge')
    assert.equal(env.gaugeCalls[0].progress, 0, 'the sweep starts from empty when the data arrives')
    assert.equal(env.gaugeCenter.textContent, '0%', 'the center percentage starts at 0% when data arrives')
    assert.ok(env.chartCalls.length >= 1, 'ready data paints the chart')
    assert.ok(env.chartCalls.every((call) => call.options.progress === 0), 'the chart draw starts empty too')
    assert.equal(env.rafCallbacks.size, 2, 'data arrival schedules the gauge sweep and the chart draw')
    env.runRaf(base + 1200)
    assert.equal(env.gaugeCalls.at(-1).progress, 1)
    assert.equal(env.gaugeCenter.textContent, '75%')
    assert.equal(env.chartCalls.at(-1).options.progress, 1)
    assert.equal(env.rafCallbacks.size, 0)
  } finally {
    env.restore()
  }
})

test('modal: reduced motion and a missing rAF paint the final gauge without scheduling frames', async () => {
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 100, calls: 4, success: 3, failure: 1, days: WEEK_DAYS },
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const env = createStatefulModalHarness(store, openStore)
  try {
    globalThis.matchMedia = () => ({ matches: true })
    openStore.toggle()
    const opened = env.render()
    env.runEffects(opened, true)
    assert.equal(env.rafCallbacks.size, 0, 'reduced motion schedules no gauge frame')
    assert.ok(env.gaugeCalls.length >= 1)
    assert.ok(env.gaugeCalls.every((call) => call.progress === 1), 'reduced motion paints the final arcs directly')
    assert.equal(env.gaugeCenter.textContent, '75%', 'reduced motion shows the final percentage directly')
    assert.ok(env.chartCalls.length >= 1)
    assert.ok(env.chartCalls.every((call) => call.options.progress === 1), 'reduced motion paints the final chart directly')
    openStore.close()
    const closed = env.render()
    env.runEffects(closed)

    // no requestAnimationFrame at all: same direct final paint, no throw
    globalThis.matchMedia = () => ({ matches: false })
    globalThis.requestAnimationFrame = undefined
    openStore.toggle()
    const reopened = env.render()
    env.runEffects(reopened)
    assert.equal(env.rafCallbacks.size, 0, 'a missing rAF schedules no gauge frame')
    assert.ok(env.gaugeCalls.length >= 1)
    assert.ok(env.gaugeCalls.every((call) => call.progress === 1), 'a missing rAF paints the final arcs directly')
    assert.equal(env.gaugeCenter.textContent, '75%', 'a missing rAF shows the final percentage directly')
    assert.ok(env.chartCalls.length >= 1)
    assert.ok(env.chartCalls.every((call) => call.options.progress === 1), 'a missing rAF paints the final chart directly')
  } finally {
    env.restore()
  }
})

test('modal: the chart draw plays on open, follows live progress on refresh, and holds 1 on resize and theme changes', async () => {
  const { createTodayTokensStore } = harness.mods.get('client.store.js').exports
  const store = createTodayTokensStore({
    fetchImpl: fakeFetch([
      { body: { ok: true, date: '2026-12-15', tokens: 100, calls: 4, success: 3, failure: 1, days: WEEK_DAYS } },
      { body: { ok: true, date: '2026-12-15', tokens: 160, calls: 5, success: 4, failure: 1, days: WEEK_DAYS } },
      { body: { ok: true, date: '2026-12-15', tokens: 200, calls: 6, success: 5, failure: 1, days: WEEK_DAYS } },
    ]),
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const env = createStatefulModalHarness(store, openStore)
  try {
    const base = performance.now()
    openStore.toggle()
    const opened = env.render()
    env.runEffects(opened, true)
    assert.ok(env.chartCalls.length >= 1, 'opening paints the chart')
    assert.ok(env.chartCalls.every((call) => call.options.progress === 0), 'the chart draw starts empty on open')
    assert.equal(env.rafCallbacks.size, 2, 'opening schedules the gauge sweep and the chart draw')
    const firstIds = [...env.rafCallbacks.keys()]
    assert.equal(new Set(firstIds).size, 2, 'the chart draw owns its own rAF handle')

    // advance partway: both animations are mid-flight with distinct handles
    env.runRaf(base + 350)
    const chartMid = env.chartCalls.at(-1).options.progress
    const gaugeMid = env.gaugeCalls.at(-1).progress
    assert.ok(chartMid > 0 && chartMid < 1, `mid-draw progress is partial (got ${chartMid})`)
    assert.ok(gaugeMid > 0 && gaugeMid < 1, 'the gauge sweep is also mid-flight')
    assert.equal(env.rafCallbacks.size, 2, 'both animations keep one frame scheduled mid-draw')
    const runningIds = [...env.rafCallbacks.keys()]
    assert.ok(runningIds.every((id) => !firstIds.includes(id)), 'each frame schedules a fresh handle')

    // a polling refresh mid-draw repaints at the live progress, no replay
    const beforeRefresh = env.chartCalls.length
    await store.refresh()
    const refreshed = env.render()
    env.runEffects(refreshed)
    assert.ok(env.chartCalls.length > beforeRefresh, 'the refresh repaints the chart')
    assert.ok(
      env.chartCalls.slice(beforeRefresh).every((call) => call.options.progress === chartMid),
      'refresh repaints at the live chart progress instead of restarting at 0',
    )
    assert.deepEqual([...env.rafCallbacks.keys()], runningIds, 'refresh keeps the animation handles')

    // a hover repaint during the draw also rides the live progress, not 0
    const chartNode = findTag(refreshed.tree, 'div').find((node) => node.props.className === 'dtt-chart')
    assert.ok(chartNode)
    globalThis.matchMedia = () => ({ matches: true })
    const beforeHover = env.chartCalls.length
    chartNode.props.onPointerMove({
      offsetX: 200,
      offsetY: 100,
      currentTarget: { clientWidth: 560, clientHeight: 180 },
    })
    const hoverCalls = env.chartCalls.slice(beforeHover)
    assert.ok(hoverCalls.length >= 1, 'the hover repaint draws the chart')
    assert.ok(
      hoverCalls.every((call) => call.options.progress === chartMid),
      'the hover repaint keeps the live draw progress (never jumps to 0 or 1)',
    )

    // finish both animations: the final frame paints 1 and stops
    env.runRaf(base + 1200)
    assert.equal(env.chartCalls.at(-1).options.progress, 1, 'the chart draw ends at full progress')
    assert.equal(env.gaugeCalls.at(-1).progress, 1, 'the gauge sweep also ends at 1')
    assert.equal(env.rafCallbacks.size, 0, 'no frame remains after both animations complete')

    // a later polling refresh keeps the finished chart at 1, no new frames
    const beforeLater = env.chartCalls.length
    await store.refresh()
    const later = env.render()
    env.runEffects(later)
    assert.ok(env.chartCalls.length > beforeLater)
    assert.ok(env.chartCalls.slice(beforeLater).every((call) => call.options.progress === 1))
    assert.equal(env.rafCallbacks.size, 0, 'a completed chart draw is not restarted by polling')

    // resize and theme-change repaints keep progress 1 and schedule nothing
    const beforeResize = env.chartCalls.length
    env.resizeCallbacks[0]()
    assert.ok(env.chartCalls.length > beforeResize)
    assert.equal(env.chartCalls.at(-1).options.progress, 1)
    assert.equal(env.rafCallbacks.size, 0, 'resize does not replay the chart draw')
    const beforeTheme = env.chartCalls.length
    env.mutationCallbacks[0]()
    assert.ok(env.chartCalls.length > beforeTheme)
    assert.equal(env.chartCalls.at(-1).options.progress, 1)
    assert.equal(env.rafCallbacks.size, 0, 'theme change does not replay the chart draw')
  } finally {
    env.restore()
  }
})

test('modal: returning from details replays the chart draw from zero; closing cancels and reopening replays it', async () => {
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 100, calls: 4, success: 3, failure: 1, days: WEEK_DAYS },
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const env = createStatefulModalHarness(store, openStore)
  try {
    const base = performance.now()
    openStore.toggle()
    const opened = env.render()
    env.runEffects(opened, true)
    assert.equal(env.rafCallbacks.size, 2)

    // advance to 300ms: both the 1000ms gauge sweep and the 900ms chart
    // draw are mid-flight, each owning its own frame
    env.runRaf(base + 300)
    const gaugeBeforeDetails = env.gaugeCalls.at(-1).progress
    const chartMid = env.chartCalls.at(-1).options.progress
    assert.ok(gaugeBeforeDetails > 0 && gaugeBeforeDetails < 1, 'the gauge sweep is mid-flight')
    assert.ok(chartMid > 0 && chartMid < 1, 'the chart draw is mid-flight')
    assert.equal(env.rafCallbacks.size, 2, 'both animations have a frame scheduled')
    const activeBeforeDetails = [...env.rafCallbacks.keys()]

    const detailsBtn = findTag(opened.tree, 'button')
      .find((node) => node.props['aria-controls'] === 'dtt-week-body')
    assert.ok(detailsBtn)
    const gaugeCallsBeforeDetails = env.gaugeCalls.length
    const chartCallsBeforeDetails = env.chartCalls.length
    detailsBtn.props.onClick()
    assert.equal(env.rafCallbacks.size, 1, 'entering details cancels only the in-flight chart draw frame')
    assert.equal(activeBeforeDetails.filter((id) => env.canceledRaf.includes(id)).length, 1, 'exactly the chart rAF handle is cancelled')
    const remainingGaugeId = [...env.rafCallbacks.keys()][0]
    assert.ok(activeBeforeDetails.includes(remainingGaugeId))
    const details = env.render()
    env.runEffects(details)
    assert.equal(env.chartCalls.length, chartCallsBeforeDetails, 'the hidden details view draws no chart')
    assert.ok(env.gaugeCalls.length >= gaugeCallsBeforeDetails)
    assert.ok(
      env.gaugeCalls.slice(gaugeCallsBeforeDetails).every((call) => call.progress === gaugeBeforeDetails),
      'entering details leaves the gauge at its live progress (no reset, no replay)',
    )
    assert.equal(env.gaugeCalls.at(-1).progress, gaugeBeforeDetails)
    assert.equal(
      env.gaugeCenter.textContent,
      `${Number((3 / 4 * 100 * gaugeBeforeDetails).toFixed(1))}%`,
      'the visible gauge percentage keeps its live value in the details view',
    )
    assert.equal(env.rafCallbacks.size, 1, 'the gauge frame keeps running while the chart is hidden')
    assert.equal([...env.rafCallbacks.keys()][0], remainingGaugeId, 'the gauge rAF handle is untouched')

    // returning to the chart replays the draw from zero alongside the gauge sweep
    const backBtn = findTag(details.tree, 'button')
      .find((node) => node.props['aria-controls'] === 'dtt-week-body')
    assert.ok(backBtn)
    const backBase = performance.now()
    const gaugeCallsBeforeBack = env.gaugeCalls.length
    backBtn.props.onClick()
    const returned = env.render()
    env.runEffects(returned)
    assert.equal(env.chartCalls.at(-1).options.progress, 0, 'returning restarts the chart draw from zero')
    assert.equal(env.rafCallbacks.size, 2, 'returning schedules the chart draw and the gauge sweep')
    assert.equal(env.gaugeCalls.at(-1).progress, 0, 'returning restarts the gauge sweep from zero')
    assert.equal(env.gaugeCenter.textContent, '0%', 'returning resets the gauge percentage to 0%')
    assert.ok(env.canceledRaf.includes(remainingGaugeId), 'returning cancels the old in-flight gauge frame before restarting')
    assert.ok(
      env.gaugeCalls.slice(gaugeCallsBeforeBack).every((call) => call.progress < 1),
      'returning replays the gauge from the start',
    )
    env.runRaf(backBase + 450)
    const returnedMid = env.chartCalls.at(-1).options.progress
    assert.ok(returnedMid > 0.5 && returnedMid < 1, 'the returned draw advances partway')
    assert.ok(env.gaugeCalls.at(-1).progress > 0 && env.gaugeCalls.at(-1).progress < 1, 'the replayed gauge advances partway')
    assert.equal(env.rafCallbacks.size, 2, 'both replayed animations keep a frame scheduled')
    env.runRaf(backBase + 1200)
    assert.equal(env.chartCalls.at(-1).options.progress, 1, 'the returned draw ends at full progress')
    assert.equal(env.gaugeCalls.at(-1).progress, 1, 'the replayed gauge ends at full progress')
    assert.equal(env.gaugeCenter.textContent, '75%', 'the returned gauge ends at the final percentage')
    assert.equal(env.rafCallbacks.size, 0)

    // closing and reopening starts a fresh draw alongside the gauge
    openStore.close()
    const closed = env.render()
    env.runEffects(closed)
    const reopenBase = performance.now()
    openStore.toggle()
    const reopened = env.render()
    env.runEffects(reopened)
    assert.equal(env.chartCalls.at(-1).options.progress, 0, 'reopening restarts the chart draw from zero')
    assert.equal(env.rafCallbacks.size, 2, 'reopening schedules both the gauge sweep and the chart draw')

    // closing mid-draw cancels both frames and leaves nothing scheduled
    env.runRaf(reopenBase + 300)
    assert.equal(env.rafCallbacks.size, 2)
    assert.ok(env.chartCalls.at(-1).options.progress > 0 && env.chartCalls.at(-1).options.progress < 1)
    const activeIds = [...env.rafCallbacks.keys()]
    openStore.close()
    const closedMid = env.render()
    env.runEffects(closedMid)
    assert.equal(env.rafCallbacks.size, 0, 'closing cancels the in-flight chart draw and gauge frames')
    for (const id of activeIds) {
      assert.ok(env.canceledRaf.includes(id), 'the in-flight handles are cancelled on close')
    }

    // reopening after a cancelled draw starts again at 0 and reaches 1
    openStore.toggle()
    const reopenedAgain = env.render()
    env.runEffects(reopenedAgain)
    assert.equal(env.chartCalls.at(-1).options.progress, 0, 'reopening after a cancelled draw starts from zero')
    assert.equal(env.rafCallbacks.size, 2)
    env.runRaf(performance.now() + 1200)
    assert.equal(env.chartCalls.at(-1).options.progress, 1)
    assert.equal(env.rafCallbacks.size, 0)
  } finally {
    env.restore()
  }
})

test('modal: the all-zero week schedules no chart draw animation', async () => {
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 0, calls: 0, success: 0, failure: 0, days: WEEK_ZERO_DAYS },
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const env = createStatefulModalHarness(store, openStore)
  try {
    const base = performance.now()
    openStore.toggle()
    const opened = env.render()
    env.runEffects(opened, true)
    assert.equal(findTag(opened.tree, 'canvas').length, 1, 'the zero week renders only the gauge canvas')
    assert.equal(env.gaugeCenter.textContent, '—', 'a null success rate keeps the dash instead of a percentage')
    assert.equal(env.chartCalls.length, 0, 'the zero week has no chart canvas to draw')
    assert.equal(env.rafCallbacks.size, 1, 'only the gauge sweep is scheduled; no meaningless chart frame')
    env.runRaf(base + 1200)
    assert.equal(env.gaugeCenter.textContent, '—', 'the dash survives the completed sweep')
    assert.equal(env.rafCallbacks.size, 0)
    assert.equal(env.chartCalls.length, 0)
  } finally {
    env.restore()
  }
})

test('modal: reduced motion returning from details paints the final chart with no frame', async () => {
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 100, calls: 4, success: 3, failure: 1, days: WEEK_DAYS },
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const env = createStatefulModalHarness(store, openStore)
  try {
    globalThis.matchMedia = () => ({ matches: true })
    openStore.toggle()
    const opened = env.render()
    env.runEffects(opened, true)
    assert.equal(env.rafCallbacks.size, 0, 'reduced motion schedules no chart frame on open')
    assert.ok(env.gaugeCalls.every((call) => call.progress === 1), 'reduced motion paints the final gauge directly')
    assert.equal(env.gaugeCenter.textContent, '75%', 'reduced motion opens on the final percentage')
    assert.ok(env.chartCalls.length >= 1)
    assert.ok(env.chartCalls.every((call) => call.options.progress === 1))
    const detailsBtn = findTag(opened.tree, 'button')
      .find((node) => node.props['aria-controls'] === 'dtt-week-body')
    detailsBtn.props.onClick()
    const details = env.render()
    env.runEffects(details)
    const backBtn = findTag(details.tree, 'button')
      .find((node) => node.props['aria-controls'] === 'dtt-week-body')
    const beforeBack = env.chartCalls.length
    const gaugeBeforeBack = env.gaugeCalls.length
    backBtn.props.onClick()
    const returned = env.render()
    env.runEffects(returned)
    assert.ok(env.chartCalls.length > beforeBack, 'returning repaints the chart')
    assert.ok(env.chartCalls.slice(beforeBack).every((call) => call.options.progress === 1), 'returning paints the final chart directly')
    assert.ok(env.gaugeCalls.length > gaugeBeforeBack, 'returning repaints the gauge')
    assert.ok(env.gaugeCalls.slice(gaugeBeforeBack).every((call) => call.progress === 1), 'returning paints the final gauge directly')
    assert.equal(env.gaugeCenter.textContent, '75%', 'returning under reduced motion keeps the final percentage')
    assert.equal(env.rafCallbacks.size, 0, 'returning under reduced motion schedules no frame')
  } finally {
    env.restore()
  }
})

test('modal: the gauge center percentage grows from 0% to 99.8% and stays in sync across refresh and return', async () => {
  const { createTodayTokensStore } = harness.mods.get('client.store.js').exports
  const body = (success, failure, tokens = 100) => ({
    body: { ok: true, date: '2026-12-15', tokens, calls: success + failure, success, failure, days: WEEK_DAYS },
  })
  const store = createTodayTokensStore({
    fetchImpl: fakeFetch([
      body(999, 2), // 999 / 1001 ≈ 99.8%
      body(999, 2, 101), // mid-draw refresh changes tokens, keeps the same rate
      body(3, 0), // 100%
      body(0, 3), // 0%
    ]),
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const env = createStatefulModalHarness(store, openStore)
  try {
    const rate = 999 / 1001
    const expected = (progress) => `${Number((rate * 100 * progress).toFixed(1))}%`
    const base = performance.now()
    openStore.toggle()
    const opened = env.render()
    env.runEffects(opened, true)
    assert.equal(env.gaugeCenter.textContent, '0%', 'the open starts the center at 0%')
    assert.equal(env.rafCallbacks.size, 2, 'the gauge and chart frames are independent')

    // mid-sweep: the text equals the rate scaled by the live gauge progress
    env.runRaf(base + 325)
    const mid = env.gaugeCalls.at(-1).progress
    assert.ok(mid > 0 && mid < 1, 'the gauge is mid-sweep')
    assert.equal(env.gaugeCenter.textContent, expected(mid), 'mid-sweep percentage follows the eased progress')
    assert.notEqual(env.gaugeCenter.textContent, '99.8%')

    // a polling refresh mid-sweep repaints the live percentage, not the final one
    const beforeRefresh = env.gaugeCalls.length
    await store.refresh()
    const refreshed = env.render()
    env.runEffects(refreshed)
    assert.ok(env.gaugeCalls.length > beforeRefresh)
    assert.ok(env.gaugeCalls.slice(beforeRefresh).every((call) => call.progress === mid))
    assert.equal(env.gaugeCenter.textContent, expected(mid), 'refresh keeps the live percentage')
    assert.equal(env.rafCallbacks.size, 2, 'refresh does not schedule another gauge or chart frame')

    // completion: exactly the existing rateText value
    env.runRaf(base + 1200)
    assert.equal(env.gaugeCalls.at(-1).progress, 1)
    assert.equal(env.gaugeCenter.textContent, '99.8%', 'the completed gauge shows 99.8%')
    assert.equal(env.chartCalls.at(-1).options.progress, 1)
    assert.equal(env.rafCallbacks.size, 0)

    // entering details keeps the visible gauge at its final percentage
    const detailsBtn = findTag(refreshed.tree, 'button')
      .find((node) => node.props['aria-controls'] === 'dtt-week-body')
    detailsBtn.props.onClick()
    const details = env.render()
    env.runEffects(details)
    assert.equal(env.gaugeCenter.textContent, '99.8%', 'entering details does not reset the visible gauge')

    // returning replays the gauge and its percentage from 0%
    const backBtn = findTag(details.tree, 'button')
      .find((node) => node.props['aria-controls'] === 'dtt-week-body')
    const backBase = performance.now()
    backBtn.props.onClick()
    const returned = env.render()
    env.runEffects(returned)
    assert.equal(env.gaugeCenter.textContent, '0%', 'returning restarts the percentage at 0%')
    assert.equal(env.rafCallbacks.size, 2, 'returning schedules both gauge and chart frames')
    env.runRaf(backBase + 325)
    const returnedMid = env.gaugeCalls.at(-1).progress
    assert.ok(returnedMid > 0 && returnedMid < 1)
    assert.equal(env.gaugeCenter.textContent, expected(returnedMid), 'the returned percentage grows with progress')
    env.runRaf(backBase + 1200)
    assert.equal(env.gaugeCenter.textContent, '99.8%', 'the returned gauge ends at 99.8%')
    assert.equal(env.rafCallbacks.size, 0)

    // close, fetch a 100% day, reopen: the sweep still starts at 0% and ends at 100%
    openStore.close()
    const closed = env.render()
    env.runEffects(closed)
    await store.refresh()
    const reopenBase = performance.now()
    openStore.toggle()
    const reopened = env.render()
    env.runEffects(reopened)
    assert.equal(env.gaugeCenter.textContent, '0%', 'a 100% gauge still starts at 0%')
    const reopenedCenter = findTag(reopened.tree, 'div')
      .find((node) => node.props.className === 'dtt-gauge-center')
    assert.equal(reopenedCenter.children[0], '100%', 'the static JSX rateText already matches 100%')
    env.runRaf(reopenBase + 1200)
    assert.equal(env.gaugeCenter.textContent, '100%', 'rate 1 ends at 100% exactly like rateText')

    // close, fetch a 0% day, reopen: 0% throughout, matching rateText
    openStore.close()
    const closedAgain = env.render()
    env.runEffects(closedAgain)
    await store.refresh()
    const zeroBase = performance.now()
    openStore.toggle()
    const reopenedZero = env.render()
    env.runEffects(reopenedZero)
    assert.equal(env.gaugeCenter.textContent, '0%')
    const zeroCenter = findTag(reopenedZero.tree, 'div')
      .find((node) => node.props.className === 'dtt-gauge-center')
    assert.equal(zeroCenter.children[0], '0%', 'the static JSX rateText matches 0%')
    env.runRaf(zeroBase + 325)
    assert.equal(env.gaugeCenter.textContent, '0%', 'a zero rate stays at 0% mid-sweep')
    env.runRaf(zeroBase + 1200)
    assert.equal(env.gaugeCenter.textContent, '0%', 'a zero rate ends at 0%')
    assert.equal(env.rafCallbacks.size, 0)
  } finally {
    env.restore()
  }
})

test('modal: the gauge center updates an existing Text node in place and skips identical writes', async () => {
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 100, calls: 4, success: 3, failure: 1, days: WEEK_DAYS },
  })
  await store.refresh()
  const openStore = makeOpenStore()
  let data = '75%'
  const writes = { data: 0, textContent: 0 }
  const textNode = {
    nodeType: 3,
    get data() { return data },
    set data(value) { data = String(value); writes.data += 1 },
  }
  const gaugeCenter = {
    firstChild: textNode,
    get textContent() { return data },
    set textContent(value) { writes.textContent += 1; data = String(value) },
  }
  const env = createStatefulModalHarness(store, openStore, { gaugeCenter })
  try {
    const base = performance.now()
    openStore.toggle()
    const opened = env.render()
    env.runEffects(opened, true)
    assert.equal(env.gaugeCenter.firstChild, textNode, 'the existing Text node is kept')
    assert.equal(writes.textContent, 0, 'the open never uses the textContent setter when a Text node exists')
    assert.equal(textNode.data, '0%', 'the open writes 0% into the existing Text node')
    const writesAfterOpen = writes.data
    assert.ok(writesAfterOpen >= 1)

    env.runRaf(base + 200)
    const mid = env.gaugeCalls.at(-1).progress
    assert.ok(mid > 0 && mid < 1, 'the gauge is mid-sweep')
    assert.equal(
      textNode.data,
      `${Number((3 / 4 * 100 * mid).toFixed(1))}%`,
      'each frame writes the percentage into the same Text node',
    )
    assert.equal(writes.data, writesAfterOpen + 1, 'a changed percentage writes node.data once')
    assert.equal(writes.textContent, 0)

    env.runRaf(base + 1200)
    assert.equal(textNode.data, '75%', 'the completed sweep writes the final percentage')
    const writesAtEnd = writes.data
    env.mutationCallbacks[0]()
    assert.equal(writes.data, writesAtEnd, 'an identical percentage is not written again')
    assert.equal(writes.textContent, 0, 'the textContent setter is still never used')
    assert.equal(env.gaugeCenter.firstChild, textNode, 'the repaint keeps the same Text node')
  } finally {
    env.restore()
  }
})

test('modal: the gauge caches its rendered size and DPR between remeasures', async () => {
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 100, calls: 4, success: 3, failure: 1, days: WEEK_DAYS },
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const env = createStatefulModalHarness(store, openStore)
  try {
    const base = performance.now()
    openStore.toggle()
    const opened = env.render()
    env.runEffects(opened, true)
    env.runRaf(base + 1200)
    assert.equal(env.rafCallbacks.size, 0)
    assert.equal(env.gaugeCalls.at(-1).size, 120, 'the gauge measures its rendered size on open')
    assert.equal(env.gaugeCanvas.width, 120)

    // The details view keeps the gauge visible while the chart canvas is
    // skipped, isolating the gauge repaint path.
    const detailsBtn = findTag(opened.tree, 'button')
      .find((node) => node.props['aria-controls'] === 'dtt-week-body')
    detailsBtn.props.onClick()
    const details = env.render()
    env.runEffects(details)

    env.gaugeCanvas.state.clientWidthReads = 0
    env.dprReads.count = 0
    env.gaugeCanvas.state.widthSets = 0
    env.gaugeCanvas.state.clientWidth = 96

    // A theme repaint does not remeasure: cached size/DPR, no layout reads.
    env.mutationCallbacks[0]()
    assert.equal(env.gaugeCanvas.state.clientWidthReads, 0, 'a repaint must not re-read clientWidth')
    assert.equal(env.dprReads.count, 0, 'a repaint must not re-read devicePixelRatio')
    assert.equal(env.gaugeCanvas.state.widthSets, 0, 'a repaint must not reallocate the backing store')
    assert.equal(env.gaugeCalls.at(-1).size, 120, 'the cached rendered size is reused')

    // A ResizeObserver tick calls draw(true): clear the cache and remeasure.
    env.resizeCallbacks[0]()
    assert.ok(env.gaugeCanvas.state.clientWidthReads >= 1, 'a remeasure reads clientWidth again')
    assert.ok(env.dprReads.count >= 1, 'a remeasure reads devicePixelRatio again')
    assert.equal(env.gaugeCalls.at(-1).size, 96, 'the resized gauge is measured')
    assert.equal(env.gaugeCanvas.width, 96, 'the backing store follows the measured size')
    assert.equal(env.gaugeCanvas.state.widthSets, 1)

    // The fresh cache is reused by the next repaint.
    env.gaugeCanvas.state.clientWidthReads = 0
    env.dprReads.count = 0
    env.gaugeCanvas.state.widthSets = 0
    env.mutationCallbacks[0]()
    assert.equal(env.gaugeCanvas.state.clientWidthReads, 0)
    assert.equal(env.dprReads.count, 0)
    assert.equal(env.gaugeCanvas.state.widthSets, 0)
    assert.equal(env.gaugeCalls.at(-1).size, 96)

    // Closing clears the cache: the next open measures the live size again.
    openStore.close()
    const closed = env.render()
    env.runEffects(closed)
    env.gaugeCanvas.state.clientWidthReads = 0
    env.gaugeCanvas.state.clientWidth = 120
    openStore.toggle()
    const reopened = env.render()
    env.runEffects(reopened)
    assert.ok(env.gaugeCanvas.state.clientWidthReads >= 1, 'reopening re-measures the gauge')
    assert.equal(env.gaugeCalls.at(-1).size, 120, 'the reopened gauge uses the live rendered size')
  } finally {
    env.restore()
  }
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
    const gaugeCanvas = { addEventListener: () => {} }
    const chartCanvas = { addEventListener: () => {} }
    const cleanup = wireDialogLifecycle({
      dialog,
      canvases: [gaugeCanvas, chartCanvas],
      draw: () => draws.push(1),
      onEscape: () => {},
      doc: globalThis.document,
    })
    assert.equal(closeFocus.length, 1) // initial focus on the close button
    assert.equal(listeners.get('keydown') instanceof Function, true)
    // two observer INSTANCES (resize + theme); the resize one watches both
    // canvases, the theme one watches documentElement + body
    assert.equal(new Set(observed).size, 2)
    assert.equal(observed.length, 4) // both canvases observed by the resize observer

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

test('chart: niceStep climbs the 1/2/2.5/5/10 ladder with a floor of 1 and integer steps', async () => {
  const { niceStep } = harness.mods.get('client.chart.js').exports
  // non-positive, non-finite and non-numeric inputs fall back to 1
  assert.equal(niceStep(0), 1)
  assert.equal(niceStep(-5), 1)
  assert.equal(niceStep(NaN), 1)
  assert.equal(niceStep(Infinity), 1)
  assert.equal(niceStep('x'), 1)
  // below 1 the step never drops under 1
  assert.equal(niceStep(0.0001), 1)
  assert.equal(niceStep(0.5), 1)
  assert.equal(niceStep(1), 1)
  // base 1 (exponent <= 0) skips 2.5 so ticks stay integers
  assert.equal(niceStep(1.2), 2)
  assert.equal(niceStep(2), 2)
  assert.equal(niceStep(2.5), 5)
  assert.equal(niceStep(4.9), 5)
  assert.equal(niceStep(5), 5)
  assert.equal(niceStep(7), 10)
  // base >= 10 admits the 2.5 rung: 25, 250, 2500 are integers
  assert.equal(niceStep(11), 20)
  assert.equal(niceStep(21), 25)
  assert.equal(niceStep(25), 25)
  assert.equal(niceStep(26), 50)
  assert.equal(niceStep(50), 50)
  assert.equal(niceStep(51), 100)
  assert.equal(niceStep(95), 100)
  assert.equal(niceStep(96), 100)
  assert.equal(niceStep(100), 100)
  assert.equal(niceStep(101), 200)
  assert.equal(niceStep(250), 250)
  assert.equal(niceStep(260), 500)
  assert.equal(niceStep(2500), 2500)
  assert.equal(niceStep(1e12), 1e12)
  assert.equal(niceStep(2.5e12), 2.5e12)
  assert.equal(niceStep(3e12), 5e12)
  for (const raw of [0, 0.3, 1.2, 2.5, 21, 26, 101, 250, 260, 1e9, 3e12]) {
    assert.ok(Number.isInteger(niceStep(raw)), `niceStep(${raw}) must be an integer`)
  }
})

test('chart: computeAxisScale shares one integer interval count with the least headroom', async () => {
  const { computeAxisScale } = harness.mods.get('client.chart.js').exports
  // 400M tokens + 1,300 calls: 4 intervals → 400M and 2,000 ceilings
  assert.deepEqual(computeAxisScale(400000000, 1300), {
    intervals: 4,
    tokenStep: 100000000,
    tokenMax: 400000000,
    callStep: 500,
    callMax: 2000,
  })
  // 30,000 tokens + 10 calls: 3 intervals → 30,000 and 15 ceilings
  assert.deepEqual(computeAxisScale(30000, 10), {
    intervals: 3,
    tokenStep: 10000,
    tokenMax: 30000,
    callStep: 5,
    callMax: 15,
  })
  // an all-zero window picks a deterministic shared T with integer steps
  assert.deepEqual(computeAxisScale(0, 0), {
    intervals: 3,
    tokenStep: 1,
    tokenMax: 3,
    callStep: 1,
    callMax: 3,
  })
  // an empty axis still gets step 1 and max = T, sharing the other axis's T
  assert.deepEqual(computeAxisScale(100, 0), {
    intervals: 4,
    tokenStep: 25,
    tokenMax: 100,
    callStep: 1,
    callMax: 4,
  })
  // NaN/Infinity/garbage read as zero and stay finite and integer
  for (const [tokens, calls] of [
    [NaN, Infinity],
    [-5, 'x'],
    [Number.MAX_VALUE, 1],
  ]) {
    const axis = computeAxisScale(tokens, calls)
    assert.ok(axis.intervals >= 3 && axis.intervals <= 5)
    assert.ok(Number.isFinite(axis.tokenStep) && Number.isInteger(axis.tokenStep) && axis.tokenStep >= 1)
    assert.ok(Number.isFinite(axis.callStep) && Number.isInteger(axis.callStep) && axis.callStep >= 1)
    assert.ok(Number.isFinite(axis.tokenMax) && axis.tokenMax > 0)
    assert.ok(Number.isFinite(axis.callMax) && axis.callMax > 0)
  }
})

test('chart: layoutChart builds slots, bars, line points and tick-driven grid lines', async () => {
  const { layoutChart } = harness.mods.get('client.chart.js').exports
  const days = [
    { date: '2026-12-09', tokens: 0, calls: 0, success: 0, failure: 0 },
    { date: '2026-12-10', tokens: 5000, calls: 2, success: 2, failure: 0 },
    { date: '2026-12-11', tokens: 10000, calls: 4, success: 4, failure: 0 },
    { date: '2026-12-12', tokens: 0, calls: 1, success: 1, failure: 0 },
    { date: '2026-12-13', tokens: 20000, calls: 8, success: 7, failure: 1 },
    { date: '2026-12-14', tokens: 10000, calls: 5, success: 5, failure: 0 },
    { date: '2026-12-15', tokens: 30000, calls: 10, success: 9, failure: 1 },
  ]
  const geometry = layoutChart(320, 180, days)
  assert.equal(geometry.width, 320)
  assert.equal(geometry.height, 180)
  assert.deepEqual(geometry.slots.length, 7)
  assert.equal(geometry.slots[0].x, 52)
  // 7 equal slots over the plot width
  const slotW = (320 - 52 - 52) / 7
  assert.ok(Math.abs(geometry.slots[6].center - (52 + slotW * 6.5)) < 1e-9)
  // 30,000 tokens + 10 calls share T=3: 10,000/interval left, 5/interval right
  assert.equal(geometry.intervals, 3)
  assert.equal(geometry.tokenMax, 30000)
  assert.equal(geometry.callMax, 15)
  assert.equal(geometry.tokenStep, 10000)
  assert.equal(geometry.callStep, 5)
  // bars: heights proportional to tokens / tokenMax, sitting on the baseline
  const plotBottom = geometry.plot.y + geometry.plot.h
  assert.ok(Math.abs(geometry.bars[0].h) < 1e-9) // zero tokens → zero-height bar
  assert.ok(Math.abs(geometry.bars[6].h - geometry.plot.h * (30000 / 30000)) < 1e-9)
  assert.ok(Math.abs(geometry.bars[6].y + geometry.bars[6].h - plotBottom) < 1e-9)
  // line points ride the call axis at the slot centers
  assert.ok(Math.abs(geometry.line[6].y - (plotBottom - geometry.plot.h * (10 / 15))) < 1e-9)
  assert.ok(Math.abs(geometry.line[0].y - plotBottom) < 1e-9) // zero calls → baseline
  // 4 horizontal grid lines from baseline to top
  assert.equal(geometry.gridLines.length, 4)
  assert.equal(geometry.gridLines[0].tokens, 0)
  assert.equal(geometry.gridLines[0].calls, 0)
  assert.deepEqual(geometry.gridLines.map((line) => line.tokens), [0, 10000, 20000, 30000])
  assert.deepEqual(geometry.gridLines.map((line) => line.calls), [0, 5, 10, 15])
  assert.ok(Math.abs(geometry.gridLines[1].y - (plotBottom - geometry.plot.h / 3)) < 1e-9)
  assert.ok(Math.abs(geometry.gridLines[2].y - (plotBottom - geometry.plot.h * 2 / 3)) < 1e-9)
  assert.ok(Math.abs(geometry.gridLines[3].y - geometry.plot.y) < 1e-9)
  assert.ok(Math.abs(geometry.gridLines[0].y - plotBottom) < 1e-9)
  // every coordinate is finite
  for (const bar of geometry.bars) {
    for (const value of [bar.x, bar.y, bar.w, bar.h]) assert.ok(Number.isFinite(value))
  }
  for (const point of geometry.line) {
    for (const value of [point.x, point.y]) assert.ok(Number.isFinite(value))
  }
})

test('chart: layoutChart uses 100M/500-call ticks for a 400M / 1,300 request window', async () => {
  const { layoutChart } = harness.mods.get('client.chart.js').exports
  const days = [
    { date: '2026-12-09', tokens: 0, calls: 0 },
    { date: '2026-12-10', tokens: 400000000, calls: 1300 },
    { date: '2026-12-11', tokens: 120000000, calls: 400 },
    { date: '2026-12-12', tokens: 250000000, calls: 850 },
    { date: '2026-12-13', tokens: 180000000, calls: 600 },
    { date: '2026-12-14', tokens: 90000000, calls: 300 },
    { date: '2026-12-15', tokens: 330000000, calls: 1100 },
  ]
  const geometry = layoutChart(320, 180, days)
  assert.equal(geometry.intervals, 4)
  assert.equal(geometry.tokenStep, 100000000)
  assert.equal(geometry.callStep, 500)
  assert.equal(geometry.tokenMax, 400000000)
  assert.equal(geometry.callMax, 2000)
  assert.deepEqual(geometry.gridLines.map((line) => line.tokens),
    [0, 100000000, 200000000, 300000000, 400000000])
  assert.deepEqual(geometry.gridLines.map((line) => line.calls), [0, 500, 1000, 1500, 2000])
  assert.equal(geometry.gridLines.length, 5)
})

test('chart: the modal left-axis labels switch to 亿 strictly above 100M', async () => {
  const days = [
    { date: '2026-12-09', tokens: 0, calls: 0, success: 0, failure: 0 },
    { date: '2026-12-10', tokens: 400000000, calls: 1300, success: 1250, failure: 50 },
    { date: '2026-12-11', tokens: 120000000, calls: 400, success: 380, failure: 20 },
    { date: '2026-12-12', tokens: 250000000, calls: 850, success: 820, failure: 30 },
    { date: '2026-12-13', tokens: 180000000, calls: 600, success: 580, failure: 20 },
    { date: '2026-12-14', tokens: 90000000, calls: 300, success: 290, failure: 10 },
    { date: '2026-12-15', tokens: 330000000, calls: 1100, success: 1060, failure: 40 },
  ]
  const store = readyStore({
    body: { ok: true, date: '2026-12-15', tokens: 330000000, calls: 1100, success: 1060, failure: 40, days },
  })
  await store.refresh()
  const openStore = makeOpenStore()
  const env = createStatefulModalHarness(store, openStore)
  try {
    openStore.toggle()
    const rendered = env.render()
    env.runEffects(rendered, true)
    const call = env.chartCalls.at(-1)
    assert.ok(call, 'the modal draws the chart')
    assert.equal(call.geometry.tokenStep, 100000000)
    assert.equal(call.geometry.tokenMax, 400000000)
    assert.deepEqual(
      call.geometry.gridLines.map((line) => call.options.labels.left(line.tokens)),
      ['0', '100M', '2亿', '3亿', '4亿'],
    )
  } finally {
    env.restore()
  }
})

test('chart: layoutChart stays finite and integer-ticked for zero, small, empty and garbage input', async () => {
  const { layoutChart } = harness.mods.get('client.chart.js').exports
  for (const [width, height, days] of [
    [320, 180, new Array(7).fill({ tokens: 7, calls: 3 })],
    [320, 180, new Array(7).fill({ tokens: 0, calls: 0 })],
    [320, 180, []],
    [0, 0, null],
    [-10, -10, 'garbage'],
    [320, 180, null],
    [320, 180, [null, undefined, 42]],
    [320, 180, [{ tokens: NaN, calls: Infinity }]],
  ]) {
    const geometry = layoutChart(width, height, days)
    assert.ok(Number.isFinite(geometry.tokenMax) && geometry.tokenMax > 0)
    assert.ok(Number.isFinite(geometry.callMax) && geometry.callMax > 0)
    assert.ok(Number.isFinite(geometry.tokenStep) && Number.isInteger(geometry.tokenStep) && geometry.tokenStep >= 1)
    assert.ok(Number.isFinite(geometry.callStep) && Number.isInteger(geometry.callStep) && geometry.callStep >= 1)
    assert.ok(geometry.intervals >= 3 && geometry.intervals <= 5)
    assert.equal(geometry.gridLines.length, geometry.intervals + 1)
    assert.equal(geometry.gridLines[0].tokens, 0)
    assert.equal(geometry.gridLines[0].calls, 0)
    assert.equal(geometry.gridLines.at(-1).tokens, geometry.tokenMax)
    assert.equal(geometry.gridLines.at(-1).calls, geometry.callMax)
    const plotBottom = geometry.plot.y + geometry.plot.h
    for (const line of geometry.gridLines) {
      assert.ok(Number.isFinite(line.y) && line.y >= geometry.plot.y - 1e-9 && line.y <= plotBottom + 1e-9)
      assert.ok(Number.isFinite(line.tokens) && Number.isInteger(line.tokens), `token tick ${line.tokens} must be an integer`)
      assert.ok(Number.isFinite(line.calls) && Number.isInteger(line.calls), `call tick ${line.calls} must be an integer`)
    }
    for (const bar of geometry.bars) {
      for (const value of [bar.x, bar.y, bar.w, bar.h]) {
        assert.ok(Number.isFinite(value), `bar coordinate ${value} must be finite`)
      }
    }
    for (const point of geometry.line) {
      for (const value of [point.x, point.y]) assert.ok(Number.isFinite(value), `line coordinate ${value} must be finite`)
    }
  }
})

test('chart: hitTestDay maps an x to the slot under it', async () => {
  const { layoutChart, hitTestDay } = harness.mods.get('client.chart.js').exports
  const geometry = layoutChart(320, 180, new Array(7).fill({ tokens: 0, calls: 0 }))
  const slotW = (320 - 52 - 52) / 7
  assert.equal(hitTestDay(geometry, 52), 0)
  assert.equal(hitTestDay(geometry, 52 + slotW * 0.5), 0)
  assert.equal(hitTestDay(geometry, 52 + slotW * 3.2), 3)
  assert.equal(hitTestDay(geometry, 268), null) // past the last slot's end
  assert.equal(hitTestDay(geometry, 0), null)
  assert.equal(hitTestDay(geometry, 1000), null)
  for (const bad of [null, undefined, 'x']) assert.equal(hitTestDay(bad, 100), null)
  assert.equal(hitTestDay(geometry, NaN), null)
  assert.equal(hitTestDay(geometry, undefined), null)
})

function recordingCtx() {
  const calls = { clearRect: [], fillRect: [], fillText: [], arcs: [], strokes: 0, fills: 0, moveTo: [], lineTo: [], begins: 0, order: [] }
  const ctx = {
    clearRect: (...args) => { calls.clearRect.push(args); calls.order.push('clearRect') },
    // the trailing elements are the globalAlpha and fillStyle at call
    // time, so weight driven alpha/color assertions ride the same recording
    fillRect: (...args) => { calls.fillRect.push([...args, ctx.globalAlpha, ctx.fillStyle]); calls.order.push('fillRect') },
    fillText: (...args) => { calls.fillText.push(args); calls.order.push('fillText') },
    arc: (...args) => calls.arcs.push([...args, ctx.globalAlpha, ctx.fillStyle]),
    stroke: () => { calls.strokes += 1; calls.order.push('stroke') },
    fill: () => { calls.fills += 1; calls.order.push('fill') },
    beginPath: () => { calls.begins += 1 },
    moveTo: (...args) => calls.moveTo.push(args),
    lineTo: (...args) => calls.lineTo.push(args),
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: '',
  }
  return { ctx, calls }
}

test('chart: drawChart paints band, grid, bars, line, dots and tick labels', async () => {
  const { layoutChart, drawChart } = harness.mods.get('client.chart.js').exports
  const days = new Array(7).fill(null).map((_, index) => ({
    date: `2026-12-${String(index + 9).padStart(2, '0')}`,
    tokens: (index + 1) * 1000,
    calls: index + 1,
    success: index + 1,
    failure: 0,
  }))
  const geometry = layoutChart(320, 180, days)
  const { ctx, calls } = recordingCtx()
  const colors = { bar: '#0af', line: '#333', grid: '#eee', text: '#888', hover: 'rgba(1,1,1,0.1)' }
  drawChart(ctx, geometry, days, {
    hoverIndex: 2,
    hoverBand: { visible: true, position: 2 },
    colors,
    labels: {
      left: (value) => `L${Math.round(value)}`,
      right: (value) => `R${Math.round(value)}`,
      days: days.map((day) => day.date.slice(5)),
    },
  })

  assert.ok(calls.clearRect.length >= 1)
  // 7 days of 1000..7000 tokens + 1..7 calls choose T=4:
  // 5 grid lines (tokens 0/2000/..8000, calls 0/2/..8) + 1 polyline stroke
  assert.equal(geometry.intervals, 4)
  assert.equal(geometry.tokenMax, 8000)
  assert.equal(geometry.callMax, 8)
  assert.equal(calls.strokes, 6)
  // 7 bars + 1 single slot-wide shadow band (drawn after the series)
  assert.equal(calls.fillRect.length - 1, 7) // 1 band + 7 bars
  // the band rides one fractional slot position: x at slot 2, full plot size
  const band = calls.fillRect[7]
  assert.ok(Math.abs(band[0] - (52 + (216 / 7) * 2)) < 1e-9)
  assert.equal(band[1], 12)
  assert.ok(Math.abs(band[2] - 216 / 7) < 1e-9)
  assert.equal(band[3], 144)
  assert.equal(band[4], 1)
  assert.equal(band[5], 'rgba(1,1,1,0.1)')
  // order: bars and dots first, then the band, then the labels
  const bandAt = calls.order.lastIndexOf('fillRect')
  assert.ok(calls.order.lastIndexOf('fill') < bandAt)
  assert.ok(bandAt < calls.order.indexOf('fillText'))
  // paths: 5 grid line starts + 1 line start; 5 grid line ends + 6 line points
  assert.equal(calls.moveTo.length, 6)
  assert.equal(calls.lineTo.length, 11)
  // 7 dots (arcs)
  assert.equal(calls.arcs.length, 7)
  // tick labels: 5 left + 5 right + 7 x labels
  assert.equal(calls.fillText.length, 5 + 5 + 7)
  assert.deepEqual(calls.fillText.slice(0, 10).map((call) => call[0]),
    ['L0', 'R0', 'L2000', 'R2', 'L4000', 'R4', 'L6000', 'R6', 'L8000', 'R8'])
  assert.deepEqual(calls.fillText.slice(10).map((call) => call[0]), days.map((day) => day.date.slice(5)))
})

test('chart: drawChart emphasizes the hovered bar color and enlarges its dot', async () => {
  const { layoutChart, drawChart } = harness.mods.get('client.chart.js').exports
  const days = new Array(7).fill(null).map((_, index) => ({ tokens: index, calls: index }))
  const geometry = layoutChart(320, 180, days)
  const { ctx, calls } = recordingCtx()
  drawChart(ctx, geometry, days, { hoverIndex: 3, colors: {} })
  // no labels supplied: only the shapes are drawn
  assert.equal(calls.fillText.length, 0)
  assert.equal(calls.fillRect.length, 7) // bars only: the band is its own option
  assert.equal(calls.arcs.length, 7)
  // the hovered bar lifts its color; every bar stays fully opaque and the
  // rest keep their exact idle fill (no dimming, no opacity change)
  assert.equal(calls.fillRect[3][5], 'rgb(65, 143, 255)')
  assert.ok(calls.fillRect.every((call) => call[4] === 1))
  assert.deepEqual(calls.fillRect.filter((_, index) => index !== 3).map((call) => call[5]), new Array(6).fill('#3b82f6'))
  assert.deepEqual(calls.arcs.map((arc) => arc[2]), [2.5, 2.5, 2.5, 4, 2.5, 2.5, 2.5])
  // without hover: full alpha everywhere, uniform color and dot size
  const { ctx: ctx2, calls: calls2 } = recordingCtx()
  drawChart(ctx2, geometry, days, { colors: {} })
  assert.equal(calls2.fillRect.length, 7)
  assert.ok(calls2.fillRect.every((call) => call[4] === 1 && call[5] === '#3b82f6'))
  assert.equal(calls2.arcs.length, 7)
  assert.ok(new Set(calls2.arcs.map((arc) => arc[2])).size === 1)
})

test('chart: easeChartDraw is a clamped cubic ease-out over 900ms', async () => {
  const { easeChartDraw, CHART_DRAW_MS } = harness.mods.get('client.chart.js').exports
  assert.equal(CHART_DRAW_MS, 900)
  assert.equal(easeChartDraw(0), 0)
  assert.equal(easeChartDraw(1), 1)
  assert.ok(Math.abs(easeChartDraw(0.5) - 0.875) < 1e-12)
  assert.ok(Math.abs(easeChartDraw(0.25) - 0.578125) < 1e-12)
  let previous = -1
  for (const p of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
    const value = easeChartDraw(p)
    assert.ok(value >= previous, `easeChartDraw must be monotonic at ${p}`)
    assert.ok(value >= 0 && value <= 1, `easeChartDraw stays in [0,1] at ${p}`)
    previous = value
  }
  for (const bad of [NaN, Infinity, -Infinity, '0.5', null, undefined]) {
    assert.equal(easeChartDraw(bad), 0, `non-finite ease input ${String(bad)} reads as 0`)
  }
  assert.equal(easeChartDraw(-1), 0)
  assert.equal(easeChartDraw(2), 1)
})

test('chart: drawChart progress grows bars, sweeps the line and reveals dots', async () => {
  const { layoutChart, drawChart } = harness.mods.get('client.chart.js').exports
  const days = [
    { tokens: 1000, calls: 1 },
    { tokens: 2000, calls: 2 },
    { tokens: 3000, calls: 3 },
    { tokens: 4000, calls: 4 },
  ]
  const geometry = layoutChart(320, 180, days)
  const colors = { bar: '#3b82f6', line: '#333', grid: '#eee', text: '#888', hover: 'rgba(1,1,1,0.1)' }
  const labels = {
    left: (value) => `L${value}`,
    right: (value) => `R${value}`,
    days: ['a', 'b', 'c', 'd'],
  }
  const bottom = geometry.plot.y + geometry.plot.h

  // progress 0: grid lines and labels stay complete; no bars, line or dots
  const zero = recordingCtx()
  drawChart(zero.ctx, geometry, days, { progress: 0, colors, labels })
  assert.equal(zero.calls.fillRect.length, 0, 'no bars at progress 0')
  assert.equal(zero.calls.strokes, 5, 'only the five grid lines stroke at progress 0')
  assert.equal(zero.calls.arcs.length, 0, 'no dots before the sweep reaches them')
  assert.equal(zero.calls.moveTo.length, 5)
  assert.equal(zero.calls.lineTo.length, 5)
  assert.equal(zero.calls.fillText.length, 5 + 5 + 4, 'axis ticks and x labels stay static')

  // progress 0.5: revealX is the middle of the plot, cutting segment 1→2
  const half = recordingCtx()
  drawChart(half.ctx, geometry, days, { progress: 0.5, colors, labels })
  const revealX = geometry.plot.x + geometry.plot.w * 0.5
  assert.equal(revealX, 160)
  assert.equal(half.calls.fillRect.length, 4)
  for (let index = 0; index < 4; index += 1) {
    const bar = geometry.bars[index]
    const rect = half.calls.fillRect[index]
    assert.equal(rect[0], bar.x)
    assert.equal(rect[2], bar.w)
    assert.ok(Math.abs(rect[3] - bar.h * 0.5) < 1e-12, 'bar height scales with progress')
    assert.ok(Math.abs(rect[1] - (bottom - bar.h * 0.5)) < 1e-12, 'bar grows from the baseline')
    assert.ok(Math.abs(rect[1] + rect[3] - bottom) < 1e-12)
  }
  assert.equal(half.calls.strokes, 6, '5 grid lines + the swept polyline')
  assert.equal(half.calls.arcs.length, 2, 'only dots with x <= revealX')
  assert.deepEqual(half.calls.arcs.map((arc) => arc[0]), [geometry.line[0].x, geometry.line[1].x])
  // the polyline starts at point 0, runs to point 1, then interpolates to revealX
  assert.deepEqual(half.calls.moveTo[5], [geometry.line[0].x, geometry.line[0].y])
  const polyLines = half.calls.lineTo.slice(5)
  assert.equal(polyLines.length, 2)
  assert.deepEqual(polyLines[0], [geometry.line[1].x, geometry.line[1].y])
  const p1 = geometry.line[1]
  const p2 = geometry.line[2]
  const ratio = (revealX - p1.x) / (p2.x - p1.x)
  assert.ok(Math.abs(polyLines[1][0] - revealX) < 1e-12)
  assert.ok(Math.abs(polyLines[1][1] - (p1.y + (p2.y - p1.y) * ratio)) < 1e-12)
  // no NaN coordinates anywhere
  for (const call of half.calls.fillRect) {
    for (const value of call.slice(0, 4)) assert.ok(Number.isFinite(value))
  }
  for (const call of half.calls.arcs) {
    for (const value of call.slice(0, 3)) assert.ok(Number.isFinite(value))
  }
  for (const call of half.calls.lineTo) {
    for (const value of call) assert.ok(Number.isFinite(value))
  }

  // hover weights keep working mid-draw: emphasized bar + enlarged revealed dot
  const hovered = recordingCtx()
  drawChart(hovered.ctx, geometry, days, { progress: 0.5, hoverWeights: [1, 0, 0, 0], colors })
  assert.equal(hovered.calls.fillRect[0][5], 'rgb(65, 143, 255)')
  assert.equal(hovered.calls.arcs[0][2], 4)
  assert.equal(hovered.calls.arcs[1][2], 2.5)
})

test('chart: drawChart progress clamps and matches the static draw at progress 1', async () => {
  const { layoutChart, drawChart, hoverWeightTargets } = harness.mods.get('client.chart.js').exports
  const days = new Array(7).fill(null).map((_, index) => ({
    tokens: (index + 1) * 1000,
    calls: index + 1,
  }))
  const geometry = layoutChart(320, 180, days)
  const options = {
    hoverWeights: hoverWeightTargets(days.length, 2),
    hoverBand: { visible: true, position: 1.5 },
    colors: { bar: '#0af', line: '#333', grid: '#eee', text: '#888', hover: 'rgba(1,1,1,0.1)' },
    labels: {
      left: (value) => `L${Math.round(value)}`,
      right: (value) => `R${Math.round(value)}`,
      days: days.map((_, index) => `d${index}`),
    },
  }
  const staticRun = recordingCtx()
  drawChart(staticRun.ctx, geometry, days, options)
  const explicitOne = recordingCtx()
  drawChart(explicitOne.ctx, geometry, days, { ...options, progress: 1 })
  assert.deepEqual(explicitOne.calls, staticRun.calls, 'progress 1 draws exactly the static chart')
  const over = recordingCtx()
  drawChart(over.ctx, geometry, days, { ...options, progress: 5 })
  assert.deepEqual(over.calls, staticRun.calls, 'progress > 1 clamps to 1')
  for (const bad of [undefined, null, NaN, Infinity, -Infinity, '0.5', true]) {
    const run = recordingCtx()
    drawChart(run.ctx, geometry, days, { ...options, progress: bad })
    assert.deepEqual(run.calls, staticRun.calls, `invalid progress ${String(bad)} falls back to 1`)
  }
  const under = recordingCtx()
  drawChart(under.ctx, geometry, days, { ...options, progress: -1 })
  assert.equal(under.calls.fillRect.length, 1, 'progress < 0 clamps to 0: only the hover band remains')
  assert.equal(under.calls.fillRect[0][5], options.colors.hover, 'the hover band is static even at progress 0')
  assert.equal(under.calls.arcs.length, 0)
  assert.equal(under.calls.strokes, 5, 'grid lines remain at progress 0')
  assert.equal(under.calls.fillText.length, 10 + days.length, 'labels remain at progress 0')
  assert.deepEqual(under.calls.fillText, staticRun.calls.fillText, 'tick labels are identical at progress 0')
  // empty geometry never throws, even mid-draw or with invalid progress
  const empty = layoutChart(320, 180, [])
  for (const progress of [0, 0.5, 1, NaN]) {
    const run = recordingCtx()
    assert.doesNotThrow(() => drawChart(run.ctx, empty, [], { progress, colors: {} }))
  }
})

test('chart: hover weight helpers target slots and interpolate continuously', async () => {
  const { hoverWeightTargets, interpolateHoverWeights, easeHover } = harness.mods.get('client.chart.js').exports

  // targets: one hot slot, everything else cold
  assert.deepEqual(hoverWeightTargets(7, 3), [0, 0, 0, 1, 0, 0, 0])
  assert.deepEqual(hoverWeightTargets(3, null), [0, 0, 0])
  for (const bad of [-1, 7, 1.5, NaN, '2', null]) {
    assert.deepEqual(hoverWeightTargets(3, bad), [0, 0, 0])
  }
  assert.deepEqual(hoverWeightTargets(0, 0), [])
  for (const bad of [null, -1, 1.5, '7']) {
    assert.deepEqual(hoverWeightTargets(bad, 0), [])
  }

  // 0→1 and 1→0 ride the same interpolation
  assert.deepEqual(interpolateHoverWeights([0], [1], 0), [0])
  assert.deepEqual(interpolateHoverWeights([0], [1], 1), [1])
  assert.deepEqual(interpolateHoverWeights([1], [0], 0.25), [0.75])
  // A→B crossing: both slots move symmetrically
  assert.deepEqual(interpolateHoverWeights([1, 0], [0, 1], 0.5), [0.5, 0.5])
  // a mid-flight switch continues from the current weights, no jump
  assert.deepEqual(interpolateHoverWeights([0.5], [1], 0.5), [0.75])
  // progress clamps into [0,1]
  assert.deepEqual(interpolateHoverWeights([0], [1], -1), [0])
  assert.deepEqual(interpolateHoverWeights([0], [1], 2), [1])
  // non-finite / out-of-range weights normalize into [0,1]
  assert.deepEqual(interpolateHoverWeights([NaN, 2, -1, 'x'], [1, 0, 0, 1], 1), [1, 0, 0, 1])
  assert.deepEqual(interpolateHoverWeights([NaN, 2], [1, 0], NaN), [0, 1])
  // shorter lists pad with zero
  assert.deepEqual(interpolateHoverWeights([1], [0, 1], 0), [1, 0])

  // the easing is a fast-start ease-out (easeOutCubic): visible from the
  // first frames, smooth settle — no dead 30-40ms at the start
  assert.equal(easeHover(0), 0)
  assert.equal(easeHover(1), 1)
  assert.equal(easeHover(0.5), 0.875)
  assert.ok(easeHover(0.1) > 0.1, 'the first frames already move')
  assert.ok(Math.abs(easeHover(0.25) - 0.578125) < 1e-9)
  assert.ok(easeHover(0.25) < easeHover(0.5) && easeHover(0.5) < easeHover(0.75))
  assert.equal(easeHover(NaN), 0)
  assert.equal(easeHover(-1), 0)
  assert.equal(easeHover(2), 1)

  // the first-frame clock cap: a blocked main thread must not swallow
  // the fade — the first drawn frame runs at most one frame interval
  const { capFirstElapsed, HOVER_FIRST_FRAME_MS } = harness.mods.get('client.chart.js').exports
  assert.equal(HOVER_FIRST_FRAME_MS, 16)
  assert.equal(capFirstElapsed(0), 0)
  assert.equal(capFirstElapsed(5), 5)
  assert.equal(capFirstElapsed(16), 16)
  assert.equal(capFirstElapsed(75), 16) // a 75ms block reads as one frame
  for (const bad of [NaN, Infinity, -3, 'x', null]) {
    assert.equal(capFirstElapsed(bad), 0)
  }

  // the band slide easing: exponentialOut — very fast start, gentle settle
  const { easeBand, emphasizeColor } = harness.mods.get('client.chart.js').exports
  assert.equal(easeBand(0), 0)
  assert.ok(Math.abs(easeBand(0.25) - (1 - Math.pow(2, -2.5))) < 1e-9)
  assert.ok(Math.abs(easeBand(0.5) - (1 - Math.pow(2, -5))) < 1e-9)
  assert.equal(easeBand(1), 1)
  assert.ok(easeBand(0.25) < easeBand(0.5) && easeBand(0.5) < easeBand(0.75) && easeBand(0.75) < 1)
  assert.equal(easeBand(-1), 0)
  assert.equal(easeBand(2), 1)
  assert.equal(easeBand(NaN), 0)

  // the bar emphasis color: each channel lifts by 10% of the weight and
  // clamps at 255, the alpha survives
  assert.equal(emphasizeColor('#3b82f6', 1), 'rgb(65, 143, 255)')
  assert.equal(emphasizeColor('#5070dd', 1), 'rgb(88, 123, 243)')
  assert.equal(emphasizeColor('#3b82f6', 0.5), 'rgb(62, 137, 255)')
  assert.equal(emphasizeColor('#3b82f6', 0), '#3b82f6') // weight 0: untouched
  assert.equal(emphasizeColor('#3b82f6', -1), '#3b82f6')
  assert.equal(emphasizeColor('#3b82f6', NaN), '#3b82f6')
  assert.equal(emphasizeColor('#f00', 1), 'rgb(255, 0, 0)')
  assert.equal(emphasizeColor('rgba(80, 112, 221, 0.5)', 1), 'rgba(88, 123, 243, 0.5)')
  assert.equal(emphasizeColor('rgb(80 112 221)', 1), 'rgb(88, 123, 243)')
  assert.equal(emphasizeColor('rgb(300, 0, 0)', 1), 'rgb(255, 0, 0)')
  assert.equal(emphasizeColor('#5070dd80', 1), `rgba(88, 123, 243, ${0x80 / 255})`)
  assert.equal(emphasizeColor('not-a-color', 1), 'not-a-color')
  assert.equal(emphasizeColor('', 1), '')
  assert.equal(emphasizeColor(null, 1), null)

  // CSS color-mix (the real theme token's bar color): weights lift the
  // mixed base — the actual `color-mix(in srgb, #4f8cff 55%, #ffffff)`
  // mixes to rgb(158, 192, 255) before the lift
  const mixToken = 'color-mix(in srgb, #4f8cff 55%, #ffffff)'
  assert.equal(emphasizeColor(mixToken, 0), mixToken) // weight 0: untouched
  assert.equal(emphasizeColor(mixToken, 0.25), 'rgb(162, 197, 255)')
  assert.equal(emphasizeColor(mixToken, 0.5), 'rgb(166, 202, 255)')
  assert.equal(emphasizeColor(mixToken, 1), 'rgb(174, 211, 255)')
  // default percentages: 50/50
  assert.equal(emphasizeColor('color-mix(in srgb, #000000, #ffffff)', 0.5), 'rgb(134, 134, 134)')
  // one percentage: the other side completes to 100
  assert.equal(emphasizeColor('color-mix(in srgb, #ff0000 30%, #0000ff)', 1), 'rgb(85, 0, 197)')
  // sum > 100 normalizes the two weights
  assert.equal(emphasizeColor('color-mix(in srgb, #ff0000 70%, #0000ff 70%)', 1), 'rgb(141, 0, 141)')
  // sum < 100 scales the result alpha by the missing share (CSS spec)
  assert.equal(emphasizeColor('color-mix(in srgb, #ff0000 50%, #0000ff 25%)', 1), 'rgba(187, 0, 94, 0.5625)')
  // alpha survives the mix: rgba() sides and alpha-carrying hex. Mixing
  // two whites keeps white (premultiplied interpolation) while the alpha
  // averages — the CSS-correct result, not a grey
  assert.equal(emphasizeColor('color-mix(in srgb, rgba(255, 0, 0, 0.5), #0000ff)', 0.5), 'rgba(89, 0, 179, 0.75)')
  assert.equal(emphasizeColor('color-mix(in srgb, #ffffff14, #ffffff)', 1), `rgba(255, 255, 255, ${(0x14 / 255) * 0.5 + 0.5})`)
  // nested color-mix sides resolve recursively
  assert.equal(emphasizeColor('color-mix(in srgb, color-mix(in srgb, #ff0000, #0000ff), #ffffff)', 1), 'rgb(211, 141, 211)')
  // a few cheap named colors work too
  assert.equal(emphasizeColor('color-mix(in srgb, white, black)', 1), 'rgb(141, 141, 141)')
  assert.equal(emphasizeColor('white', 1), 'rgb(255, 255, 255)')
  assert.equal(emphasizeColor('transparent', 1), 'rgba(0, 0, 0, 0)')
  // unsupported color spaces, wrong arity, out-of-range/invalid parts all
  // fall back to the original string (no lift, no throw)
  for (const bad of [
    'color-mix(in oklch, #ffffff, #000000)',
    'color-mix(in srgb, #ffffff)',
    'color-mix(in srgb, #ffffff, #000000, #00ff00)',
    'color-mix(in srgb, #ffffff 120%, #000000)',
    'color-mix(in srgb, bogus, #000000)',
  ]) {
    assert.equal(emphasizeColor(bad, 1), bad)
  }
})

test('chart: drawChart renders hoverWeights and one sliding hoverBand', async () => {
  const { layoutChart, drawChart, hoverWeightTargets } = harness.mods.get('client.chart.js').exports
  const days = new Array(7).fill(null).map((_, index) => ({ tokens: index, calls: index }))
  const geometry = layoutChart(320, 180, days)
  const slotW = 216 / 7

  // full weight at slot 3: only that bar's color lifts — every bar stays
  // fully opaque, the others keep their exact idle fill, and the hovered
  // dot grows to 4 (no dimming, no band without the hoverBand option)
  const full = recordingCtx()
  drawChart(full.ctx, geometry, days, { hoverWeights: hoverWeightTargets(7, 3), colors: {} })
  assert.equal(full.calls.fillRect.length, 7) // bars only
  assert.ok(full.calls.fillRect.every((call) => call[4] === 1))
  assert.equal(full.calls.fillRect[3][5], 'rgb(65, 143, 255)')
  assert.deepEqual(full.calls.fillRect.filter((_, index) => index !== 3).map((call) => call[5]), new Array(6).fill('#3b82f6'))
  assert.deepEqual(full.calls.arcs.map((arc) => arc[2]), [2.5, 2.5, 2.5, 4, 2.5, 2.5, 2.5])

  // partial weight: the hovered bar rides emphasizeColor mid-way, the
  // rest stay untouched
  const partial = recordingCtx()
  drawChart(partial.ctx, geometry, days, { hoverWeights: [0.5, 0, 0, 0, 0, 0, 0], colors: {} })
  assert.equal(partial.calls.fillRect[0][5], 'rgb(62, 137, 255)')
  assert.deepEqual(partial.calls.fillRect.slice(1).map((call) => call[5]), new Array(6).fill('#3b82f6'))
  assert.deepEqual(partial.calls.arcs.map((arc) => arc[2]), [3.25, 2.5, 2.5, 2.5, 2.5, 2.5, 2.5])

  // the hover band: ONE slot-wide band over the series, riding a
  // fractional slot position
  const band = recordingCtx()
  drawChart(band.ctx, geometry, days, {
    hoverWeights: hoverWeightTargets(7, 2),
    hoverBand: { visible: true, position: 2 },
    colors: { hover: 'rgba(9,9,9,0.5)' },
  })
  assert.equal(band.calls.fillRect.length, 8) // 7 bars + 1 band
  const bandRect = band.calls.fillRect[7]
  assert.ok(Math.abs(bandRect[0] - (52 + slotW * 2)) < 1e-9)
  assert.equal(bandRect[1], 12)
  assert.ok(Math.abs(bandRect[2] - slotW) < 1e-9)
  assert.equal(bandRect[3], 144)
  assert.equal(bandRect[4], 1)
  assert.equal(bandRect[5], 'rgba(9,9,9,0.5)')
  assert.ok(band.calls.order.lastIndexOf('fill') < band.calls.order.lastIndexOf('fillRect'))

  // fractional positions slide across the slots; out-of-range clamps
  const cases = [[3.25, 52 + slotW * 3.25], [6, 52 + slotW * 6], [10, 52 + slotW * 6], [-2, 52], [NaN, 52]]
  for (const [position, x] of cases) {
    const frame = recordingCtx()
    drawChart(frame.ctx, geometry, days, { hoverBand: { visible: true, position }, colors: {} })
    assert.equal(frame.calls.fillRect.length, 8)
    assert.ok(Math.abs(frame.calls.fillRect[7][0] - x) < 1e-9, `band x for position ${position}`)
    assert.equal(frame.calls.fillRect[7][4], 1)
  }

  // an invisible or absent band draws nothing
  const hidden = recordingCtx()
  drawChart(hidden.ctx, geometry, days, { hoverBand: { visible: false, position: 2 }, colors: {} })
  assert.equal(hidden.calls.fillRect.length, 7)
  const none = recordingCtx()
  drawChart(none.ctx, geometry, days, { colors: {} })
  assert.equal(none.calls.fillRect.length, 7)
})


test('chart: colors resolve from theme tokens with per-token fallbacks', async () => {
  const { resolveChartColors, COLOR_TOKENS } = harness.mods.get('client.chart.js').exports
  assert.equal(COLOR_TOKENS.bar, '--dsw-alias-state-business-primary')
  assert.equal(COLOR_TOKENS.line, '--dsw-alias-label-primary')
  assert.equal(COLOR_TOKENS.grid, '--dsw-alias-border-l2')
  assert.equal(COLOR_TOKENS.text, '--dsw-alias-label-tertiary')
  const colors = resolveChartColors((name) => {
    if (name === '--dsw-alias-state-business-primary') return ' #3b82f6 '
    if (name === '--dsw-alias-label-primary') return '#8a8f98'
    return ''
  })
  assert.equal(colors.bar, '#3b82f6')
  assert.equal(colors.line, '#8a8f98')
  assert.ok(colors.grid && colors.text && colors.hover, 'the rest have fallbacks')
  const failing = resolveChartColors(() => { throw new Error('boom') })
  for (const key of Object.keys(COLOR_TOKENS)) assert.ok(failing[key], `${key} still has a fallback`)
})

test('modal: chartXLabels marks only the last day when it is the snapshot date', async () => {
  const { chartXLabels } = harness.mods.get('client.modal.js').exports
  const t = modalT()
  const format = harness.mods.get('client.format.js').exports
  const days = WEEK_DAYS
  // the window ends on the snapshot's date: that label reads「今天」
  assert.deepEqual(chartXLabels(days, '2026-12-15', t, format), [
    '12-09', '12-10', '12-11', '12-12', '12-13', '12-14', '今天',
  ])
  // the snapshot date outside the window (e.g. just past midnight): plain labels
  assert.deepEqual(chartXLabels(days, '2026-12-16', t, format), [
    '12-09', '12-10', '12-11', '12-12', '12-13', '12-14', '12-15',
  ])
  assert.deepEqual(chartXLabels(days, null, t, format), [
    '12-09', '12-10', '12-11', '12-12', '12-13', '12-14', '12-15',
  ])
  for (const bad of [null, undefined, 'x', 42]) {
    assert.deepEqual(chartXLabels(bad, '2026-12-15', t, format), [])
  }
})

test('modal: bandNext drives the shadow band with slot memory and no same-slot restarts', async () => {
  const { bandNext } = harness.mods.get('client.modal.js').exports
  const band = (state) => ({ visible: false, target: null, position: null, slide: false, from: null, to: null, ...state })

  // first entry: appear right at the hovered slot, no slide
  let next = bandNext(band({}), 2)
  assert.equal(next.changed, true)
  assert.deepEqual([next.visible, next.target, next.position, next.slide], [true, 2, 2, false])

  // same slot while idle: nothing changes at all
  next = bandNext(band({ visible: true, target: 2, position: 2 }), 2)
  assert.equal(next.changed, false)

  // mid-slide: a move inside the target slot leaves everything untouched
  // (even the in-flight fractional position), a move to another slot
  // continues the slide from the live position instead of restarting
  const sliding = band({ visible: true, target: 2, position: 1.5, slide: true, from: 1, to: 2 })
  next = bandNext(sliding, 2)
  assert.equal(next.changed, false)
  next = bandNext(sliding, 3)
  assert.equal(next.changed, true)
  assert.deepEqual([next.visible, next.target, next.slide], [true, 3, true])
  assert.equal(next.from, 1.5) // from the live fractional position
  assert.equal(next.to, 3)
  assert.equal(next.position, 1.5)

  // leaving hides instantly but keeps the last (fractional) position as
  // the slide origin; leaving while already hidden is a no-op
  next = bandNext(sliding, null)
  assert.equal(next.changed, true)
  assert.deepEqual([next.visible, next.target, next.slide, next.from, next.to], [false, null, false, null, null])
  assert.equal(next.position, 1.5)
  next = bandNext(band({ visible: false, target: null, position: 1.5 }), null)
  assert.equal(next.changed, false)

  // re-entering: slide from the remembered position to the new slot; the
  // same slot reappears in place without sliding
  next = bandNext(band({ visible: false, target: null, position: 1.5 }), 3)
  assert.equal(next.changed, true)
  assert.deepEqual([next.visible, next.target, next.slide, next.from, next.to], [true, 3, true, 1.5, 3])
  assert.equal(next.position, 1.5)
  next = bandNext(band({ visible: false, target: null, position: 2 }), 2)
  assert.equal(next.changed, true)
  assert.deepEqual([next.visible, next.target, next.position, next.slide], [true, 2, 2, false])

  // garbage input: a null band reads as hidden/idle
  next = bandNext(null, 1)
  assert.equal(next.changed, true)
  assert.deepEqual([next.visible, next.target, next.position, next.slide], [true, 1, 1, false])
  next = bandNext(null, null)
  assert.equal(next.changed, false)
})

test('modal: tooltipPlacement follows the pointer, flips sides and clamps inside the container', async () => {
  const modalExports = harness.mods.get('client.modal.js').exports
  const { tooltipPlacement } = modalExports
  assert.equal(modalExports.TOOLTIP_GAP, 12)

  // fits on the right: the card's left edge is the pointer + the gap, and
  // the card sits ABOVE the pointer with its bottom edge `gap` px above it
  // (y=150 → top = 150 - 110 - 12 = 28)
  assert.deepEqual(tooltipPlacement(100, 150, 150, 110, 320, 180), { side: 'right', left: 112, top: 28 })
  // exactly at the container's right edge still counts as fitting
  assert.deepEqual(tooltipPlacement(158, 150, 150, 110, 320, 180), { side: 'right', left: 170, top: 28 })
  // one pixel further: the card flips to the pointer's left (clamped at
  // the container edge here)
  assert.deepEqual(tooltipPlacement(159, 150, 150, 110, 320, 180), { side: 'left', left: 0, top: 28 })
  // flipping with room to spare keeps the gap on the left
  assert.deepEqual(tooltipPlacement(250, 150, 150, 110, 320, 180), { side: 'left', left: 88, top: 28 })

  // vertical follow: the bottom edge rides gap px above the pointer and
  // never flips below it — a pointer too close to the top pins the card
  // to the container's top edge (y=90 → 90-122 < 0 → 0)
  assert.deepEqual(tooltipPlacement(100, 5, 150, 110, 320, 180), { side: 'right', left: 112, top: 0 })
  assert.deepEqual(tooltipPlacement(100, 175, 150, 110, 320, 180), { side: 'right', left: 112, top: 53 })
  // exact geometry without clamping: bottom edge = pointer - gap
  assert.deepEqual(tooltipPlacement(100, 300, 150, 110, 320, 400), { side: 'right', left: 112, top: 178 })
  // the bottom clamp still bounds the card inside the container
  assert.deepEqual(tooltipPlacement(100, 200, 150, 110, 320, 180), { side: 'right', left: 112, top: 70 })
  // a pointer x left of the container just follows the normal clamp
  assert.deepEqual(tooltipPlacement(-5, 150, 150, 110, 320, 180), { side: 'right', left: 7, top: 28 })

  // a container narrower than the card clamps both sides to 0
  assert.deepEqual(tooltipPlacement(50, 150, 150, 110, 100, 180), { side: 'left', left: 0, top: 28 })
  // a container shorter than the card clamps the top to 0
  assert.deepEqual(tooltipPlacement(100, 30, 150, 110, 320, 60), { side: 'right', left: 112, top: 0 })

  // an unmeasurable card rides the conservative fallback size (150×110)
  assert.deepEqual(tooltipPlacement(100, 250, null, null, 320, 180), { side: 'right', left: 112, top: 70 })
  assert.deepEqual(tooltipPlacement(100, 250, 150, NaN, 320, 180), { side: 'right', left: 112, top: 70 })

  // a pointer without a usable x gives nothing to anchor the card to
  for (const badX of [null, undefined, NaN, Infinity, -Infinity, '100']) {
    assert.equal(tooltipPlacement(badX, 90, 150, 110, 320, 180), null)
  }
  // a pointer without a usable y degrades to vertical centering
  assert.deepEqual(tooltipPlacement(100, NaN, 150, 110, 320, 180), { side: 'right', left: 112, top: 35 })
  // an unmeasurable container gives no placement either
  for (const badContainer of [null, undefined, 0, -320, NaN, '320']) {
    assert.equal(tooltipPlacement(100, 90, 150, 110, badContainer, 180), null)
  }
  assert.equal(tooltipPlacement(100, 90, 150, 110, 320, NaN), null)

  // fractional inputs round to whole CSS pixels
  assert.deepEqual(tooltipPlacement(100.4, 190.4, 150, 110, 320, 180), { side: 'right', left: 112, top: 68 })
  // the gap is customizable; zero keeps the card flush against the pointer
  assert.deepEqual(tooltipPlacement(100, 250, 150, 110, 320, 180, 0), { side: 'right', left: 100, top: 70 })
  // a bad gap (negative/non-finite) falls back to the default 12
  assert.deepEqual(tooltipPlacement(100, 250, 150, 110, 320, 180, -5), { side: 'right', left: 112, top: 70 })

  // A negative minTop (the visible dialog's top edge relative to the
  // chart) raises the vertical floor: the card may rise past the chart
  // container into the dialog's summary/legend area. Real measurements:
  // chart 560×180, card 125×106, gap 12, pointer (200, 28) → left 212,
  // top = 28 - 106 - 12 = -90, above the chart but inside the dialog
  assert.deepEqual(tooltipPlacement(200, 28, 125, 106, 560, 180, 12, -90), { side: 'right', left: 212, top: -90 })
  // a top below the floor clamps to the dialog edge, not the chart top
  assert.deepEqual(tooltipPlacement(200, 28, 125, 106, 560, 180, 12, -40), { side: 'right', left: 212, top: -40 })
  // the horizontal flip composes with the raised floor
  assert.deepEqual(tooltipPlacement(500, 28, 125, 106, 560, 180, 12, -90), { side: 'left', left: 363, top: -90 })
  // minTop=0 keeps the chart-clamped behaviour (the virtual-test default)
  assert.deepEqual(tooltipPlacement(100, 150, 150, 110, 320, 180, 12, 0), { side: 'right', left: 112, top: 28 })
  // a positive/NaN/non-numeric minTop is ignored (falls back to 0)
  for (const badFloor of [50, NaN, Infinity, 'x', null]) {
    assert.deepEqual(tooltipPlacement(100, 150, 150, 110, 320, 180, 12, badFloor), { side: 'right', left: 112, top: 28 })
  }
  // the vertical-centering degrade rides the same floor
  assert.deepEqual(tooltipPlacement(100, NaN, 150, 110, 320, 180, 12, -30), { side: 'right', left: 112, top: 35 })
})

test('modal: tooltipMinTop reads the visible dialog top above the chart, 0 without layout', async () => {
  const { tooltipMinTop } = harness.mods.get('client.modal.js').exports
  const rect = (top) => ({ getBoundingClientRect: () => ({ top }) })
  // dialog top + border (clientTop) + 4px safety margin above the chart
  // top: a negative floor letting the card rise into the dialog area
  assert.equal(tooltipMinTop(rect(200), { ...rect(50), clientTop: 1 }), -145)
  // no border: the dialog top + 4px margin alone
  assert.equal(tooltipMinTop(rect(200), rect(50)), -146)
  // a dialog at or below the chart never lowers the floor past 0
  assert.equal(tooltipMinTop(rect(200), rect(200)), 0)
  assert.equal(tooltipMinTop(rect(200), rect(300)), 0)
  // without real layout (tests, closed dialog) the floor stays 0
  assert.equal(tooltipMinTop(null, rect(50)), 0)
  assert.equal(tooltipMinTop(rect(200), null), 0)
  assert.equal(tooltipMinTop({}, rect(50)), 0)
  assert.equal(tooltipMinTop(rect(200), {}), 0)
  // a rect that throws or lacks a usable top degrades to 0
  assert.equal(tooltipMinTop({ getBoundingClientRect: () => { throw new Error('boom') } }, rect(50)), 0)
  assert.equal(tooltipMinTop(rect(200), { getBoundingClientRect: () => ({}) }), 0)
})
