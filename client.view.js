/**
 * The React component of the sidebar row.
 *
 * A real `<button>` styled like the shell's menu items: wide sidebar shows
 * a 16×16 inline outline icon and the agreed text
 * `今日 1.23M tokens · 1,234 次请求`; the collapsed 56px rail keeps only the
 * token value + M, centered in the 36px cell. Clicking toggles the dashboard
 * modal on the `shell.overlay` slot (`aria-haspopup`/`aria-expanded` ride
 * along). The exact values are the row's title and aria-label in both
 * states.
 *
 * Chunk `client.view.js`.
 * @module dsh-today-tokens/client.view
 */

window.__ModuleLoader__.load({
  id: 'dsh-today-tokens',
  chunk: 'client.view.js',
  factory(require) {
    // The entry publishes the shared React instance before loading chunks;
    // without it the factory falls back to the module table's react.
    const env = typeof window !== 'undefined' ? window.__DSH_TT_ENV__ : undefined
    const React = env ? env.React : require('react')

    const PLACEHOLDER = '—'

    /**
     * Build the sidebar row component against one store and one `t`.
     * @param deps - `React`, `store`, `format`, `css`, `t` (fallback when
     *   the shell does not pass its own).
     * @returns the row component.
     */
    function createComponent(deps) {
      const R = deps.React
      const h = R.createElement
      const store = deps.store
      const format = deps.format
      const css = deps.css
      const fallbackT = deps.t

      // A coin stack: three outline coins seen from the side, drawn in
      // currentColor at the sidebar's outline weight. Built once — the icon
      // is static and every row render reuses the same element.
      const icon = h('svg', {
        className: 'dtt-icon',
        viewBox: '0 0 16 16',
        width: 16,
        height: 16,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('ellipse', { cx: 8, cy: 4.5, rx: 5.5, ry: 2.5 }),
      h('path', { d: 'M2.5 4.5v7c0 1.38 2.46 2.5 5.5 2.5s5.5-1.12 5.5-2.5v-7' }),
      h('path', { d: 'M2.5 8c0 1.38 2.46 2.5 5.5 2.5s5.5-1.12 5.5-2.5' }),
      )

      return function TodayTokensRow(props) {
        const wide = !props || props.wide !== false
        const t = props && typeof props.t === 'function' ? props.t : fallbackT
        const openStore = deps.openStore || {
          subscribe: () => () => {},
          getSnapshot: () => false,
          toggle: () => {},
        }
        const open = R.useSyncExternalStore(openStore.subscribe, openStore.getSnapshot)
        const snapshot = R.useSyncExternalStore(store.subscribe, store.getSnapshot)

        const ready = snapshot !== null && typeof snapshot === 'object'
          && snapshot.status === 'ready' && typeof snapshot.tokens === 'number'
          && Number.isFinite(snapshot.tokens)
        // The request count rides the same snapshot; a body without it shows 0.
        const calls = ready && typeof snapshot.calls === 'number' && Number.isFinite(snapshot.calls)
          ? snapshot.calls
          : 0
        const value = ready ? (wide ? format.formatCompact(snapshot.tokens) : format.formatMilli(snapshot.tokens)) : PLACEHOLDER
        // The collapsed 56px rail stays token-only: value + M, no request count.
        const text = wide
          ? t('wide', { v: ready ? value : PLACEHOLDER, c: ready ? format.formatExact(calls) : PLACEHOLDER })
          : (ready ? value : PLACEHOLDER)
        const title = ready
          ? t('title', { e: format.formatExact(snapshot.tokens), c: format.formatExact(calls) })
          : PLACEHOLDER

        const children = [h('style', null, css)]
        if (wide) children.push(icon)
        children.push(h('span', { className: 'dtt-value' }, text))

        // A real button opens the dashboard modal: native keyboard support,
        // the shell's hover ring, and a hook for the modal to restore focus.
        return h('button', {
          type: 'button',
          className: 'dtt-root' + (wide ? '' : ' dtt-rail'),
          title,
          'aria-label': title,
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          'data-dtt-trigger': '',
          onClick: () => openStore.toggle(),
        }, ...children)
      }
    }

    return { createComponent, PLACEHOLDER }
  },
})
