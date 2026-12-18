/**
 * The dashboard modal of the today-tokens bundle, mounted on the host's
 * `shell.overlay` slot: a themed overlay with one centered dialog card —
 * while the day's data loads, a spinner placeholder; once ready, the
 * header with its subtitle, four summary cards (today's tokens, requests,
 * success rate and the 7-day token total), and a near-7-days card with two
 * mutually exclusive views (bar/line chart with hover tooltip, or the
 * details table with its 7-day total row).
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
    /**
     * Base chart height in CSS pixels (the actual canvas is measured from
     * layout and scaled by CSS `--dtt-view-height` = this × `--dtt-fit`).
     * 272px is the details card height too: 1 header + 7 day rows + 1
     * total row at 30px each plus the 2px card border at scale 1, so
     * toggling chart/details keeps the dialog height fixed at any scale.
     */
    const CHART_HEIGHT = 272

    /** Default chart width when the canvas has not been measured yet. */
    const CHART_DEFAULT_WIDTH = 320

    /**
     * Lowest scale the adaptive dialog fit may apply. At this floor the
     * dialog stops shrinking and lets its existing `overflow:auto` scroll
     * if the content still overflows the viewport.
     */
    const MIN_FIT_SCALE = 0.8

    /** Reserved viewport height around the dialog, matching its 32px CSS margin. */
    const FIT_VIEWPORT_MARGIN = 32

    /** The week view container's id, the switch button's `aria-controls` target. */
    const WEEK_BODY_ID = 'dtt-week-body'

    /** Conservative fallback width for a tooltip that cannot be measured yet. */
    const TOOLTIP_FALLBACK_WIDTH = 150

    /** Conservative fallback height for a tooltip that cannot be measured yet. */
    const TOOLTIP_FALLBACK_HEIGHT = 120

    /** Gap between the pointer and the tooltip's near edge, in CSS pixels. */
    const TOOLTIP_GAP = 12

    /** Safety margin between the tooltip and the visible dialog top edge. */
    const TOOLTIP_DIALOG_MARGIN = 4

    /**
     * Normalize a caller-supplied minimum scale: finite values in (0, 1]
     * are honored, anything else falls back to the 80% default.
     * @param minScale - requested floor.
     */
    function normalizeMinScale(minScale) {
      if (typeof minScale === 'number' && Number.isFinite(minScale) && minScale > 0 && minScale <= 1) {
        return minScale
      }
      return MIN_FIT_SCALE
    }

    /**
     * The scale that fits `naturalHeight` into `availableHeight`, floored
     * to three decimals for a sub-pixel safety margin and clamped at the
     * minimum scale. Invalid dimensions (or an already-fitting dialog)
     * yield 1 (unchanged).
     * @param naturalHeight - the dialog's unscaled height in CSS pixels.
     * @param availableHeight - usable viewport height in CSS pixels.
     * @param minScale - lower bound, default `MIN_FIT_SCALE`.
     * @returns scale in `[minScale, 1]`, or 1 for invalid input.
     */
    function computeFitScale(naturalHeight, availableHeight, minScale = MIN_FIT_SCALE) {
      if (typeof naturalHeight !== 'number' || !Number.isFinite(naturalHeight) || naturalHeight <= 0) return 1
      if (typeof availableHeight !== 'number' || !Number.isFinite(availableHeight) || availableHeight <= 0) return 1
      if (availableHeight >= naturalHeight) return 1
      const floor = normalizeMinScale(minScale)
      const scaled = Math.floor((availableHeight / naturalHeight) * 1000) / 1000
      return Math.max(floor, scaled)
    }

    /**
     * Fit the open dialog to the current viewport by setting its
     * `--dtt-fit` custom property. Measures the natural height at fit 1,
     * applies the computed scale, then tightens up to twice if fixed 1px
     * borders still leave residual overflow; stops at the minimum scale so
     * the dialog's own scroll takes over. Safe on missing DOM/viewport.
     * @param dialog - the `.dtt-dialog` element.
     * @param view - the window-like object exposing `innerHeight`.
     * @param minScale - lower bound, default `MIN_FIT_SCALE`.
     * @returns the final applied scale (1 when skipped).
     */
    function fitDialogToViewport(dialog, view, minScale = MIN_FIT_SCALE) {
      if (!dialog || typeof dialog !== 'object') return 1
      const style = dialog.style
      if (!style || typeof style !== 'object' || typeof style.setProperty !== 'function') return 1
      if (!view || typeof view !== 'object') return 1
      const innerHeight = view.innerHeight
      if (typeof innerHeight !== 'number' || !Number.isFinite(innerHeight)) return 1
      const available = innerHeight - FIT_VIEWPORT_MARGIN
      if (!(available > 0)) return 1
      const floor = normalizeMinScale(minScale)
      const apply = (value) => {
        try {
          style.setProperty('--dtt-fit', String(value))
          return true
        } catch {
          return false
        }
      }
      // Measure the unscaled natural height every time.
      if (!apply(1)) return 1
      const natural = dialog.scrollHeight
      if (typeof natural !== 'number' || !Number.isFinite(natural) || natural <= 0) return 1
      let scale = computeFitScale(natural, available, floor)
      if (scale !== 1 && !apply(scale)) return 1
      // Fixed 1px borders do not scale, so the proportional estimate can
      // leave a pixel or two of overflow; tighten at most twice and never
      // below the floor.
      if (scale < 1) {
        for (let pass = 0; pass < 2; pass += 1) {
          if (!(scale > floor)) break
          const actual = dialog.scrollHeight
          if (typeof actual !== 'number' || !Number.isFinite(actual) || actual <= 0) break
          if (actual <= available) break
          const next = Math.max(floor, Math.floor((scale * available / actual) * 1000) / 1000)
          if (!(next < scale)) break
          scale = next
          if (!apply(scale)) return 1
        }
      }
      return scale
    }

    /**
     * A tiny external store for one nullable index (the hovered chart day),
     * shaped like the open store so the modal's render can ride
     * `useSyncExternalStore` without local React state.
     * @returns `{ getSnapshot, subscribe, set, reset }`.
     */
    function createIndexStore() {
      const listeners = new Set()
      let index = null
      const emit = () => {
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch (error) {
            console.warn('[dsh-today-tokens] index listener failed', error)
          }
        }
      }
      return {
        getSnapshot: () => index,
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        set(next) {
          const value = typeof next === 'number' && Number.isInteger(next) && next >= 0 ? next : null
          if (value === index) return
          index = value
          emit()
        },
        reset() {
          this.set(null)
        },
      }
    }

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
     * chart canvas (resize + theme attribute
     * changes) come back the same way.
     * @param deps - `dialog` (the dialog element), `canvases` (the canvases
     *   to resize-observe; a single legacy `canvas` also works), `draw`
     *   (redraw callback; receives `true` when the layout must be
     *   re-measured), `onThemeChange` (optional theme-change callback,
     *   defaults to `draw`), `onScroll` (optional scroll callback),
     *   `onEscape` (close request), `doc` (document).
     * @returns a cleanup function.
     */
    function wireDialogLifecycle({ dialog, canvases, canvas, draw, onThemeChange, onScroll, onEscape, doc }) {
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
      if (typeof draw === 'function') draw(true)

      const cleanups = [() => doc.removeEventListener('keydown', onKeyDown, true)]
      if (typeof onScroll === 'function' && typeof doc.addEventListener === 'function') {
        const onDocumentScroll = () => onScroll()
        doc.addEventListener('scroll', onDocumentScroll, true)
        cleanups.push(() => doc.removeEventListener('scroll', onDocumentScroll, true))
      }

      // redraws: every canvas resizes independently and theme changes
      // recolor both, when the browser has the observers. Theme changes can
      // rebuild the caller's color cache before the repaint.
      const watchList = [...(Array.isArray(canvases) ? canvases : []), ...(canvas ? [canvas] : [])]
      if (typeof ResizeObserver === 'function') {
        const resize = new ResizeObserver(() => draw(true))
        for (const watch of watchList) {
          if (watch && typeof watch.addEventListener === 'function') resize.observe(watch)
        }
        cleanups.push(() => {
          try {
            resize.disconnect()
          } catch { /* the observer is already gone */ }
        })
      }
      if (typeof MutationObserver === 'function' && doc.documentElement) {
        const repaintTheme = typeof onThemeChange === 'function' ? onThemeChange : draw
        const themeWatch = new MutationObserver(() => {
          if (typeof repaintTheme === 'function') repaintTheme()
        })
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
     * Read the chart's theme colors through one computed-style probe.
     * @param doc - document.
     * @param chart - the `client.chart.js` exports.
     * @returns `{ chart: {bar,...} }`.
     */
    function themeColors(doc, chart) {
      try {
        const probe = doc.createElement('div')
        probe.style.display = 'none'
        ;(doc.body || doc.documentElement).appendChild(probe)
        const styles = doc.defaultView ? doc.defaultView.getComputedStyle(probe) : null
        const read = (name) => (styles ? styles.getPropertyValue(name) : '')
        const colors = {
          chart: chart ? chart.resolveChartColors(read) : null,
        }
        ;(doc.body || doc.documentElement).removeChild(probe)
        return colors
      } catch {
        return {
          chart: chart ? chart.resolveChartColors(null) : null,
        }
      }
    }

    /**
     * The rendered CSS width of a pointer-event target, for pointer → day
     * mapping without touching layout.
     * @param target - the event's `currentTarget`.
     */
    function targetWidthOf(target) {
      if (!target || typeof target !== 'object') return 0
      if (typeof target.clientWidth === 'number' && Number.isFinite(target.clientWidth) && target.clientWidth > 0) {
        return target.clientWidth
      }
      if (typeof target.getBoundingClientRect === 'function') {
        try {
          const rect = target.getBoundingClientRect()
          if (rect && typeof rect.width === 'number' && Number.isFinite(rect.width) && rect.width > 0) return rect.width
        } catch { /* no layout available */ }
      }
      return 0
    }

    /**
     * The rendered CSS height of a pointer-event target.
     * @param target - the event's `currentTarget`.
     */
    function targetHeightOf(target) {
      if (!target || typeof target !== 'object') return 0
      if (typeof target.clientHeight === 'number' && Number.isFinite(target.clientHeight) && target.clientHeight > 0) {
        return target.clientHeight
      }
      if (typeof target.getBoundingClientRect === 'function') {
        try {
          const rect = target.getBoundingClientRect()
          if (rect && typeof rect.height === 'number' && Number.isFinite(rect.height) && rect.height > 0) return rect.height
        } catch { /* no layout available */ }
      }
      return 0
    }

    /**
     * The pointer's x inside the chart area: `offsetX` when the event offers
     * one (React wraps it under `nativeEvent`), else `clientX` minus the
     * target's left edge.
     * @param event - the pointer event, or anything.
     * @param target - the event's `currentTarget`.
     */
    function pointerXOf(event, target) {
      if (!event || typeof event !== 'object') return null
      const raw = event.nativeEvent !== undefined && event.nativeEvent !== null && typeof event.nativeEvent === 'object'
        ? event.nativeEvent
        : event
      if (typeof raw.offsetX === 'number' && Number.isFinite(raw.offsetX)) return raw.offsetX
      if (typeof event.clientX === 'number' && Number.isFinite(event.clientX)
        && target && typeof target.getBoundingClientRect === 'function') {
        try {
          const rect = target.getBoundingClientRect()
          if (rect && typeof rect.left === 'number' && Number.isFinite(rect.left)) return event.clientX - rect.left
        } catch { /* no layout available */ }
      }
      return null
    }

    /**
     * The pointer's y inside the chart area: `offsetY` when the event offers
     * one (React wraps it under `nativeEvent`), else `clientY` minus the
     * target's top edge. `null` when neither is readable — the tooltip then
     * rides vertically centered instead of following the pointer.
     * @param event - the pointer event, or anything.
     * @param target - the event's `currentTarget`.
     */
    function pointerYOf(event, target) {
      if (!event || typeof event !== 'object') return null
      const raw = event.nativeEvent !== undefined && event.nativeEvent !== null && typeof event.nativeEvent === 'object'
        ? event.nativeEvent
        : event
      if (typeof raw.offsetY === 'number' && Number.isFinite(raw.offsetY)) return raw.offsetY
      if (typeof event.clientY === 'number' && Number.isFinite(event.clientY)
        && target && typeof target.getBoundingClientRect === 'function') {
        try {
          const rect = target.getBoundingClientRect()
          if (rect && typeof rect.top === 'number' && Number.isFinite(rect.top)) return event.clientY - rect.top
        } catch { /* no layout available */ }
      }
      return null
    }

    /**
     * The x labels of the chart's date row: `MM-DD` per day, except the last
     * day when it is the snapshot's own date — that one reads「今天」/「Today」.
     * @param days - the `days` rows, oldest first.
     * @param todayKey - the snapshot's `date`, or null.
     * @param t - the locale template function.
     * @param format - the format module.
     * @returns one label string per day.
     */
    function chartXLabels(days, todayKey, t, format) {
      const list = Array.isArray(days) ? days : []
      return list.map((day, index) => {
        if (day && day.date === todayKey && index === list.length - 1) return t('todayMark')
        return format.formatMonthDay(day ? day.date : null)
      })
    }

    /**
     * The rendered size of a mounted tooltip element, or the conservative
     * fallback when it has not been measured (yet). One usable dimension is
     * enough — the other rides its fallback.
     * @param el - the tooltip element (or null before the first mount).
     * @returns `{ width, height }` in CSS pixels.
     */
    function measuredTooltipSize(el) {
      if (el && typeof el === 'object') {
        const width = typeof el.offsetWidth === 'number' && Number.isFinite(el.offsetWidth) && el.offsetWidth > 0
          ? el.offsetWidth
          : 0
        const height = typeof el.offsetHeight === 'number' && Number.isFinite(el.offsetHeight) && el.offsetHeight > 0
          ? el.offsetHeight
          : 0
        if (width > 0 || height > 0) {
          return {
            width: width > 0 ? width : TOOLTIP_FALLBACK_WIDTH,
            height: height > 0 ? height : TOOLTIP_FALLBACK_HEIGHT,
          }
        }
      }
      return { width: TOOLTIP_FALLBACK_WIDTH, height: TOOLTIP_FALLBACK_HEIGHT }
    }

    /** A finite non-negative token amount; anything else counts as 0. */
    function nonNegativeAmount(value) {
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
    }

    /**
     * The share of input tokens served from cache:
     * cacheRead / (input + cacheRead + cacheWrite). Returns `null` when the
     * denominator is zero or not finite; invalid/missing fields count as 0.
     * @param inputTokens - uncached input tokens, anything.
     * @param cacheReadTokens - cache-hit input tokens, anything.
     * @param cacheWriteTokens - cache-write input tokens, anything.
     * @returns the rate in `[0, 1]`, or `null` for an empty denominator.
     */
    function cacheHitRate(inputTokens, cacheReadTokens, cacheWriteTokens) {
      const input = nonNegativeAmount(inputTokens)
      const cacheRead = nonNegativeAmount(cacheReadTokens)
      const cacheWrite = nonNegativeAmount(cacheWriteTokens)
      const denominator = input + cacheRead + cacheWrite
      if (!Number.isFinite(denominator) || denominator <= 0) return null
      const rate = cacheRead / denominator
      return Number.isFinite(rate) ? rate : null
    }

    /**
     * The cache hit rate of one parsed day row.
     * @param day - a day row with the breakdown fields, or anything.
     * @returns the rate in `[0, 1]`, or `null` without usable input tokens.
     */
    function cacheHitRateOf(day) {
      if (day === null || typeof day !== 'object') return null
      return cacheHitRate(day.inputTokens, day.cacheReadTokens, day.cacheWriteTokens)
    }

    /**
     * Whether a day row's token breakdown is known. A zero-token day is a
     * real zero day; a positive-token day whose four breakdown fields are
     * all zero is a legacy row waiting for the background backfill.
     * @param day - a day row with the breakdown fields, or anything.
     * @returns `false` only for the legacy unknown shape, `true` otherwise.
     */
    function dayBreakdownKnown(day) {
      if (day === null || typeof day !== 'object') return true
      const tokens = nonNegativeAmount(day.tokens)
      const detailSum = nonNegativeAmount(day.inputTokens) + nonNegativeAmount(day.cacheReadTokens)
        + nonNegativeAmount(day.cacheWriteTokens) + nonNegativeAmount(day.outputTokens)
      return !(tokens > 0 && detailSum === 0)
    }

    /**
     * Format a rate with the same one-decimal percent convention as the
     * success rate (`95%`, `99.2%`); null/unusable renders as `—`.
     */
    function formatRatePercent(rate) {
      return typeof rate === 'number' && Number.isFinite(rate)
        ? `${Number((rate * 100).toFixed(1))}%`
        : '—'
    }

    /**
     * The tooltip's placement around the pointer inside the chart container:
     * at the pointer's upper right by default (bottom edge `gap` px above
     * the pointer), flipped to its upper left when the right side would
     * overflow. Horizontally the card stays clamped inside the container;
     * vertically it clamps to `[minTop, max(0, containerHeight - height)]`
     * — a pointer too close to the top pins the card to the floor (it
     * never flips below the pointer), a container smaller than the card
     * clamps to 0, and a negative `minTop` (the visible dialog top
     * relative to the chart) lets the card rise past the chart into the
     * dialog's summary/legend area. A missing pointer y degrades to
     * vertical centering; an unusable pointer x or container size gives
     * `null` — the caller has nothing to anchor to.
     * @param pointerX - pointer x inside the container, in CSS pixels.
     * @param pointerY - pointer y inside the container, or null.
     * @param tooltipWidth - the card's measured width (fallback when unusable).
     * @param tooltipHeight - the card's measured height (fallback when unusable).
     * @param containerWidth - the `.dtt-chart` container's CSS width.
     * @param containerHeight - the `.dtt-chart` container's CSS height.
     * @param gap - pointer-to-card gap in CSS pixels (default `TOOLTIP_GAP`).
     * @param minTop - the lowest top the card may take relative to the
     *   container (`<= 0`; only a finite non-positive value counts, a
     *   positive/NaN/non-numeric one falls back to 0). Default 0.
     * @returns `{ side: 'right' | 'left', left, top }` in whole CSS pixels,
     *   or `null` without a usable anchor.
     */
    function tooltipPlacement(pointerX, pointerY, tooltipWidth, tooltipHeight, containerWidth, containerHeight, gap, minTop) {
      if (typeof pointerX !== 'number' || !Number.isFinite(pointerX)) return null
      const width = typeof tooltipWidth === 'number' && Number.isFinite(tooltipWidth) && tooltipWidth > 0
        ? tooltipWidth
        : TOOLTIP_FALLBACK_WIDTH
      const height = typeof tooltipHeight === 'number' && Number.isFinite(tooltipHeight) && tooltipHeight > 0
        ? tooltipHeight
        : TOOLTIP_FALLBACK_HEIGHT
      if (typeof containerWidth !== 'number' || !Number.isFinite(containerWidth) || containerWidth <= 0) return null
      if (typeof containerHeight !== 'number' || !Number.isFinite(containerHeight) || containerHeight <= 0) return null
      const gapPx = typeof gap === 'number' && Number.isFinite(gap) && gap >= 0 ? gap : TOOLTIP_GAP
      const floorTop = typeof minTop === 'number' && Number.isFinite(minTop) && minTop <= 0 ? minTop : 0

      const maxLeft = Math.max(0, containerWidth - width)
      const fitsRight = pointerX + gapPx + width <= containerWidth
      const side = fitsRight ? 'right' : 'left'
      const rawLeft = fitsRight ? pointerX + gapPx : pointerX - gapPx - width
      const left = Math.min(maxLeft, Math.max(0, rawLeft))

      const maxTop = Math.max(0, containerHeight - height)
      const top = typeof pointerY === 'number' && Number.isFinite(pointerY)
        ? pointerY - height - gapPx
        : (containerHeight - height) / 2
      return { side, left: Math.round(Math.min(maxLeft, Math.max(0, left))), top: Math.round(Math.min(maxTop, Math.max(floorTop, top))) }
    }

    /**
     * The lowest top the tooltip may take, relative to the `.dtt-chart`
     * container: the visible `.dtt-dialog` top edge (plus a 4px safety
     * margin) above the chart's own top, so the card may rise past the
     * chart into the dialog's summary/legend area but never past the
     * dialog itself. Whenever real layout is unavailable (tests, or a
     * chart/dialog that cannot be measured) the floor stays 0 and the
     * card keeps clamped inside the chart.
     * @param chart - the `.dtt-chart` container element (or null).
     * @param dialog - the `.dtt-dialog` element (or null).
     * @returns the minimum top in CSS pixels, `<= 0`.
     */
    function tooltipMinTop(chart, dialog) {
      try {
        if (!chart || !dialog) return 0
        if (typeof chart.getBoundingClientRect !== 'function' || typeof dialog.getBoundingClientRect !== 'function') return 0
        const chartRect = chart.getBoundingClientRect()
        const dialogRect = dialog.getBoundingClientRect()
        if (!chartRect || !dialogRect
          || typeof chartRect.top !== 'number' || !Number.isFinite(chartRect.top)
          || typeof dialogRect.top !== 'number' || !Number.isFinite(dialogRect.top)) return 0
        const clientTop = typeof dialog.clientTop === 'number' && Number.isFinite(dialog.clientTop) ? dialog.clientTop : 0
        return Math.min(0, dialogRect.top + clientTop + TOOLTIP_DIALOG_MARGIN - chartRect.top)
      } catch {
        return 0
      }
    }

    /**
     * Whether two weight arrays describe the same hover target (equality
     * with a small tolerance, missing entries reading as 0). Same-slot
     * pointer moves must not restart the highlight animation.
     */
    function sameWeights(a, b) {
      const listA = Array.isArray(a) ? a : []
      const listB = Array.isArray(b) ? b : []
      if (listA.length !== listB.length) return false
      for (let index = 0; index < listA.length; index += 1) {
        if (Math.abs((listA[index] || 0) - (listB[index] || 0)) > 1e-9) return false
      }
      return true
    }

    /** A monotonic millisecond clock, falling back to `Date.now`. */
    function nowMs() {
      return typeof performance !== 'undefined' && performance && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()
    }

    /**
     * Whether the user asked for reduced motion; `false` when `matchMedia`
     * is unavailable (tests, old embeds) so the animation still runs there.
     */
    function reducedMotionPref() {
      try {
        if (typeof matchMedia !== 'function') return false
        const query = matchMedia('(prefers-reduced-motion: reduce)')
        return !!(query && query.matches)
      } catch {
        return false
      }
    }

    /**
     * The shadow band's next state for a hover target slot (or null on
     * leave). Pure: reads the current band snapshot, returns the next one
     * plus `changed`. The band keeps a `target` slot memory separate from
     * the fractional `position` it slides through — so a same-slot
     * pointer move mid-slide never restarts it, and leaving keeps the
     * last position as the slide origin for the next entry (the ECharts
     * position memory).
     * @param band - the current band state (or null).
     * @param index - the hovered slot index, or null on leave.
     * @returns `{ changed, visible, target, position, slide, from, to }`.
     */
    function bandNext(band, index) {
      const current = band !== null && typeof band === 'object' ? band : {}
      const visibleNow = current.visible === true
      const targetNow = typeof current.target === 'number' && Number.isInteger(current.target) && current.target >= 0
        ? current.target
        : null
      const positionNow = typeof current.position === 'number' && Number.isFinite(current.position)
        ? current.position
        : null
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
        // leaving: hide instantly, keep the fractional position as the
        // slide memory; hiding while hidden changes nothing
        return {
          changed: visibleNow || targetNow !== null,
          visible: false,
          target: null,
          position: positionNow,
          slide: false,
          from: null,
          to: null,
        }
      }
      if (!visibleNow || targetNow !== index) {
        let slide = false
        let from = null
        let to = null
        let position = positionNow
        if (position === null) {
          position = index // first entry after open: appear in place
        } else if (position !== index) {
          from = position
          to = index
          slide = true
        }
        return { changed: true, visible: true, target: index, position, slide, from, to }
      }
      // same slot: pass everything through untouched, in-flight slide
      // state included
      return {
        changed: false,
        visible: visibleNow,
        target: targetNow,
        position: positionNow,
        slide: current.slide === true,
        from: typeof current.from === 'number' && Number.isFinite(current.from) ? current.from : null,
        to: typeof current.to === 'number' && Number.isFinite(current.to) ? current.to : null,
      }
    }

    /**
     * Build the modal component against the shared stores.
     * @param deps - `React`, `store` (data), `openStore` (open state),
     *   `format`, `css`, `t`, `gauge` (the client.gauge.js exports),
     *   `chart` (the client.chart.js exports).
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
      const chart = deps.chart
      // Prefer a layout effect so the first painted frame already carries
      // the fitted scale; older/fake React stand-ins may only have useEffect.
      const useFitEffect = typeof R.useLayoutEffect === 'function'
        ? R.useLayoutEffect
        : (typeof R.useEffect === 'function' ? R.useEffect : null)

      // Per-component hover and details state, shaped as external stores so
      // the render can subscribe without local React state. They reset when
      // the dialog closes.
      const hoverStore = createIndexStore()
      // The last pointer position over the chart (chart-local coordinates
      // plus the measured container size and the vertical floor taken from
      // the visible dialog top), kept outside React so 60 Hz pointer moves
      // never re-render the whole dialog; cleared on leave and on close.
      const pointerState = { x: null, y: null, width: null, height: null, minTop: null }
      // Resolved theme colors are expensive to read (a hidden probe plus
      // computed-style lookup can cost tens of milliseconds in the host), so
      // they are read once per open/theme change rather than on every hover
      // animation frame. Invalidated by the theme observer and on close.
      const colorCache = { ready: false, chart: null }
      const resolveColors = (doc) => {
        if (!colorCache.ready) {
          const resolved = themeColors(doc, chart)
          colorCache.chart = resolved.chart
          colorCache.ready = true
        }
        return colorCache
      }
      // The tooltip's last measured box. Re-measured after content changes
      // commit, never on every pointer move: offsetWidth/offsetHeight reads
      // force layout and are the main per-move cost once colors are cached.
      const tooltipMetrics = { width: TOOLTIP_FALLBACK_WIDTH, height: TOOLTIP_FALLBACK_HEIGHT }
      // The last hovered day's data: the tooltip stays mounted so the CSS
      // transition can fade it in/out; after the pointer leaves the card
      // keeps this content and only drops its visible class.
      let lastHoverDay = null
      // The hover highlight animation, ECharts-style: the hovered bar's
      // emphasis weights ease toward their target over `HOVER_FADE_MS`,
      // while the single shadow band slides between slots over
      // `HOVER_BAND_MS` (visible immediately on entry, hidden instantly on
      // leave, position kept as memory for the next slide). Driven by one
      // requestAnimationFrame outside React so no frame re-renders the
      // dialog. Lives outside the render (closure, not a ref) so the state
      // survives re-renders and resets on close.
      const hoverAnim = {
        weights: { current: [], from: null, target: null },
        band: { visible: false, target: null, position: null, from: null, to: null, slide: false },
        start: 0,
        raf: null,
        first: false,
      }
      // The chart's draw-in: progress eases from 0 to 1 once per open or
      // return from the details view over CHART_DRAW_MS, with its own rAF
      // handle independent from the hover loop. Closing the dialog (or
      // hiding the chart in the details view) cancels and resets it for the
      // next play.
      const chartDrawAnim = {
        progress: 1,
        played: false,
        start: 0,
        raf: null,
      }
      const detailsListeners = new Set()
      let detailsExpanded = false
      const detailsEmit = () => {
        for (const listener of [...detailsListeners]) {
          try {
            listener()
          } catch (error) {
            console.warn('[dsh-today-tokens] details listener failed', error)
          }
        }
      }
      const detailsStore = {
        subscribe(listener) {
          detailsListeners.add(listener)
          return () => detailsListeners.delete(listener)
        },
        getSnapshot: () => detailsExpanded,
        toggle() {
          detailsExpanded = !detailsExpanded
          detailsEmit()
        },
        reset() {
          if (!detailsExpanded) return
          detailsExpanded = false
          detailsEmit()
        },
      }

      return function TodayTokensModal() {
        const open = R.useSyncExternalStore(openStore.subscribe, openStore.getSnapshot)
        const snapshot = R.useSyncExternalStore(store.subscribe, store.getSnapshot)
        const hoverIndex = R.useSyncExternalStore(hoverStore.subscribe, hoverStore.getSnapshot)
        const expanded = R.useSyncExternalStore(detailsStore.subscribe, detailsStore.getSnapshot)
        const dialogRef = R.useRef(null)
        const chartCanvasRef = R.useRef(null)
        const chartWidthRef = R.useRef(null)
        const chartHeightRef = R.useRef(null)
        const chartGeometryRef = R.useRef(null)
        const chartLabelsRef = R.useRef([])
        const drawnChartLabelsRef = R.useRef(null)
        const tooltipRef = R.useRef(null)
        const chartBlockRef = R.useRef(null)
        const drawRef = R.useRef(null)
        const drawChartRef = R.useRef(null)
        const daysRef = R.useRef([])
        const titleId = 'dtt-modal-title'

        const ready = snapshot !== null && typeof snapshot === 'object' && snapshot.status === 'ready'
          && typeof snapshot.tokens === 'number' && Number.isFinite(snapshot.tokens)
        // A snapshot counts as loaded only once the 7-day window arrived
        // with it. An old host (or a degraded route) serves today's numbers
        // without `days`; showing the dashboard then would brand the whole
        // window as zero — the loading placeholder stands until a full
        // body arrives.
        const daysReady = Array.isArray(snapshot && snapshot.days)
        const loaded = ready && daysReady
        const totals = ready
          ? {
            tokens: snapshot.tokens,
            calls: snapshot.calls,
            success: snapshot.success,
            failure: snapshot.failure,
          }
          : null
        const safeCount = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
        const percentText = (success, failure) => {
          const rate = gauge.successRate(success, failure)
          return formatRatePercent(rate)
        }
        const rateText = ready ? percentText(safeCount(totals.success), safeCount(totals.failure)) : '—'
        const clock = ready && typeof snapshot.updatedAt === 'number' && Number.isFinite(snapshot.updatedAt)
          ? format.formatClock(snapshot.updatedAt)
          : '—'

        // The chart rows: parsed, oldest → newest. A missing or degraded
        // `days` array keeps the dashboard on its loading placeholder.
        const days = ready && Array.isArray(snapshot.days) ? snapshot.days : []
        daysRef.current = days
        const todayKey = ready && typeof snapshot.date === 'string' ? snapshot.date : null
        // The x-axis labels only depend on the day rows, today's key, the
        // locale template and the formatter: compute them once per render
        // instead of on every hover/animation frame (chartXLabels does a
        // date parse per day). The draw paths read the latest render's labels
        // from this ref, so data, todayKey and locale changes all pick up
        // fresh labels.
        const chartLabels = open ? chartXLabels(days, todayKey, t, format) : []
        chartLabelsRef.current = chartLabels
        // Geometry cache: a hover frame or pointer move reuses the layout
        // computed for the same CSS width/height and days array. A resize or
        // remeasure changes width/height, and data refreshes replace the days
        // array, so either invalidates the cache; hidden views never reach
        // this helper (drawChartCanvas returns before measuring them).
        const chartGeometryFor = (width, height, list) => {
          const cached = chartGeometryRef.current
          if (cached !== null && cached.width === width && cached.height === height && cached.days === list) {
            return cached.geometry
          }
          const geometry = chart.layoutChart(width, height, list)
          chartGeometryRef.current = { width, height, days: list, geometry }
          return geometry
        }
        const dayAmount = (day, field) => (day && typeof day[field] === 'number' && Number.isFinite(day[field]) ? day[field] : 0)
        const sumDays = (field) => days.reduce((sum, day) => sum + dayAmount(day, field), 0)
        const totalTokens = sumDays('tokens')
        const totalCalls = sumDays('calls')
        const totalSuccess = sumDays('success')
        const totalFailure = sumDays('failure')
        const totalInputMiss = sumDays('inputTokens')
        const totalInputHit = sumDays('cacheReadTokens')
        const totalCacheWrite = sumDays('cacheWriteTokens')
        const totalOutput = sumDays('outputTokens')
        const totalBreakdownKnown = days.every((day) => dayBreakdownKnown(day))
        const avgTokens = days.length > 0 ? Math.round(totalTokens / days.length) : 0
        const weekRateText = percentText(totalSuccess, totalFailure)
        const deltaFor = (field) => {
          if (days.length < 2) return null
          const current = dayAmount(days[days.length - 1], field)
          const previous = dayAmount(days[days.length - 2], field)
          return format.formatSignedDelta(current, previous)
        }
        const tokenDelta = deltaFor('tokens')
        const callDelta = deltaFor('calls')
        const weekAllZero = days.every((day) => !day || (day.tokens === 0 && day.calls === 0))

        const drawChartCanvas = () => {
          const canvas = chartCanvasRef.current
          if (!canvas || !canvas.getContext) return
          const doc = typeof document !== 'undefined' ? document : null
          if (!doc || !chart) return
          // The details view hides the chart view with display:none; its
          // canvas stays mounted (so the ResizeObserver keeps observing
          // it) but there is nothing to paint while hidden, and measuring
          // a hidden canvas would cache the fallback size.
          if (detailsStore.getSnapshot()) return
          // Layout is measured on open/resize, then reused by hover frames.
          const cachedWidth = chartWidthRef.current
          const cachedHeight = chartHeightRef.current
          const measuredWidth = typeof canvas.clientWidth === 'number' && Number.isFinite(canvas.clientWidth) && canvas.clientWidth > 0
            ? canvas.clientWidth
            : 0
          const measuredHeight = typeof canvas.clientHeight === 'number' && Number.isFinite(canvas.clientHeight) && canvas.clientHeight > 0
            ? canvas.clientHeight
            : 0
          const width = typeof cachedWidth === 'number' && cachedWidth > 0
            ? cachedWidth
            : (measuredWidth > 0 ? measuredWidth : CHART_DEFAULT_WIDTH)
          const height = typeof cachedHeight === 'number' && cachedHeight > 0
            ? cachedHeight
            : (measuredHeight > 0 ? measuredHeight : CHART_HEIGHT)
          const dpr = doc.defaultView && Number.isFinite(doc.defaultView.devicePixelRatio) ? doc.defaultView.devicePixelRatio : 1
          const pixelWidth = Math.max(1, Math.round(width * dpr))
          const pixelHeight = Math.max(1, Math.round(height * dpr))
          if (canvas.width !== pixelWidth) canvas.width = pixelWidth
          if (canvas.height !== pixelHeight) canvas.height = pixelHeight
          const ctx = canvas.getContext('2d')
          if (!ctx) return
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          const colors = resolveColors(doc).chart
          const geometry = chartGeometryFor(width, height, daysRef.current)
          const labelsForDraw = chartLabelsRef.current
          // Only remember real layout dimensions; a hidden or unlaid-out
          // canvas must not poison the cache with the fallback values.
          if (measuredWidth > 0 && measuredHeight > 0) {
            chartWidthRef.current = width
            chartHeightRef.current = height
          }
          chart.drawChart(ctx, geometry, daysRef.current, {
            labels: {
              left: (value) => format.formatCompact(value),
              right: (value) => format.formatExact(value),
              days: labelsForDraw,
            },
            // the highlight rides the animated per-slot weights; the
            // hover store only drives the tooltip's React content
            hoverWeights: hoverAnim.weights.current,
            hoverBand: {
              visible: hoverAnim.band.visible,
              position: hoverAnim.band.position === null ? 0 : hoverAnim.band.position,
            },
            colors,
            progress: chartDrawAnim.progress,
          })
          drawnChartLabelsRef.current = labelsForDraw
        }

        const draw = (remeasure = false) => {
          if (!open) return
          if (remeasure) {
            chartWidthRef.current = null
            chartHeightRef.current = null
          }
          drawChartCanvas()
          // Cache the tooltip's vertical floor relative to the chart;
          // pointer moves reuse it until the layout changes (resize/scroll).
          if (!detailsStore.getSnapshot()) {
            pointerState.minTop = tooltipMinTop(chartBlockRef.current, dialogRef.current)
          }
        }

        // --- the chart draw-in (canvas only, its own rAF handle) ---
        const paintChart = () => {
          if (drawChartRef.current) drawChartRef.current()
        }
        const stopChartDrawAnim = () => {
          if (chartDrawAnim.raf !== null && typeof cancelAnimationFrame === 'function') {
            try {
              cancelAnimationFrame(chartDrawAnim.raf)
            } catch { /* the handle is already gone */ }
          }
          chartDrawAnim.raf = null
        }
        const resetChartDrawAnim = () => {
          stopChartDrawAnim()
          chartDrawAnim.progress = 0
          chartDrawAnim.played = false
        }
        const stepChartDrawAnim = (timestamp) => {
          chartDrawAnim.raf = null
          const now = typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : nowMs()
          const elapsed = Math.max(0, now - chartDrawAnim.start)
          const t = Math.min(1, elapsed / chart.CHART_DRAW_MS)
          chartDrawAnim.progress = t >= 1 ? 1 : chart.easeChartDraw(t)
          paintChart()
          if (t < 1 && typeof requestAnimationFrame === 'function') {
            chartDrawAnim.raf = requestAnimationFrame(stepChartDrawAnim)
          }
        }
        const startChartDrawAnim = () => {
          if (chartDrawAnim.played) return
          chartDrawAnim.played = true
          chartDrawAnim.progress = 0
          // the all-zero week renders the empty state with no chart canvas:
          // there is nothing to draw, so skip the frame loop entirely
          if (weekAllZero || !chartCanvasRef.current) {
            chartDrawAnim.progress = 1
            return
          }
          if (reducedMotionPref() || typeof requestAnimationFrame !== 'function') {
            chartDrawAnim.progress = 1
            paintChart()
            return
          }
          chartDrawAnim.start = nowMs()
          paintChart()
          chartDrawAnim.raf = requestAnimationFrame(stepChartDrawAnim)
        }

        // --- the hover highlight animation (canvas only, no React state) ---
        const hoverTargets = (index) => chart.hoverWeightTargets(daysRef.current.length, index)
        const stopHoverAnim = () => {
          if (hoverAnim.raf !== null && typeof cancelAnimationFrame === 'function') {
            try {
              cancelAnimationFrame(hoverAnim.raf)
            } catch { /* the handle is already gone */ }
          }
          hoverAnim.raf = null
        }
        // Drop every transient chart-hover state: used when entering the
        // details view (chart hidden) and when the dialog closes.
        const clearChartHover = () => {
          stopHoverAnim()
          hoverStore.reset()
          pointerState.x = pointerState.y = pointerState.width = pointerState.height = pointerState.minTop = null
          lastHoverDay = null
          hoverAnim.weights.current = []
          hoverAnim.weights.from = null
          hoverAnim.weights.target = null
          hoverAnim.band.visible = false
          hoverAnim.band.target = null
          hoverAnim.band.position = null
          hoverAnim.band.slide = false
          hoverAnim.band.from = null
          hoverAnim.band.to = null
          hoverAnim.first = false
        }
        const paintHover = () => {
          if (drawChartRef.current) drawChartRef.current()
        }
        const finishHoverAnim = () => {
          stopHoverAnim()
          if (hoverAnim.weights.target) hoverAnim.weights.current = hoverAnim.weights.target.slice()
          if (hoverAnim.band.slide && hoverAnim.band.to !== null) hoverAnim.band.position = hoverAnim.band.to
          hoverAnim.band.slide = false
          hoverAnim.band.from = null
          hoverAnim.band.to = null
          hoverAnim.weights.from = null
          hoverAnim.raf = null
          hoverAnim.first = false
          paintHover()
        }
        const stepHoverAnim = () => {
          hoverAnim.raf = null
          // the first drawn frame must not swallow a blocked main thread:
          // cap its elapsed to one frame interval and re-anchor the clock
          // there, so the fade starts visibly and runs its full length
          // from the first drawable frame instead of jumping mid-way
          const now = nowMs()
          let elapsed = now - hoverAnim.start
          if (hoverAnim.first) {
            const capped = chart.capFirstElapsed(elapsed)
            if (capped !== elapsed) hoverAnim.start = now - capped
            elapsed = capped
            hoverAnim.first = false
          }
          let busy = false
          // the hovered bar's emphasis weights (300ms, cubicOut)
          if (hoverAnim.weights.target && hoverAnim.weights.from) {
            const progress = Math.min(1, Math.max(0, elapsed / chart.HOVER_FADE_MS))
            hoverAnim.weights.current = chart.interpolateHoverWeights(hoverAnim.weights.from, hoverAnim.weights.target, chart.easeHover(progress))
            if (progress < 1) busy = true
          }
          // the shadow band slides between slots (200ms, exponentialOut)
          if (hoverAnim.band.slide && hoverAnim.band.from !== null && hoverAnim.band.to !== null) {
            const progress = Math.min(1, Math.max(0, elapsed / chart.HOVER_BAND_MS))
            const eased = chart.easeBand(progress)
            hoverAnim.band.position = hoverAnim.band.from + (hoverAnim.band.to - hoverAnim.band.from) * eased
            if (progress >= 1) {
              hoverAnim.band.position = hoverAnim.band.to
              hoverAnim.band.slide = false
              hoverAnim.band.from = null
              hoverAnim.band.to = null
            } else {
              busy = true
            }
          }
          paintHover()
          if (busy && typeof requestAnimationFrame === 'function') {
            hoverAnim.raf = requestAnimationFrame(stepHoverAnim) // keep going until both finished
          } else {
            finishHoverAnim()
          }
        }
        const startHoverAnim = (targets, index) => {
          const targetIndex = typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index : null
          // the band state machine (pure helper): same-slot moves leave it
          // untouched mid-slide, a new slot slides from the live position,
          // leaving keeps the position as slide memory
          const nextBand = bandNext(hoverAnim.band, targetIndex)
          if (nextBand.changed) {
            hoverAnim.band.visible = nextBand.visible
            hoverAnim.band.target = nextBand.target
            hoverAnim.band.position = nextBand.position
            hoverAnim.band.slide = nextBand.slide
            hoverAnim.band.from = nextBand.from
            hoverAnim.band.to = nextBand.to
          }
          const weightsChanged = !sameWeights(hoverAnim.weights.target, targets)
          if (!weightsChanged && !nextBand.changed) return // same slot: keep animating
          stopHoverAnim()
          // mid-flight retargets interpolate from the current weights, so
          // crossing slots never jumps the highlight
          hoverAnim.weights.from = hoverAnim.weights.current.slice()
          hoverAnim.weights.target = targets.slice()
          hoverAnim.start = nowMs()
          hoverAnim.first = true
          if (reducedMotionPref() || typeof requestAnimationFrame !== 'function') {
            finishHoverAnim()
            return
          }
          hoverAnim.raf = requestAnimationFrame(stepHoverAnim)
        }

        // One convergence point for the chart emphasis target: the chart's
        // hover index drives the chart-only highlight animation. No tooltip
        // pointer state, sizing, or hoverStore writes happen here.
        const syncHoverHighlight = () => {
          const index = hoverStore.getSnapshot()
          const target = typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index : null
          startHoverAnim(hoverTargets(target), target)
        }

        // Re-measure the tooltip only after a render commit (content swap,
        // data refresh), never during pointer movement.
        const measureTooltip = () => {
          const measured = measuredTooltipSize(tooltipRef.current)
          tooltipMetrics.width = measured.width
          tooltipMetrics.height = measured.height
        }

        // Put the mounted tooltip at the live pointer position using the
        // cached size and floor. Runs straight from the pointer handlers (a
        // move inside one day slot must follow the pointer without a
        // re-render) and again after the every-render measure above.
        const placeTooltip = () => {
          const el = tooltipRef.current
          if (!el || !el.style || typeof el.style !== 'object') return
          const placement = tooltipPlacement(
            pointerState.x,
            pointerState.y,
            tooltipMetrics.width,
            tooltipMetrics.height,
            pointerState.width,
            pointerState.height,
            TOOLTIP_GAP,
            pointerState.minTop,
          )
          if (!placement) return
          el.style.left = `${placement.left}px`
          el.style.top = `${placement.top}px`
        }

        // Keep the newest draw closure reachable for the observers without
        // re-wiring them on every render.
        R.useEffect(() => {
          drawRef.current = draw
          drawChartRef.current = drawChartCanvas
          measureTooltip()
          placeTooltip()
          // A locale swap can change the x-axis label text without changing
          // the snapshot or layout deps: repaint when the rendered labels
          // differ from the ones last drawn (skip the initial open, whose
          // draw-in/lifecycle effects paint from zero).
          if (open && loaded && !expanded && drawnChartLabelsRef.current !== null) {
            const next = chartLabelsRef.current
            const previous = drawnChartLabelsRef.current
            const changed = next.length !== previous.length
              || next.some((label, index) => label !== previous[index])
            if (changed && typeof drawRef.current === 'function') drawRef.current()
          }
        })

        // Start the chart draw-in when the chart view is actually visible
        // with loaded data: opening (including loading → loaded) and every
        // return from the details view replay it from 0. Polling refreshes,
        // resize and theme repaints leave these deps untouched, so they keep
        // the live progress and never replay; hiding the chart or closing
        // cancels the frame and resets the state.
        R.useEffect(() => {
          if (!open || !loaded || expanded) return undefined
          startChartDrawAnim()
          return () => {
            resetChartDrawAnim()
          }
        }, [open, loaded, expanded])

        // Dialog lifecycle: focus, Esc/Tab, redraw observers — mounted once
        // per open/close cycle, never on polling re-renders. The wire-up
        // paints once on open; the effect below redraws on data/hover.
        R.useEffect(() => {
          if (!open) return undefined
          const doc = typeof document !== 'undefined' ? document : null
          if (!doc) return undefined
          const cleanup = wireDialogLifecycle({
            dialog: dialogRef.current,
            canvases: [chartCanvasRef.current].filter(Boolean),
            draw: (remeasure) => {
              if (drawRef.current) drawRef.current(remeasure)
            },
            onThemeChange: () => {
              colorCache.ready = false
              if (drawRef.current) drawRef.current()
            },
            onScroll: () => {
              pointerState.minTop = tooltipMinTop(chartBlockRef.current, dialogRef.current)
              placeTooltip()
            },
            onEscape: () => openStore.close(),
            doc,
          })
          return () => {
            cleanup()
            // closing clears the transient states for the next open
            clearChartHover()
            resetChartDrawAnim()
            detailsStore.reset()
            chartWidthRef.current = null
            chartHeightRef.current = null
            chartGeometryRef.current = null
            chartLabelsRef.current = []
            drawnChartLabelsRef.current = null
            tooltipMetrics.width = TOOLTIP_FALLBACK_WIDTH
            tooltipMetrics.height = TOOLTIP_FALLBACK_HEIGHT
            // the next open resolves theme tokens fresh
            colorCache.ready = false
            colorCache.chart = null
          }
        }, [open])

        // Redraw the chart when the data behind it or the details layout
        // changes. Hover changes repaint only the chart through its own
        // animation path, so a slot change must not trigger this full
        // redraw. The snapshot itself rides the deps: any refresh (even
        // one that leaves the success rate untouched, e.g. a history-day
        // change) must repaint the chart.
        R.useEffect(() => {
          if (!open) return undefined
          if (drawRef.current) drawRef.current()
          return undefined
        }, [open, snapshot, expanded])

        // Adaptive fit: measure the unscaled dialog against the viewport
        // (100vh - 32px, matching max-height) and apply one --dtt-fit scale
        // to the dialog chrome. Re-runs on loading → ready, view switches,
        // data refreshes and window resize (including moving across displays
        // with different scale factors). No window/no dimensions is a no-op.
        if (typeof useFitEffect === 'function') {
          useFitEffect(() => {
            if (!open || !loaded) return undefined
            const win = typeof window !== 'undefined' ? window : null
            if (!win) return undefined
            const refit = () => {
              fitDialogToViewport(dialogRef.current, win, MIN_FIT_SCALE)
              // The canvas CSS size changed with the custom property: redraw
              // at its freshly measured size immediately instead of waiting
              // for the ResizeObserver tick, keeping the live draw progress.
              // Use this render's own draw closure (drawRef may still point
              // at the previous render before the passive sync effect runs).
              if (drawRef.current) draw(true)
              measureTooltip()
              placeTooltip()
            }
            refit()
            if (typeof win.addEventListener === 'function') {
              // Coalesce resize events to at most one refit per animation
              // frame; without rAF, fall back to running synchronously.
              let resizeRaf = null
              let resizeCancel = null
              const onResize = () => {
                if (resizeRaf !== null) return
                const useWindowRaf = typeof win.requestAnimationFrame === 'function'
                const raf = useWindowRaf
                  ? win.requestAnimationFrame.bind(win)
                  : (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null)
                if (raf === null) {
                  refit()
                  return
                }
                resizeCancel = useWindowRaf
                  ? (typeof win.cancelAnimationFrame === 'function' ? win.cancelAnimationFrame.bind(win) : null)
                  : (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null)
                try {
                  resizeRaf = raf(() => {
                    resizeRaf = null
                    resizeCancel = null
                    refit()
                  })
                } catch {
                  resizeRaf = null
                  resizeCancel = null
                  refit()
                }
              }
              win.addEventListener('resize', onResize)
              return () => {
                if (typeof win.removeEventListener === 'function') win.removeEventListener('resize', onResize)
                if (resizeRaf !== null) {
                  if (resizeCancel !== null) {
                    try {
                      resizeCancel(resizeRaf)
                    } catch { /* the frame is already gone */ }
                  }
                  resizeRaf = null
                  resizeCancel = null
                }
              }
            }
            return undefined
          }, [open, loaded, expanded, snapshot])
        }

        // the whole surface is inert while closed — not even a wrapper
        if (!open) return null

        const close = () => openStore.close()

        const header = h('header', { className: 'dtt-modal-head' },
          h('div', { className: 'dtt-modal-heading' },
            h('div', { className: 'dtt-eyebrow' }, t('eyebrow')),
            h('h2', { id: titleId, className: 'dtt-modal-title' }, t('modalTitle')),
            h('p', { className: 'dtt-modal-subtitle' }, t('modalSubtitle')),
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
        )

        const overlayProps = {
          className: 'dtt-overlay',
          onClick: (event) => {
            if (event && event.target === event.currentTarget) close() // only the backdrop itself
          },
        }

        // Loading placeholder: the header stays, the body becomes one
        // centered spinner + text; nothing else renders.
        if (!loaded) {
          const loadingDialog = h('div', {
            className: 'dtt-dialog dtt-rise dtt-d0',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': titleId,
            tabIndex: -1,
            ref: dialogRef,
          },
          header,
          h('div', { className: 'dtt-loading', role: 'status', 'aria-live': 'polite' },
            h('span', { className: 'dtt-spinner', 'aria-hidden': 'true' }),
            h('span', { className: 'dtt-loading-text' }, t('loading')),
          ),
          )
          return h('div', overlayProps, loadingDialog)
        }

        // Static inline stat glyphs (20×20, currentColor outlines): coins,
        // pulse, check circle and calendar, original geometry with no
        // icon-package require.
        const statIcon = (name) => {
          const props = {
            width: 18,
            height: 18,
            viewBox: '0 0 20 20',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.65,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
            focusable: 'false',
            'data-dtt-glyph': name,
          }
          switch (name) {
            case 'coins':
              return h('svg', props,
                h('ellipse', { cx: 10, cy: 5.5, rx: 6.2, ry: 2.8 }),
                h('path', { d: 'M3.8 5.5v4c0 1.55 2.78 2.8 6.2 2.8s6.2-1.25 6.2-2.8v-4' }),
                h('path', { d: 'M3.8 9.5v4c0 1.55 2.78 2.8 6.2 2.8s6.2-1.25 6.2-2.8v-4' }),
              )
            case 'pulse':
              return h('svg', props,
                h('path', { d: 'M2.5 10h3l1.8-4.4 3.5 8.8 2-5.2 1.3 2.8h3.4' }),
              )
            case 'checkCircle':
              return h('svg', props,
                h('circle', { cx: 10, cy: 10, r: 7.2 }),
                h('path', { d: 'M6.7 10.2l2.2 2.2 4.4-4.8' }),
              )
            default:
              return h('svg', props,
                h('rect', { x: 3, y: 4.5, width: 14, height: 12, rx: 2.5 }),
                h('path', { d: 'M3 8.5h14' }),
                h('path', { d: 'M6.5 3v3M13.5 3v3' }),
              )
          }
        }
        const statCard = (tone, icon, label, value, detail, footer, delay) => h('article', {
          className: `dtt-stat dtt-tone-${tone} dtt-rise dtt-d${delay}`,
        },
        h('div', { className: 'dtt-stat-head' },
          h('span', { className: 'dtt-stat-label' }, label),
          h('span', { className: 'dtt-stat-icon' }, statIcon(icon)),
        ),
        h('div', { className: 'dtt-stat-value' }, value),
        h('div', { className: 'dtt-stat-detail' }, detail),
        h('div', { className: 'dtt-stat-foot' }, footer),
        )
        const outcomeDetail = t('cardOutcome', {
          success: format.formatExact(totals.success),
          failure: format.formatExact(totals.failure),
        })
        const statsSection = h('section', { className: 'dtt-stats' },
          statCard('tokens', 'coins', t('cardTodayTokens'), format.formatCompact(totals.tokens),
            t('cardExactTokens', { value: format.formatExact(totals.tokens) }),
            tokenDelta === null ? t('noYesterday') : t('vsYesterday', { delta: tokenDelta }), 1),
          statCard('calls', 'pulse', t('cardTodayCalls'), format.formatExact(totals.calls),
            outcomeDetail,
            callDelta === null ? t('noYesterday') : t('vsYesterday', { delta: callDelta }), 2),
          statCard('success', 'checkCircle', t('cardSuccessRate'), rateText,
            outcomeDetail,
            t('cardWeekRate', { rate: weekRateText }), 3),
          statCard('week', 'calendar', t('cardWeekTokens'), format.formatCompact(totalTokens),
            t('cardWeekExact', { value: format.formatExact(totalTokens) }),
            t('cardAvgPerDay', { value: format.formatCompact(avgTokens) }), 4),
        )
        // Static inline icons for the view switch (no icon-package require):
        // chart view → table figure, details view → chart figure.
        const switchIcon = (name) => h('svg', {
          className: 'dtt-details-icon',
          'data-dtt-icon': name,
          viewBox: '0 0 12 12',
          width: 12,
          height: 12,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        ...(name === 'table'
          ? [
              h('rect', { x: 1.75, y: 1.75, width: 8.5, height: 8.5, rx: 1.25 }),
              h('path', { d: 'M1.75 4.5h8.5M1.75 7.5h8.5M4.5 1.75v8.5' }),
            ]
          : [
              h('path', { d: 'M1.75 1.75v8.5h8.5' }),
              h('path', { d: 'M4.25 10.25V7.5M6.5 10.25V4.75M8.75 10.25V2.75' }),
            ]),
        )
        const detailsButton = h('button', {
          type: 'button',
          className: 'dtt-details-btn',
          'aria-expanded': expanded,
          'aria-controls': WEEK_BODY_ID,
          onClick: () => {
            const enteringDetails = !detailsStore.getSnapshot()
            if (enteringDetails) {
              // the chart view is about to be hidden: stop the highlight
              // animation and the chart draw-in immediately (before the
              // effect cleanup) and drop hover/tooltip state so nothing lingers
              clearChartHover()
              stopChartDrawAnim()
            } else {
              // returning to the chart: remeasure the now-visible canvas
              // on the next redraw instead of reusing a hidden-period size
              chartWidthRef.current = null
              chartHeightRef.current = null
              pointerState.minTop = null
            }
            detailsStore.toggle()
          },
        },
        h('span', null, expanded ? t('detailsBack') : t('detailsShow')),
        switchIcon(expanded ? 'chart' : 'table'),
        )

        const chartPointer = (event) => {
          try {
            const target = event && typeof event === 'object' ? event.currentTarget : null
            const cachedWidth = chartWidthRef.current
            const width = typeof cachedWidth === 'number' && cachedWidth > 0 ? cachedWidth : targetWidthOf(target)
            if (!(width > 0)) return
            const x = pointerXOf(event, target)
            if (x === null) return
            const cachedHeight = chartHeightRef.current
            const height = typeof cachedHeight === 'number' && cachedHeight > 0
              ? cachedHeight
              : (targetHeightOf(target) || CHART_HEIGHT)
            const y = pointerYOf(event, target)
            pointerState.x = x
            pointerState.y = y
            pointerState.width = width
            pointerState.height = height
            if (pointerState.minTop === null) {
              // how far the card may rise past the chart: the visible
              // dialog's top edge relative to this chart container. The
              // open draw normally caches this; read once as a fallback.
              pointerState.minTop = tooltipMinTop(target, dialogRef.current)
            }
            const geometry = chartGeometryFor(width, height, daysRef.current)
            const hitIndex = chart.hitTestDay(geometry, x)
            hoverStore.set(hitIndex)
            // the highlight rides its own weight animation; the shared
            // helper keeps the chart hover dominant over any row hover
            syncHoverHighlight()
            // the already-mounted card follows the pointer in place; a
            // hover-index change re-renders and positions from the state
            placeTooltip()
          } catch { /* hover is best effort */ }
        }

        // The hover tooltip: DOM text with compact token amounts and exact
        // counters, riding the pointer (at its upper right, flipped to the
        // upper left when the
        // right side would overflow). Horizontally it stays clamped inside
        // the chart container; vertically it may rise past the chart into
        // the dialog's summary/legend area, floored by the visible dialog
        // top so it never spills out of the dialog. The inline style is
        // computed from the pointer state at render time; moves within one
        // slot follow the pointer imperatively through `placeTooltip`
        // without a re-render.
        const hoverDay = hoverIndex !== null && hoverIndex < days.length ? days[hoverIndex] : null
        if (hoverDay) lastHoverDay = hoverDay
        const tooltipDay = hoverDay || lastHoverDay
        const chartChildren = [h('canvas', {
          className: 'dtt-chart-canvas',
          'aria-hidden': 'true',
          ref: chartCanvasRef,
        })]
        // The tooltip element stays mounted (empty content while idle) so
        // the first hover can fade it in and a leave can fade it out: the
        // visible class toggles opacity/visibility only, while the inline
        // left/top keeps following the pointer without transition lag.
        const tooltipRow = (label, value, failure) => h('div', { className: 'dtt-tooltip-row' },
          h('span', { className: 'dtt-tooltip-label' }, label),
          h('span', { className: 'dtt-tooltip-value' + (failure ? ' dtt-tooltip-failure' : '') }, value),
        )
        const tooltipParts = tooltipDay === null || typeof tooltipDay !== 'object'
          ? null
          : {
            inputTokens: nonNegativeAmount(tooltipDay.inputTokens),
            cacheReadTokens: nonNegativeAmount(tooltipDay.cacheReadTokens),
            cacheWriteTokens: nonNegativeAmount(tooltipDay.cacheWriteTokens),
            outputTokens: nonNegativeAmount(tooltipDay.outputTokens),
          }
        // A zero-token day is known to be truly zero; a positive-token day
        // with no breakdown is a legacy row waiting for the background backfill.
        const tooltipDetailKnown = tooltipParts !== null && dayBreakdownKnown(tooltipDay)
        const size = tooltipMetrics
        const placement = tooltipPlacement(
          pointerState.x,
          pointerState.y,
          size.width,
          size.height,
          pointerState.width,
          pointerState.height,
          TOOLTIP_GAP,
          pointerState.minTop,
        )
        chartChildren.push(h('div', {
          className: hoverDay ? 'dtt-tooltip dtt-tooltip-visible' : 'dtt-tooltip',
          ref: tooltipRef,
          style: placement
            ? { left: `${placement.left}px`, top: `${placement.top}px` }
            : { left: '0px', top: '0px' },
        },
        ...(tooltipDay ? [
          h('div', { className: 'dtt-tooltip-date' },
            tooltipDay.date === todayKey
              ? t('todayDate', { d: format.formatMonthDay(tooltipDay.date) })
              : format.formatMonthDay(tooltipDay.date),
          ),
          tooltipRow(t('colTokens'), format.formatCompact(tooltipDay.tokens)),
          ...(tooltipDetailKnown
            ? [
              tooltipRow(t('tooltipInputMiss'), format.formatCompact(tooltipParts.inputTokens)),
              tooltipRow(t('tooltipInputHit'), format.formatCompact(tooltipParts.cacheReadTokens)),
              ...(tooltipParts.cacheWriteTokens > 0
                ? [tooltipRow(t('tooltipCacheWrite'), format.formatCompact(tooltipParts.cacheWriteTokens))]
                : []),
              tooltipRow(t('tooltipOutput'), format.formatCompact(tooltipParts.outputTokens)),
              tooltipRow(t('tooltipCacheHitRate'), formatRatePercent(cacheHitRateOf(tooltipDay))),
            ]
            : [
              h('div', { className: 'dtt-tooltip-note' }, t('tooltipBackfilling')),
            ]),
          h('div', { className: 'dtt-tooltip-divider', 'aria-hidden': 'true' }),
          tooltipRow(t('colCalls'), format.formatExact(tooltipDay.calls)),
          tooltipRow(t('colSuccess'), format.formatExact(tooltipDay.success)),
          tooltipRow(t('colFailure'), format.formatExact(tooltipDay.failure), true),
        ] : []),
        ))

        const chartBlock = h('div', {
          className: 'dtt-chart',
          ref: chartBlockRef,
          onPointerMove: chartPointer,
          onPointerDown: chartPointer,
          onPointerLeave: () => {
            // keep the pointer coordinates: the card fades out in place —
            // clearing them here would snap it to (0,0) mid-transition
            hoverStore.set(null)
            // fall back to a hovered details row, or fade out to zero weights
            syncHoverHighlight()
          },
        },
        ...chartChildren,
        )

        const legend = h('div', { className: 'dtt-legend' },
          h('span', { className: 'dtt-legend-item' },
            h('span', { className: 'dtt-legend-swatch', 'aria-hidden': 'true' }),
            t('legendTokens'),
          ),
          h('span', { className: 'dtt-legend-item' },
            h('span', { className: 'dtt-legend-line', 'aria-hidden': 'true' }),
            t('legendCalls'),
          ),
        )

        // Chart view: chart (or the all-zero empty state). It stays mounted
        // in the details view, hidden with [hidden], so the chart canvas
        // keeps its ResizeObserver for the whole open lifecycle. The legend
        // lives in the card head beside the view-switch button.
        const weekChart = h('div', {
          className: 'dtt-week-chart',
          hidden: expanded,
        },
        weekAllZero
          ? h('div', { className: 'dtt-empty-week' }, t('weekEmpty'))
          : chartBlock,
        )

        // Details view: lists the 7 days newest first and gives the hidden
        // chart canvas an accessible, exact-data equivalent.
        const detailRows = days.map((day) => day).reverse()
        const detailsCard = expanded
          ? h('div', { className: 'dtt-details-card' },
            h('div', { className: 'dtt-details-scroll' },
              h('table', { className: 'dtt-table' },
                h('thead', null, h('tr', null,
                  h('th', { scope: 'col' }, t('colDate')),
                  h('th', { scope: 'col', className: 'dtt-th-num' }, t('colTokens')),
                  h('th', { scope: 'col', className: 'dtt-th-num' }, t('tooltipInputMiss')),
                  h('th', { scope: 'col', className: 'dtt-th-num' }, t('tooltipInputHit')),
                  h('th', { scope: 'col', className: 'dtt-th-num' }, t('tooltipCacheWrite')),
                  h('th', { scope: 'col', className: 'dtt-th-num' }, t('tooltipOutput')),
                  h('th', { scope: 'col', className: 'dtt-th-num' }, t('tooltipCacheHitRate')),
                  h('th', { scope: 'col', className: 'dtt-th-num' }, t('colCalls')),
                  h('th', { scope: 'col', className: 'dtt-th-num' }, t('colSuccess')),
                  h('th', { scope: 'col', className: 'dtt-th-num' }, t('colFailure')),
                  h('th', { scope: 'col', className: 'dtt-th-num' }, t('colRate')),
                )),
                h('tbody', null, ...detailRows.map((day) => {
                  const isToday = day.date === todayKey
                  const hasFailure = dayAmount(day, 'failure') > 0
                  const dayRate = percentText(dayAmount(day, 'success'), dayAmount(day, 'failure'))
                  const breakdownKnown = dayBreakdownKnown(day)
                  const inputMiss = dayAmount(day, 'inputTokens')
                  const inputHit = dayAmount(day, 'cacheReadTokens')
                  const cacheWrite = dayAmount(day, 'cacheWriteTokens')
                  const output = dayAmount(day, 'outputTokens')
                  const cacheRateText = breakdownKnown ? formatRatePercent(cacheHitRateOf(day)) : '—'
                  return h('tr', {
                    key: day.date,
                    ...(isToday ? { className: 'dtt-tr-today' } : {}),
                  },
                  h('td', { className: 'dtt-td-date' },
                    h('span', { className: 'dtt-td-date-text' }, format.formatMonthDay(day.date)),
                    ...(isToday ? [h('span', { className: 'dtt-today-chip' }, t('todayMark'))] : []),
                  ),
                  h('td', { className: 'dtt-td-num dtt-td-tokens' }, format.formatExact(day.tokens)),
                  h('td', { className: 'dtt-td-num' }, breakdownKnown ? format.formatExact(inputMiss) : '—'),
                  h('td', { className: 'dtt-td-num' }, breakdownKnown ? format.formatExact(inputHit) : '—'),
                  h('td', { className: 'dtt-td-num' }, breakdownKnown ? format.formatExact(cacheWrite) : '—'),
                  h('td', { className: 'dtt-td-num' }, breakdownKnown ? format.formatExact(output) : '—'),
                  h('td', { className: 'dtt-td-num dtt-td-rate' }, cacheRateText),
                  h('td', { className: 'dtt-td-num' }, format.formatExact(day.calls)),
                  h('td', { className: 'dtt-td-num' }, format.formatExact(day.success)),
                  h('td', { className: 'dtt-td-num ' + (hasFailure ? 'dtt-td-failure' : 'dtt-td-zero') }, format.formatExact(day.failure)),
                  h('td', { className: 'dtt-td-num dtt-td-rate' }, dayRate),
                  )
                })),
                h('tfoot', null, h('tr', null,
                  h('th', { scope: 'row' }, t('tableTotal')),
                  h('td', { className: 'dtt-td-num dtt-td-tokens' }, format.formatExact(totalTokens)),
                  h('td', { className: 'dtt-td-num' }, totalBreakdownKnown ? format.formatExact(totalInputMiss) : '—'),
                  h('td', { className: 'dtt-td-num' }, totalBreakdownKnown ? format.formatExact(totalInputHit) : '—'),
                  h('td', { className: 'dtt-td-num' }, totalBreakdownKnown ? format.formatExact(totalCacheWrite) : '—'),
                  h('td', { className: 'dtt-td-num' }, totalBreakdownKnown ? format.formatExact(totalOutput) : '—'),
                  h('td', { className: 'dtt-td-num dtt-td-rate' }, totalBreakdownKnown
                    ? formatRatePercent(cacheHitRate(totalInputMiss, totalInputHit, totalCacheWrite))
                    : '—'),
                  h('td', { className: 'dtt-td-num' }, format.formatExact(totalCalls)),
                  h('td', { className: 'dtt-td-num' }, format.formatExact(totalSuccess)),
                  h('td', { className: 'dtt-td-num ' + (totalFailure > 0 ? 'dtt-td-failure' : 'dtt-td-zero') }, format.formatExact(totalFailure)),
                  h('td', { className: 'dtt-td-num dtt-td-rate' }, weekRateText),
                )),
              ),
            ),
          )
          : null

        const weekSection = h('section', {
          className: 'dtt-week dtt-rise dtt-d5',
          'aria-label': t(expanded ? 'tableTitle' : 'trendTitle'),
        },
        h('div', { className: 'dtt-week-head' },
          h('div', { className: 'dtt-week-heading' },
            h('h3', { className: 'dtt-week-title' }, t(expanded ? 'tableTitle' : 'trendTitle')),
            h('p', { className: 'dtt-week-subtitle' }, t(expanded ? 'tableSubtitle' : 'trendSubtitle')),
          ),
          h('div', { className: 'dtt-week-actions' },
            ...(expanded ? [] : [legend]),
            detailsButton,
          ),
        ),
        h('div', { id: WEEK_BODY_ID, className: 'dtt-week-body' },
          weekChart,
          ...(expanded ? [detailsCard] : []),
        ),
        )

        const meta = h('div', { className: 'dtt-meta dtt-rise dtt-d5' },
          ready && snapshot.stale ? h('span', { className: 'dtt-stale' }, t('stale')) : null,
          h('span', { className: 'dtt-updated' }, ready ? t('updatedAt', { time: clock }) : '—'),
        )

        const dialog = h('div', {
          className: 'dtt-dialog dtt-rise dtt-d0',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          tabIndex: -1,
          ref: dialogRef,
        },
        header,
        statsSection,
        weekSection,
        h('footer', { className: 'dtt-modal-foot' },
          h('p', { className: 'dtt-scope' }, t('scope')),
          meta,
        ),
        )
        return h('div', overlayProps, dialog)
      }
    }

    return {
      createModalComponent,
      wireDialogLifecycle,
      createIndexStore,
      chartXLabels,
      tooltipPlacement,
      tooltipMinTop,
      cacheHitRate,
      cacheHitRateOf,
      dayBreakdownKnown,
      bandNext,
      TOOLTIP_GAP,
      CHART_HEIGHT,
      MIN_FIT_SCALE,
      computeFitScale,
      fitDialogToViewport,
      WEEK_BODY_ID,
    }
  },
})
