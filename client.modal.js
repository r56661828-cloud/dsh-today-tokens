/**
 * The dashboard modal of the today-tokens bundle, mounted on the host's
 * `shell.overlay` slot: a themed overlay with one centered dialog card —
 * today's token hero, a canvas success-rate gauge ring, the day's three
 * call counters, and the counting-scope footnote.
 *
 * Everything here rides theme tokens and the shared stores; the chunk owns
 * the dialog lifecycle (Esc stack guard, focus trap and restore, observers)
 * and renders nothing while closed.
 *
 * Chunk `client.modal.js`.
 * @module dsh-today-tokens/client.modal
 */

window.__ModuleLoader__.load({
  id: 'dsh-today-tokens',
  chunk: 'client.modal.js',
  factory() {
    /** Size of the gauge canvas in CSS pixels (matches the CSS rule). */
    const GAUGE_SIZE = 132

    /**
     * Whether an element is a focusable dialog control.
     * @param node - element.
     */
    function isFocusable(node) {
      return node && typeof node.matches === 'function' && node.matches(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
    }

    /**
     * Wire the dialog lifecycle: Esc closes only when this dialog is the
     * topmost open one (a host modal or another plugin's overlay above
     * keeps theirs), Tab cycles inside, focus lands on the close button and
     * returns to `[data-dtt-trigger]` on close. Redraw observers for the
     * gauge (container resize + theme attribute changes) come back the
     * same way.
     * @param deps - `dialog` (the dialog element), `canvas` (the gauge
     *   canvas), `draw` (redraw callback), `onEscape` (close request),
     *   `doc` (document).
     * @returns a cleanup function.
     */
    function wireDialogLifecycle({ dialog, canvas, draw, onEscape, doc }) {
      if (!doc || typeof doc.addEventListener !== 'function') return () => {}

      const focusables = () => {
        if (!dialog || typeof dialog.querySelectorAll !== 'function') return []
        return [...dialog.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      }

      const onKeyDown = (event) => {
        // stack guard: only the topmost modal dialog owns Esc and Tab
        if (typeof doc.querySelectorAll === 'function') {
          const stack = doc.querySelectorAll('[role="dialog"][aria-modal="true"]')
          const topmost = stack.length > 0 ? stack[stack.length - 1] : null
          if (topmost !== null && topmost !== dialog) return
        }
        if (event && typeof event.preventDefault === 'function' && event.defaultPrevented) return
        if (event && event.key === 'Escape') {
          if (event.preventDefault) event.preventDefault()
          onEscape()
          return
        }
        if (event && (event.key === 'Tab' || event.keyCode === 9)) {
          const items = focusables()
          if (items.length === 0) return
          const first = items[0]
          const last = items[items.length - 1]
          const active = doc.activeElement
          if (event.shiftKey && (active === first || !dialog.contains(active))) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && active === last) {
            event.preventDefault()
            first.focus()
          } else if (!dialog.contains(active)) {
            event.preventDefault()
            first.focus()
          }
        }
      }

      doc.addEventListener('keydown', onKeyDown, true)

      // the close button is the natural first focus target
      const initial = dialog && typeof dialog.querySelector === 'function'
        ? dialog.querySelector('[data-dtt-close]')
        : null
      if (initial && typeof initial.focus === 'function') initial.focus()
      else if (dialog && typeof dialog.focus === 'function') dialog.focus()

      // the open redraw: one synchronous paint, observers keep it fresh
      if (typeof draw === 'function') draw()

      const cleanups = [() => doc.removeEventListener('keydown', onKeyDown, true)]

      // redraws: container resize and theme changes, when the browser has them
      if (typeof ResizeObserver === 'function' && canvas && typeof canvas.addEventListener === 'function') {
        const resize = new ResizeObserver(() => draw())
        resize.observe(canvas)
        cleanups.push(() => {
          try {
            resize.disconnect()
          } catch { /* the observer is already gone */ }
        })
      }
      if (typeof MutationObserver === 'function' && doc.documentElement) {
        const themeWatch = new MutationObserver(() => draw())
        themeWatch.observe(doc.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
        if (doc.body) themeWatch.observe(doc.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
        cleanups.push(() => {
          try {
            themeWatch.disconnect()
          } catch { /* the observer is already gone */ }
        })
      }

      return () => {
        for (const cleanup of cleanups.splice(0)) {
          try {
            cleanup()
          } catch { /* cleanup is best effort */ }
        }
        // hand the focus back to the sidebar row that opened the dashboard
        const trigger = typeof doc.querySelector === 'function' ? doc.querySelector('[data-dtt-trigger]') : null
        if (trigger && typeof trigger.focus === 'function') {
          try {
            trigger.focus()
          } catch { /* the row is gone; nothing to restore */ }
        }
      }
    }

    /**
     * Read the gauge theme colors through a computed-style probe.
     * @param doc - document.
     * @param gauge - the `client.gauge.js` exports.
     * @returns `{ success, error, track, text }`.
     */
    function themeColors(doc, gauge) {
      try {
        const probe = doc.createElement('div')
        probe.style.display = 'none'
        ;(doc.body || doc.documentElement).appendChild(probe)
        const styles = doc.defaultView ? doc.defaultView.getComputedStyle(probe) : null
        const colors = gauge.resolveGaugeColors((name) => (styles ? styles.getPropertyValue(name) : ''))
        ;(doc.body || doc.documentElement).removeChild(probe)
        return colors
      } catch {
        return gauge.resolveGaugeColors(null)
      }
    }

    /**
     * Build the modal component against the shared stores.
     * @param deps - `React`, `store` (data), `openStore` (open state),
     *   `format`, `css`, `t`, `gauge` (the client.gauge.js exports).
     * @returns the modal component.
     */
    function createModalComponent(deps) {
      const R = deps.React
      const h = R.createElement
      const store = deps.store
      const openStore = deps.openStore
      const format = deps.format
      const css = deps.css
      const t = deps.t
      const gauge = deps.gauge

      return function TodayTokensModal() {
        const open = R.useSyncExternalStore(openStore.subscribe, openStore.getSnapshot)
        const snapshot = R.useSyncExternalStore(store.subscribe, store.getSnapshot)
        const dialogRef = R.useRef(null)
        const canvasRef = R.useRef(null)
        const drawRef = R.useRef(null)
        const titleId = 'dtt-modal-title'

        const ready = snapshot !== null && typeof snapshot === 'object' && snapshot.status === 'ready'
          && typeof snapshot.tokens === 'number' && Number.isFinite(snapshot.tokens)
        const totals = ready
          ? {
            tokens: snapshot.tokens,
            calls: snapshot.calls,
            success: snapshot.success,
            failure: snapshot.failure,
          }
          : null
        const rate = ready ? gauge.successRate(totals.success, totals.failure) : null
        const rateText = rate === null ? '—' : `${Number((rate * 100).toFixed(1))}%`
        const clock = ready && typeof snapshot.updatedAt === 'number' && Number.isFinite(snapshot.updatedAt)
          ? format.formatClock(snapshot.updatedAt)
          : '—'

        const draw = () => {
          const canvas = canvasRef.current
          if (!open || !canvas || !canvas.getContext) return
          const doc = typeof document !== 'undefined' ? document : null
          if (!doc) return
          const colors = themeColors(doc, gauge)
          const ratio = (typeof canvas.clientWidth === 'number' && canvas.clientWidth > 0 ? canvas.clientWidth : GAUGE_SIZE) / GAUGE_SIZE
          const size = GAUGE_SIZE * (Number.isFinite(ratio) && ratio > 0 ? ratio : 1)
          const dpr = doc.defaultView && Number.isFinite(doc.defaultView.devicePixelRatio) ? doc.defaultView.devicePixelRatio : 1
          canvas.width = size * dpr
          canvas.height = size * dpr
          const ctx = canvas.getContext('2d')
          if (!ctx) return
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          gauge.drawGauge(ctx, size, rate, colors)
        }

        // Keep the newest draw closure reachable for the observers without
        // re-wiring them on every render.
        R.useEffect(() => {
          drawRef.current = draw
        })

        // Dialog lifecycle: focus, Esc/Tab, redraw observers — mounted once
        // per open/close cycle, never on polling re-renders. The wire-up
        // paints the gauge once on open; the effect below redraws on data.
        R.useEffect(() => {
          if (!open) return undefined
          const doc = typeof document !== 'undefined' ? document : null
          if (!doc) return undefined
          return wireDialogLifecycle({
            dialog: dialogRef.current,
            canvas: canvasRef.current,
            draw: () => {
              if (drawRef.current) drawRef.current()
            },
            onEscape: () => openStore.close(),
            doc,
          })
        }, [open])

        // Redraw when the data behind the ring changes (or on open).
        R.useEffect(() => {
          if (!open) return undefined
          if (drawRef.current) drawRef.current()
          return undefined
        }, [open, rate])

        // the whole surface is inert while closed — not even a wrapper
        if (!open) return null

        const close = () => openStore.close()

        const hero = h('div', { className: 'dtt-hero dtt-rise dtt-d1' },
          h('div', { className: 'dtt-section-label' }, t('sectionTokens')),
          h('div', { className: 'dtt-hero-num' }, ready ? format.formatCompact(totals.tokens) : '—'),
          h('div', { className: 'dtt-hero-exact' },
            ready ? `${format.formatExact(totals.tokens)} ${t('tokensUnit')}` : `— ${t('tokensUnit')}`,
          ),
        )

        const gaugeBlock = h('div', { className: 'dtt-gauge dtt-rise dtt-d2' },
          h('canvas', {
            className: 'dtt-gauge-canvas',
            width: GAUGE_SIZE,
            height: GAUGE_SIZE,
            'aria-hidden': 'true',
            ref: canvasRef,
          }),
          // the percentage is real DOM text so screen readers get it; the
          //「成功率」label right below completes the reading
          h('div', { className: 'dtt-gauge-center' }, rateText),
          h('div', { className: 'dtt-gauge-label' }, t('successRate')),
        )

        const metric = (label, value, failure) => h('div', {
          className: 'dtt-metric' + (failure ? ' dtt-metric-failure' : ''),
        },
        h('span', { className: 'dtt-metric-label' }, label),
        h('strong', { className: 'dtt-metric-value' }, failure ? `× ${value}` : value),
        )
        const metrics = h('div', { className: 'dtt-metrics dtt-rise dtt-d3' },
          metric(t('totalCalls'), ready ? format.formatExact(totals.calls) : '—'),
          metric(t('successLabel'), ready ? format.formatExact(totals.success) : '—'),
          metric(t('failureLabel'), ready ? format.formatExact(totals.failure) : '—', true),
        )
        // the counters ride under their own section label, always a sibling
        // of the main area — never inside it
        const callsSection = h('div', { className: 'dtt-calls-section' },
          h('div', { className: 'dtt-section-label' }, t('sectionCalls')),
          metrics,
        )

        const meta = h('div', { className: 'dtt-meta dtt-rise dtt-d5' },
          ready && snapshot.stale ? h('span', { className: 'dtt-stale' }, t('stale')) : null,
          h('span', { className: 'dtt-updated' }, ready ? t('updatedAt', { time: clock }) : '—'),
        )

        return h('div', {
          className: 'dtt-overlay',
          onClick: (event) => {
            if (event && event.target === event.currentTarget) close() // only the backdrop itself
          },
        },
        h('div', {
          className: 'dtt-dialog dtt-rise dtt-d0',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          tabIndex: -1,
          ref: dialogRef,
        },
        h('header', { className: 'dtt-modal-head' },
          h('div', { className: 'dtt-modal-heading' },
            h('div', { className: 'dtt-eyebrow' }, t('eyebrow', { d: ready && snapshot.date ? snapshot.date : '—' })),
            h('h2', { id: titleId, className: 'dtt-modal-title' }, t('modalTitle')),
          ),
          h('button', {
            type: 'button',
            className: 'dtt-close',
            'aria-label': t('close'),
            'data-dtt-close': '',
            onClick: close,
          },
          // The shell's close-outline artwork, inlined: same geometry as the
          // host's `IconCloseOutlineRegular` (16×16, currentColor strokes)
          // without a require of the primitives package.
          h('svg', {
            className: 'dtt-close-icon',
            viewBox: '0 0 16 16',
            width: 16,
            height: 16,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1,
            strokeLinecap: 'round',
            'aria-hidden': 'true',
            focusable: 'false',
            'data-icon': 'dsw-icon-close-outline-regular',
          },
          h('path', { d: 'M2.5 2.5L13.5 13.5', vectorEffect: 'non-scaling-stroke' }),
          h('path', { d: 'M13.5 2.5L2.5 13.5', vectorEffect: 'non-scaling-stroke' }),
          ),
          ),
        ),
        ready
          ? h('div', { className: 'dtt-modal-main' }, hero, gaugeBlock)
          : h('div', { className: 'dtt-modal-main' },
            h('div', { className: 'dtt-section-label' }, t('sectionTokens')),
            h('div', { className: 'dtt-empty' }, t('noData'))),
        callsSection,
        h('footer', { className: 'dtt-modal-foot' },
          h('p', { className: 'dtt-scope' }, t('scope')),
          meta,
        ),
        ),
        )
      }
    }

    return { createModalComponent, wireDialogLifecycle, GAUGE_SIZE }
  },
})
