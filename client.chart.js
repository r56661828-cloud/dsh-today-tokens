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
      line: '--dsw-alias-state-done-primary',
      grid: '--dsw-alias-border-l2',
      text: '--dsw-alias-label-tertiary',
      hover: '--dsw-alias-interactive-bg-hover',
    }

    /** Last-resort colors when a token is missing (canvas only). */
    const FALLBACK_COLORS = {
      bar: '#3b82f6',
      line: '#7c3aed',
      grid: 'rgba(128, 128, 128, 0.25)',
      text: 'rgba(128, 128, 128, 0.6)',
      hover: 'rgba(128, 128, 128, 0.12)',
    }

    /** The plot-area margins: room for the y tick labels and the x date row. */
    const MARGINS = { top: 12, right: 52, bottom: 24, left: 52 }

    /** How long a bar's hover emphasis color transition runs, in ms. */
    const HOVER_FADE_MS = 300

    /** How long the shadow band slides between slots, in milliseconds. */
    const HOVER_BAND_MS = 200

    /** How long the open/return chart draw-in runs, in milliseconds. */
    const CHART_DRAW_MS = 900

    /** One frame interval: the first drawn frame's elapsed clock cap. */
    const HOVER_FIRST_FRAME_MS = 16

    /** How much the hovered bar's color lifts (per channel multiplier). */
    const HOVER_BAR_LIFT = 0.1

    /** The request-dot radii: idle vs fully hovered slot. */
    const DOT_RADIUS_MIN = 2.5
    const DOT_RADIUS_MAX = 4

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
     * The smallest "nice" axis step not below `raw`, on the
     * 1/2/2.5/5/10 × 10^e ladder. Below base 10 the 2.5 rung is skipped so
     * steps never become fractions, and the step never drops under 1;
     * zero, negative and non-finite inputs fall back to 1.
     * @param raw - the desired step size, anything.
     * @returns a finite integer step >= 1.
     */
    function niceStep(raw) {
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 1
      const exponent = Math.floor(Math.log10(raw))
      const base = Math.pow(10, exponent)
      const scaled = raw / base
      // base 1 (exponent <= 0) must not use 2.5: 2.5/7.5 are not integers
      const ladder = exponent >= 1 ? [1, 2, 2.5, 5, 10] : [1, 2, 5, 10]
      for (const factor of ladder) {
        if (scaled <= factor + 1e-12) return Math.max(1, factor * base)
      }
      return Math.max(1, 10 * base)
    }

    /** The shared interval counts the two axes may choose between. */
    const AXIS_INTERVALS = [3, 4, 5]

    /**
     * One axis for a chosen interval count: `step = niceStep(maxValue / T)`
     * and `max = step * T`; an empty axis keeps `step = 1`, `max = T` so its
     * ticks stay positive integers.
     */
    function axisForMax(maxValue, intervals) {
      if (!(maxValue > 0)) return { step: 1, max: intervals }
      let step = niceStep(maxValue / intervals)
      let max = step * intervals
      if (!Number.isFinite(step) || !Number.isFinite(max) || !(max > 0)) {
        // extreme finite maxima can overflow the nice ladder; keep the axis
        // finite and still covering the data rather than emitting Infinity
        step = maxValue / intervals
        max = step * intervals
        if (!Number.isFinite(step) || !Number.isFinite(max)) {
          step = 1
          max = intervals
        }
      }
      return { step, max }
    }

    /**
     * Pick the shared interval count (3, 4 or 5, so 4–6 grid lines) for both
     * axes: for each candidate, the axis with `max > 0` scores
     * `axisMax / maxValue` (unused headroom at the top); the smallest total
     * wins, ties choosing the smaller interval count. Empty axes get step 1
     * and max = T, and an all-zero window deterministically picks T = 3.
     * @param maxTokens - largest token day value, anything.
     * @param maxCalls - largest call day value, anything.
     * @returns `{ intervals, tokenStep, tokenMax, callStep, callMax }`.
     */
    function computeAxisScale(maxTokens, maxCalls) {
      const tokenPeak = amount(maxTokens)
      const callPeak = amount(maxCalls)
      let best = null
      for (const intervals of AXIS_INTERVALS) {
        const tokenAxis = axisForMax(tokenPeak, intervals)
        const callAxis = axisForMax(callPeak, intervals)
        let score = 0
        if (tokenPeak > 0) score += tokenAxis.max / tokenPeak
        if (callPeak > 0) score += callAxis.max / callPeak
        if (best === null || score < best.score - 1e-12) {
          best = {
            intervals,
            score,
            tokenStep: tokenAxis.step,
            tokenMax: tokenAxis.max,
            callStep: callAxis.step,
            callMax: callAxis.max,
          }
        }
      }
      return {
        intervals: best.intervals,
        tokenStep: best.tokenStep,
        tokenMax: best.tokenMax,
        callStep: best.callStep,
        callMax: best.callMax,
      }
    }

    /** Clamp a numeric value into a finite non-negative number (else 0). */
    function amount(value) {
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
    }

    /**
     * Compute the full chart geometry for one window.
     *
     * Bars sit per day slot with the day's tokens, the polyline points at the
     * slot centers carry the request count, a shared set of 3–5 nice integer
     * intervals (4–6 horizontal grid lines) segments both axes, and each slot
     * records its span for hit-testing.
     * Everything is finite for any input: an empty or all-zero window still
     * produces a valid (if degenerate) geometry.
     * @param width - canvas CSS width.
     * @param height - canvas CSS height.
     * @param days - the `days` rows, oldest first.
     * @returns the geometry: `{ width, height, plot, slots, bars, line,
     *   gridLines, intervals, tokenStep, tokenMax, callStep, callMax }`;
     *   `bars`/`line`/`slots` index with the day order, `gridLines` carries
     *   both axis values per line from baseline to top.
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
      const axis = computeAxisScale(maxTokens, maxCalls)
      const { intervals, tokenStep, tokenMax, callStep, callMax } = axis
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
      for (let index = 0; index <= intervals; index += 1) {
        const fraction = index / intervals
        gridLines.push({
          y: plot.y + plot.h - plot.h * fraction,
          tokens: tokenStep * index,
          calls: callStep * index,
        })
      }
      return { width: w, height: h, plot, slots, bars, line, gridLines, intervals, tokenStep, tokenMax, callStep, callMax }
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
     * The hover-highlight target weights, one per day slot: `1` under the
     * hovered slot, `0` elsewhere. A missing/out-of-range index targets
     * all zeros (the fade-out); an unusable count targets nothing.
     * @param count - the number of day slots.
     * @param index - the hovered slot index, or null for no hover.
     * @returns one weight per slot, each in `[0, 1]`.
     */
    function hoverWeightTargets(count, index) {
      const total = Number.isInteger(count) && count > 0 ? count : 0
      if (total === 0) return []
      const weights = new Array(total).fill(0)
      if (typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < total) {
        weights[index] = 1
      }
      return weights
    }

    /**
     * Interpolate two weight arrays slot by slot, clamping the progress
     * into `[0, 1]` and every weight into `[0, 1]` (non-finite values read
     * as 0; the shorter list pads with zeros). A mid-flight retarget just
     * interpolates from the current weights, so the motion never jumps.
     * @param from - the weights to start from.
     * @param to - the weights to arrive at.
     * @param progress - `0` = from, `1` = to, in between interpolated.
     * @returns one interpolated weight per slot.
     */
    function interpolateHoverWeights(from, to, progress) {
      const source = Array.isArray(from) ? from : []
      const target = Array.isArray(to) ? to : []
      const total = Math.max(source.length, target.length)
      const p = typeof progress === 'number' && Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0
      const read = (list, i) => {
        const value = list[i]
        return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
      }
      const weights = []
      for (let i = 0; i < total; i += 1) {
        const a = read(source, i)
        const b = read(target, i)
        weights.push(a + (b - a) * p)
      }
      return weights
    }

    /**
     * The hover fade easing: easeOutCubic — progress is visible from the
     * very first frames (no dead start like a smoothstep's zero-slope
     * origin) and settles gently towards 1.
     * @param progress - the raw animation progress, clamped into `[0, 1]`.
     * @returns the eased progress.
     */
    function easeHover(progress) {
      const p = typeof progress === 'number' && Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0
      return 1 - Math.pow(1 - p, 3)
    }

    /**
     * The first drawn frame's elapsed-time cap: a blocked main thread (a
     * React re-render, a long task) between the pointer event and the
     * first rAF must not swallow the fade — the frame reads as at most one
     * frame interval. Non-finite/negative values read as 0.
     * @param elapsed - milliseconds since the animation started.
     * @returns the elapsed capped into `[0, HOVER_FIRST_FRAME_MS]`.
     */
    function capFirstElapsed(elapsed) {
      return typeof elapsed === 'number' && Number.isFinite(elapsed) && elapsed >= 0
        ? Math.min(elapsed, HOVER_FIRST_FRAME_MS)
        : 0
    }

    /**
     * The shadow band's slide easing: exponentialOut — extremely fast
     * start (the band is at its new slot almost immediately) with a long
     * gentle settle, like ECharts' `exponentialOut` updates.
     * @param progress - the raw animation progress, clamped into `[0, 1]`.
     * @returns the eased progress.
     */
    function easeBand(progress) {
      const p = typeof progress === 'number' && Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0
      if (p >= 1) return 1
      return 1 - Math.pow(2, -10 * p)
    }

    /**
     * The chart draw-in easing: cubic ease-out, matching the ECharts
     * default feel (fast start, gentle settle). Non-finite progress reads
     * as 0; the `0` and `1` endpoints are exact.
     * @param progress - the raw animation progress, clamped into `[0, 1]`.
     * @returns the eased progress.
     */
    function easeChartDraw(progress) {
      const p = typeof progress === 'number' && Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0
      return 1 - Math.pow(1 - p, 3)
    }

    /** A few named colors, enough for color-mix side arguments. */
    const NAMED_COLORS = {
      white: [255, 255, 255, 1],
      black: [0, 0, 0, 1],
      transparent: [0, 0, 0, 0],
    }

    /**
     * Bounded cache of parsed CSS colors, keyed by the trimmed color text.
     * Theme colors (typically `color-mix(in srgb, ...)`) are re-parsed on
     * every hover animation frame otherwise; 64 entries is more than enough
     * for the handful of chart tokens while staying safely bounded.
     */
    const COLOR_CHANNELS_CACHE_LIMIT = 64
    const colorChannelsCache = new Map()

    /** Read a cached parsed color, refreshing its LRU position. */
    function readColorCache(text) {
      if (!colorChannelsCache.has(text)) return undefined
      const value = colorChannelsCache.get(text)
      colorChannelsCache.delete(text)
      colorChannelsCache.set(text, value)
      return value
    }

    /** Store a parsed color (a private copy) with LRU eviction at the cap. */
    function writeColorCache(text, channels) {
      if (colorChannelsCache.has(text)) {
        colorChannelsCache.delete(text)
      } else if (colorChannelsCache.size >= COLOR_CHANNELS_CACHE_LIMIT) {
        const oldest = colorChannelsCache.keys().next().value
        colorChannelsCache.delete(oldest)
      }
      colorChannelsCache.set(text, channels === null ? null : channels.slice())
    }

    /**
     * Split on top-level commas only (paren-nested functions survive).
     * @param text - the text between a function's parentheses.
     * @returns the trimmed, non-empty top-level parts.
     */
    function splitTopLevel(text) {
      const parts = []
      let depth = 0
      let current = ''
      for (const char of text) {
        if (char === '(') depth += 1
        else if (char === ')') depth -= 1
        if (char === ',' && depth === 0) {
          parts.push(current)
          current = ''
        } else {
          current += char
        }
      }
      parts.push(current)
      return parts.map((part) => part.trim()).filter((part) => part !== '')
    }

    /**
     * Parse a CSS color into `[r, g, b, alpha]` channels: `#rgb`, `#rgba`,
     * `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()` (comma or space separated),
     * `color-mix(in srgb, ...)` with recursively parsed sides, and the
     * named `white`/`black`/`transparent`. Alpha is a `[0, 1]` float.
     * Anything unsupported (other color spaces, wrong arity, bad values)
     * parses to `null`.
     * @param color - a CSS color string.
     * @returns the channels, or `null` when unparsable.
     */
    function parseColorChannelsText(text) {
      const named = NAMED_COLORS[text.toLowerCase()]
      if (named) return named.slice()
      const hex = /^#([0-9a-f]+)$/i.exec(text)
      if (hex) {
        const digits = hex[1]
        if (digits.length === 3 || digits.length === 4) {
          const channels = [...digits].map((digit) => parseInt(digit + digit, 16))
          if (channels.length > 3) channels[3] = channels[3] / 15
          return channels
        } else if (digits.length === 6 || digits.length === 8) {
          const channels = []
          for (let index = 0; index < digits.length; index += 2) {
            channels.push(parseInt(digits.slice(index, index + 2), 16))
          }
          // hex alpha is a channel value: #rrggbbaa reads /255
          if (channels.length > 3) channels[3] = channels[3] / 255
          return channels
        }
        return null
      }
      const fn = /^rgba?\(\s*([^)]*)\)$/i.exec(text)
      if (fn) {
        const parts = fn[1].split(/[\s,]+/).filter((part) => part !== '')
        if (parts.length === 3 || parts.length === 4) {
          const values = parts.map((part) => Number(part))
          if (values.every((value) => Number.isFinite(value))) return values
        }
        return null
      }
      const mix = /^color-mix\(\s*in\s+srgb\s*,\s*(.*)\)\s*$/i.exec(text)
      if (mix) {
        const sides = splitTopLevel(mix[1])
        if (sides.length !== 2) return null
        const parsed = []
        for (const side of sides) {
          // an optional trailing percentage rides each side
          const match = /^(.*?)(?:\s+(-?[\d.]+)%)?$/i.exec(side)
          const colorText = match[1].trim()
          const pct = match[2] !== undefined ? Number(match[2]) : null
          if (pct !== null && (!Number.isFinite(pct) || pct < 0 || pct > 100)) return null
          const channels = parseColorChannels(colorText)
          if (!channels || channels.length < 3) return null
          parsed.push({ channels, pct })
        }
        let firstPct = parsed[0].pct
        let secondPct = parsed[1].pct
        if (firstPct === null && secondPct === null) {
          firstPct = 50
          secondPct = 50
        } else if (firstPct === null) {
          firstPct = 100 - secondPct
        } else if (secondPct === null) {
          secondPct = 100 - firstPct
        }
        const sum = firstPct + secondPct
        if (!(sum > 0)) return null
        // sum > 100 normalizes the weights; sum < 100 scales the result
        // alpha by the missing share (the CSS "transparent filler" rule)
        const alphaScale = sum > 100 ? 1 : sum / 100
        const weightA = (sum > 100 ? firstPct / sum : firstPct / 100)
        const weightB = (sum > 100 ? secondPct / sum : secondPct / 100)
        const alphaA = parsed[0].channels.length > 3 ? parsed[0].channels[3] : 1
        const alphaB = parsed[1].channels.length > 3 ? parsed[1].channels[3] : 1
        // premultiplied interpolation, like the CSS spec
        const denom = alphaA * weightA + alphaB * weightB
        if (!(denom > 0)) return [0, 0, 0, 0]
        const mixChannel = (index) => Math.round(
          (parsed[0].channels[index] * alphaA * weightA + parsed[1].channels[index] * alphaB * weightB) / denom,
        )
        const alpha = Math.min(1, denom * alphaScale)
        return [mixChannel(0), mixChannel(1), mixChannel(2), alpha]
      }
      return null
    }

    /**
     * Cached entry point for `parseColorChannelsText`: callers always get
     * a fresh copy so one caller's mutation can never poison the cache.
     * @param color - a CSS color string.
     * @returns the channels, or `null` when unparsable.
     */
    function parseColorChannels(color) {
      if (typeof color !== 'string') return null
      const text = color.trim()
      if (text === '') return null
      const cached = readColorCache(text)
      if (cached !== undefined) return cached === null ? null : cached.slice()
      const parsed = parseColorChannelsText(text)
      writeColorCache(text, parsed)
      return parsed === null ? null : parsed.slice()
    }

    /**
     * Lift a CSS color for the hovered bar's emphasis: each RGB channel
     * scales by `1 + HOVER_BAR_LIFT * weight` and clamps at 255; the alpha
     * survives. Parses `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`,
     * `rgb()`/`rgba()` (comma or space separated), `color-mix(in srgb, ...)`
     * (the shell's real theme tokens use it) and the named
     * `white`/`black`/`transparent`. An unusable color or a weight `<= 0`
     * (non-finite reads as 0) returns the input untouched.
     * @param color - a CSS color string (or anything — returned as-is).
     * @param weight - the emphasis weight in `[0, 1]`.
     * @returns the lifted color as `rgb(r, g, b)` / `rgba(r, g, b, a)`.
     */
    function emphasizeColor(color, weight) {
      if (typeof color !== 'string' || color === '') return color
      const w = typeof weight === 'number' && Number.isFinite(weight) ? Math.min(1, Math.max(0, weight)) : 0
      if (w <= 0) return color
      const channels = parseColorChannels(color)
      if (!channels || channels.length < 3) return color
      const lift = 1 + HOVER_BAR_LIFT * w
      const rgb = channels.slice(0, 3).map((channel) => Math.min(255, Math.round(channel * lift)))
      const alpha = channels.length > 3 ? channels[3] : 1
      return alpha === 1
        ? `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`
        : `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`
    }

    /**
     * Draw the whole chart on a context-like object.
     *
     * Order: hover reference band, grid lines, bars, polyline, dots, then
     * the axis tick labels and the x date row. The hover highlight is
     * weight driven, ECharts-style: with `hoverWeights` (the modal's
     * animated per-slot weights) the hovered bar's fill lifts through
     * `emphasizeColor` while every other bar and every alpha stays
     * untouched, and the dots' radius grows from 2.5 toward 4 with their
     * slot's weight. `hoverBand` `{ visible, position }` draws ONE
     * slot-wide shadow band over the series (after bars/dots, before the
     * labels) at a fractional slot position, so the modal can slide it
     * between categories. `hoverIndex` stays supported as the
     * snap path (it converts to a one-hot weight array), and with no
     * hover everything renders at full strength. Every draw call runs at
     * its own globalAlpha, reset afterwards. Never throws and never
     * produces NaN coordinates.
     * @param ctx - canvas 2D context (or anything with the same calls).
     * @param geometry - a `layoutChart` result.
     * @param days - the `days` rows, oldest first (drives nothing but
     *   consistency here; the geometry already carries the values).
     * @param options - `labels` (`{ left, right }` tick formatters plus a
     *   `days` array of x label strings), `hoverIndex` (legacy snap),
     *   `hoverWeights` (per-slot `[0, 1]`, wins over `hoverIndex`),
     *   `hoverBand` (`{ visible, position }`, one shadow band), `colors`,
     *   `progress` (the draw-in fraction, clamped into `[0, 1]`; missing or
     *   non-finite reads as 1 so a static chart always paints in full).
     *   With `progress` mid-flight the bars grow from the baseline, the
     *   polyline sweeps left-to-right (its last segment interpolated to the
     *   reveal x) and dots appear once the sweep passes them; the grid,
     *   labels and hover band are always static.
     */
    function drawChart(ctx, geometry, days, options = {}) {
      if (!ctx || geometry === null || typeof geometry !== 'object') return
      const opts = options !== null && typeof options === 'object' ? options : {}
      const colors = opts.colors !== null && typeof opts.colors === 'object' ? opts.colors : {}
      const labels = opts.labels !== null && typeof opts.labels === 'object' ? opts.labels : {}
      const progress = typeof opts.progress === 'number' && Number.isFinite(opts.progress)
        ? Math.min(1, Math.max(0, opts.progress))
        : 1
      const hoverIndex = typeof opts.hoverIndex === 'number' && Number.isInteger(opts.hoverIndex)
        && opts.hoverIndex >= 0 && opts.hoverIndex < geometry.slots.length
        ? opts.hoverIndex
        : null
      // the animated weights win; the legacy hoverIndex converts to a
      // one-hot array; interpolateHoverWeights doubles as the normalizer
      // (clamps every entry into [0,1], pads missing slots with 0)
      const weights = Array.isArray(opts.hoverWeights)
        ? interpolateHoverWeights(opts.hoverWeights, [], 0)
        : hoverIndex !== null
          ? hoverWeightTargets(geometry.slots.length, hoverIndex)
          : []
      const weightAt = (index) => (index >= 0 && index < weights.length ? weights[index] : 0)
      const barColor = colors.bar || FALLBACK_COLORS.bar
      const lineColor = colors.line || FALLBACK_COLORS.line
      const gridColor = colors.grid || FALLBACK_COLORS.grid
      const textColor = colors.text || FALLBACK_COLORS.text
      const hoverColor = colors.hover || FALLBACK_COLORS.hover
      const plot = geometry.plot

      ctx.clearRect(0, 0, geometry.width, geometry.height)

      // horizontal grid lines
      ctx.strokeStyle = gridColor
      ctx.lineWidth = 1
      for (const grid of geometry.gridLines) {
        ctx.beginPath()
        ctx.moveTo(plot.x, grid.y)
        ctx.lineTo(plot.x + plot.w, grid.y)
        ctx.stroke()
      }

      // the token bars, ECharts-style: only the hovered bar's fill lifts
      // (through emphasizeColor), every other bar and every alpha keeps
      // its exact idle rendering. Mid-draw every bar grows from the
      // baseline (height scaled by progress), and progress 0 draws none.
      if (progress > 0) {
        const bottom = plot.y + plot.h
        for (const bar of geometry.bars) {
          if (!(bar.w > 0)) continue
          const weight = weightAt(bar.index)
          ctx.globalAlpha = 1
          ctx.fillStyle = weight > 0 ? emphasizeColor(barColor, weight) : barColor
          const height = bar.h * progress
          ctx.fillRect(bar.x, bottom - height, bar.w, height)
        }
      }
      ctx.globalAlpha = 1

      // the reveal x shared by the polyline sweep and the dots
      const revealX = plot.x + plot.w * progress

      // the request polyline, swept left-to-right: only segments up to
      // revealX draw, with the segment crossing it interpolated to revealX.
      // At progress 1 the original full path is drawn unchanged.
      if (geometry.line.length > 1 && progress > 0) {
        let path = null
        if (progress >= 1) {
          path = geometry.line
        } else {
          path = []
          for (let index = 0; index < geometry.line.length; index += 1) {
            const point = geometry.line[index]
            if (point.x <= revealX) {
              path.push(point)
              continue
            }
            const previous = index > 0 ? geometry.line[index - 1] : null
            if (previous && revealX > previous.x && point.x > previous.x) {
              const ratio = (revealX - previous.x) / (point.x - previous.x)
              path.push({ x: revealX, y: previous.y + (point.y - previous.y) * ratio })
            }
            break
          }
        }
        if (path.length > 1) {
          ctx.beginPath()
          for (let index = 0; index < path.length; index += 1) {
            const point = path[index]
            if (index === 0) ctx.moveTo(point.x, point.y)
            else ctx.lineTo(point.x, point.y)
          }
          ctx.strokeStyle = lineColor
          ctx.lineWidth = 2
          ctx.stroke()
        }
      }

      // the request dots, appearing once the sweep passes them; the
      // hovered slot's dot grows toward DOT_RADIUS_MAX
      for (const point of geometry.line) {
        if (point.x > revealX) continue
        const weight = weightAt(point.index)
        ctx.beginPath()
        ctx.arc(point.x, point.y, DOT_RADIUS_MIN + weight * (DOT_RADIUS_MAX - DOT_RADIUS_MIN), 0, Math.PI * 2)
        ctx.fillStyle = lineColor
        ctx.fill()
      }

      // the hover shadow band: ONE slot-wide column over the series,
      // riding a fractional slot position so the modal can slide it
      // between categories; sits above the bars/dots, below the labels
      const hoverBand = opts.hoverBand !== null && typeof opts.hoverBand === 'object' ? opts.hoverBand : {}
      const count = geometry.slots.length
      if (hoverBand.visible === true && count > 0) {
        const rawPosition = typeof hoverBand.position === 'number' && Number.isFinite(hoverBand.position)
          ? hoverBand.position
          : 0
        const position = Math.min(count - 1, Math.max(0, rawPosition))
        const firstSlot = geometry.slots[0]
        const step = count > 1 ? (geometry.slots[count - 1].x - firstSlot.x) / (count - 1) : 0
        ctx.globalAlpha = 1
        ctx.fillStyle = hoverColor
        ctx.fillRect(firstSlot.x + step * position, plot.y, firstSlot.w, plot.h)
        ctx.globalAlpha = 1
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
      niceStep,
      computeAxisScale,
      resolveChartColors,
      layoutChart,
      hitTestDay,
      drawChart,
      plainTick,
      hoverWeightTargets,
      interpolateHoverWeights,
      easeHover,
      capFirstElapsed,
      easeBand,
      easeChartDraw,
      emphasizeColor,
      HOVER_FADE_MS,
      HOVER_BAND_MS,
      HOVER_FIRST_FRAME_MS,
      HOVER_BAR_LIFT,
      CHART_DRAW_MS,
    }
  },
})
