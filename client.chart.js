/**
 * The near-7-days chart of the dashboard modal: pure math and draw calls
 * over a context-like object, no React, no DOM lookup, no locale text. Bars
 * are the tokens (left axis), the polyline with dots is the request count
 * (right axis); the colors are read from the shell's theme tokens by the
 * caller and passed in, so dark/light follow the app and this chunk stays
 * free of any style decision.
 *
 * Chunk `client.chart.js`.
 * @module dsh-today-tokens/client.chart
 */

window.__ModuleLoader__.load({
  id: 'dsh-today-tokens',
  chunk: 'client.chart.js',
  factory() {
    /** The theme tokens the chart needs, with the CSS custom property names. */
    const COLOR_TOKENS = {
      bar: '--dsw-alias-state-business-primary',
      line: '--dsw-alias-label-primary',
      grid: '--dsw-alias-border-l2',
      text: '--dsw-alias-label-tertiary',
      hover: '--dsw-alias-interactive-bg-hover',
    }

    /** Last-resort colors when a token is missing (canvas only). */
    const FALLBACK_COLORS = {
      bar: '#3b82f6',
      line: 'rgba(128, 128, 128, 0.9)',
      grid: 'rgba(128, 128, 128, 0.25)',
      text: 'rgba(128, 128, 128, 0.6)',
      hover: 'rgba(128, 128, 128, 0.12)',
    }

    /** The plot-area margins: room for the y tick labels and the x date row. */
    const MARGINS = { top: 12, right: 52, bottom: 24, left: 52 }

    /**
     * Read the chart colors from a token resolver (typically
     * `getComputedStyle(...).getPropertyValue`), trimming results and
     * falling back per token.
     * @param read - `(cssVariableName) => string`.
     * @returns `{ bar, line, grid, text, hover }`.
     */
    function resolveChartColors(read) {
      const colors = {}
      for (const [key, token] of Object.entries(COLOR_TOKENS)) {
        let value = ''
        try {
          value = typeof read === 'function' ? String(read(token) || '').trim() : ''
        } catch {
          value = ''
        }
        colors[key] = value !== '' ? value : FALLBACK_COLORS[key]
      }
      return colors
    }

    /**
     * The smallest "nice" axis maximum that covers `value`: a 1/2/5 ladder
     * step of the surrounding power of ten. Zero, negative and non-finite
     * values fall back to 1, so an all-zero window still yields a finite,
     * positive axis with no division hazards downstream.
     * @param value - the window maximum, anything.
     */
    function niceMax(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 1
      if (value < 1) return 1
      const exponent = Math.floor(Math.log10(value))
      const base = Math.pow(10, exponent)
      const scaled = value / base
      for (const step of [1, 2, 5, 10]) {
        if (scaled <= step + 1e-12) return step * base
      }
      return 10 * base
    }

    /** Clamp a numeric value into a finite non-negative number (else 0). */
    function amount(value) {
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
    }

    /**
     * Compute the full chart geometry for one window.
     *
     * Bars sit per day slot with the day's tokens, the polyline points at the
     * slot centers carry the request count, four horizontal grid lines
     * segment both axes, and each slot records its span for hit-testing.
     * Everything is finite for any input: an empty or all-zero window still
     * produces a valid (if degenerate) geometry.
     * @param width - canvas CSS width.
     * @param height - canvas CSS height.
     * @param days - the `days` rows, oldest first.
     * @returns the geometry: `{ width, height, plot, slots, bars, line,
     *   gridLines, tokenMax, callMax }`; `bars`/`line`/`slots` index with the
     *   day order, `gridLines` carries both axis values per line.
     */
    function layoutChart(width, height, days) {
      const w = typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : 320
      const h = typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : 180
      const list = Array.isArray(days) ? days : []
      const count = list.length
      const plot = {
        x: MARGINS.left,
        y: MARGINS.top,
        w: Math.max(1, w - MARGINS.left - MARGINS.right),
        h: Math.max(1, h - MARGINS.top - MARGINS.bottom),
      }
      let maxTokens = 0
      let maxCalls = 0
      for (const day of list) {
        if (day === null || typeof day !== 'object') continue
        maxTokens = Math.max(maxTokens, amount(day.tokens))
        maxCalls = Math.max(maxCalls, amount(day.calls))
      }
      const tokenMax = niceMax(maxTokens)
      const callMax = niceMax(maxCalls)
      const slotW = count > 0 ? plot.w / count : plot.w
      const slots = []
      const bars = []
      const line = []
      for (let index = 0; index < count; index += 1) {
        const day = list[index] !== null && typeof list[index] === 'object' ? list[index] : {}
        const slotX = plot.x + slotW * index
        slots.push({ x: slotX, w: slotW, center: slotX + slotW / 2 })
        const tokens = amount(day.tokens)
        const tokensHeight = plot.h * (tokens / tokenMax)
        bars.push({
          x: slotX + slotW * 0.18,
          w: slotW * 0.64,
          y: plot.y + plot.h - tokensHeight,
          h: tokensHeight,
          value: tokens,
          index,
        })
        const calls = amount(day.calls)
        line.push({
          x: slotX + slotW / 2,
          y: plot.y + plot.h - plot.h * (calls / callMax),
          value: calls,
          index,
        })
      }
      const gridLines = []
      for (let step = 0; step < 4; step += 1) {
        const fraction = step / 3
        gridLines.push({
          y: plot.y + plot.h - plot.h * fraction,
          tokens: tokenMax * fraction,
          calls: callMax * fraction,
        })
      }
      return { width: w, height: h, plot, slots, bars, line, gridLines, tokenMax, callMax }
    }

    /**
     * Map an x position to the day slot under it.
     * @param geometry - a `layoutChart` result.
     * @param x - pointer x in canvas CSS pixels.
     * @returns the day index, or `null` when the point is outside every slot.
     */
    function hitTestDay(geometry, x) {
      if (geometry === null || typeof geometry !== 'object' || !Array.isArray(geometry.slots)) return null
      if (typeof x !== 'number' || !Number.isFinite(x)) return null
      for (let index = 0; index < geometry.slots.length; index += 1) {
        const slot = geometry.slots[index]
        if (x >= slot.x && x < slot.x + slot.w) return index
      }
      return null
    }

    /** The default y tick label: a plain rounded integer, locale-free. */
    function plainTick(value) {
      return String(Math.round(typeof value === 'number' && Number.isFinite(value) ? value : 0))
    }

    /**
     * Draw the whole chart on a context-like object.
     *
     * Order: hover reference band, grid lines, bars, polyline, dots, then
     * the axis tick labels and the x date row. With `hoverIndex`, the hovered
     * day is highlighted — a band behind its slot, its bar full opacity while
     * the others dim, its dot enlarged — and with no hover everything renders
     * at full strength. Never throws and never produces NaN coordinates.
     * @param ctx - canvas 2D context (or anything with the same calls).
     * @param geometry - a `layoutChart` result.
     * @param days - the `days` rows, oldest first (drives nothing but
     *   consistency here; the geometry already carries the values).
     * @param options - `labels` (`{ left, right }` tick formatters plus a
     *   `days` array of x label strings), `hoverIndex`, `colors`.
     */
    function drawChart(ctx, geometry, days, options = {}) {
      if (!ctx || geometry === null || typeof geometry !== 'object') return
      const opts = options !== null && typeof options === 'object' ? options : {}
      const colors = opts.colors !== null && typeof opts.colors === 'object' ? opts.colors : {}
      const labels = opts.labels !== null && typeof opts.labels === 'object' ? opts.labels : {}
      const hoverIndex = typeof opts.hoverIndex === 'number' && Number.isInteger(opts.hoverIndex)
        && opts.hoverIndex >= 0 && opts.hoverIndex < geometry.slots.length
        ? opts.hoverIndex
        : null
      const barColor = colors.bar || FALLBACK_COLORS.bar
      const lineColor = colors.line || FALLBACK_COLORS.line
      const gridColor = colors.grid || FALLBACK_COLORS.grid
      const textColor = colors.text || FALLBACK_COLORS.text
      const hoverColor = colors.hover || FALLBACK_COLORS.hover
      const plot = geometry.plot

      ctx.clearRect(0, 0, geometry.width, geometry.height)

      // the hovered day's vertical reference band, behind everything
      if (hoverIndex !== null && geometry.slots[hoverIndex]) {
        const slot = geometry.slots[hoverIndex]
        ctx.fillStyle = hoverColor
        ctx.fillRect(slot.x, plot.y, slot.w, plot.h)
      }

      // horizontal grid lines
      ctx.strokeStyle = gridColor
      ctx.lineWidth = 1
      for (const grid of geometry.gridLines) {
        ctx.beginPath()
        ctx.moveTo(plot.x, grid.y)
        ctx.lineTo(plot.x + plot.w, grid.y)
        ctx.stroke()
      }

      // the token bars; a hovered day stands out, the rest dim
      for (const bar of geometry.bars) {
        if (!(bar.w > 0)) continue
        ctx.globalAlpha = hoverIndex !== null && bar.index !== hoverIndex ? 0.35 : 1
        ctx.fillStyle = barColor
        ctx.fillRect(bar.x, bar.y, bar.w, bar.h)
      }
      ctx.globalAlpha = 1

      // the request polyline
      if (geometry.line.length > 1) {
        ctx.beginPath()
        for (let index = 0; index < geometry.line.length; index += 1) {
          const point = geometry.line[index]
          if (index === 0) ctx.moveTo(point.x, point.y)
          else ctx.lineTo(point.x, point.y)
        }
        ctx.strokeStyle = lineColor
        ctx.lineWidth = 2
        ctx.stroke()
      }

      // the request dots; the hovered one is enlarged
      for (const point of geometry.line) {
        ctx.beginPath()
        ctx.arc(point.x, point.y, point.index === hoverIndex ? 4 : 2.5, 0, Math.PI * 2)
        ctx.fillStyle = lineColor
        ctx.fill()
      }

      // axis tick labels, when the caller supplies formatters
      const leftTick = typeof labels.left === 'function' ? labels.left : null
      const rightTick = typeof labels.right === 'function' ? labels.right : null
      if (leftTick !== null || rightTick !== null) {
        ctx.font = '10px sans-serif'
        for (const grid of geometry.gridLines) {
          const baseline = grid.y + 3
          if (leftTick !== null) {
            ctx.fillStyle = textColor
            ctx.textAlign = 'right'
            ctx.fillText(leftTick(grid.tokens), plot.x - 6, baseline)
          }
          if (rightTick !== null) {
            ctx.fillStyle = textColor
            ctx.textAlign = 'left'
            ctx.fillText(rightTick(grid.calls), plot.x + plot.w + 6, baseline)
          }
        }
      }

      // the x date row
      if (Array.isArray(labels.days)) {
        ctx.fillStyle = textColor
        ctx.textAlign = 'center'
        ctx.font = '10px sans-serif'
        for (let index = 0; index < geometry.slots.length; index += 1) {
          const label = typeof labels.days[index] === 'string' ? labels.days[index] : ''
          const slot = geometry.slots[index]
          ctx.fillText(label, slot.center, geometry.height - 6)
        }
      }
    }

    return {
      COLOR_TOKENS,
      FALLBACK_COLORS,
      MARGINS,
      niceMax,
      resolveChartColors,
      layoutChart,
      hitTestDay,
      drawChart,
      plainTick,
    }
  },
})
