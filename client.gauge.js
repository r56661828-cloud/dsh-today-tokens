/**
 * The canvas gauge of the dashboard modal: pure math and draw calls over a
 * context-like object, no React, no DOM lookup. The colors are read from the
 * shell's theme tokens by the caller and passed in, so dark/light follow the
 * app and this chunk stays free of any style decision.
 *
 * Chunk `client.gauge.js`.
 * @module dsh-today-tokens/client.gauge
 */

window.__ModuleLoader__.load({
  id: 'dsh-today-tokens',
  chunk: 'client.gauge.js',
  factory() {
    /** The theme tokens the gauge needs, with the CSS custom property names. */
    const COLOR_TOKENS = {
      success: '--dsw-alias-state-success-primary',
      error: '--dsw-alias-state-error-primary',
      track: '--dsw-alias-interactive-bg-hover',
      text: '--dsw-alias-label-tertiary',
    }

    /** Last-resort arc colors when a token is missing (canvas only). */
    const FALLBACK_COLORS = {
      success: '#12c48b',
      error: '#e5484d',
      track: 'rgba(128, 128, 128, 0.25)',
      text: 'rgba(128, 128, 128, 0.6)',
    }

    /**
     * The success fraction of the day's calls.
     * @param success - successful call count.
     * @param failure - failed call count.
     * @returns a 0..1 fraction, or `null` when nothing was called at all.
     */
    function successRate(success, failure) {
      const total = success + failure
      if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) return null
      const rate = success / total
      return Math.min(1, Math.max(0, rate))
    }

    /**
     * Read the gauge colors from a token resolver (typically
     * `getComputedStyle(...).getPropertyValue`), trimming results and
     * falling back per token.
     * @param read - `(cssVariableName) => string`.
     * @returns `{ success, error, track, text }`.
     */
    function resolveGaugeColors(read) {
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
     * Draw the dashboard gauge ring.
     *
     * One full track circle, then the success arc from the top; the failure
     * remainder (when any) follows in the error color. Round caps, a few
     * radial tick marks, no animation here — the component drives redraws.
     * @param ctx - canvas 2D context (or anything with the same calls).
     * @param size - rendered box size in CSS pixels.
     * @param rate - 0..1 success fraction, or `null` for "no calls".
     * @param colors - `{ success, error, track, text }`.
     */
    function drawGauge(ctx, size, rate, colors) {
      const box = typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : 132
      const cx = box / 2
      const cy = box / 2
      const lineWidth = Math.max(6, Math.round(box * 0.055))
      const radius = cx - lineWidth / 2 - 2
      const start = -Math.PI / 2 // from the top, clockwise
      const fullCircle = Math.PI * 2

      ctx.clearRect(0, 0, box, box)

      // tick marks: a subtle ring of spokes under the arcs
      ctx.beginPath()
      for (let step = 0; step < 24; step += 1) {
        const angle = start + (fullCircle * step) / 24
        ctx.moveTo(cx + Math.cos(angle) * (radius - lineWidth * 0.9), cy + Math.sin(angle) * (radius - lineWidth * 0.9))
        ctx.lineTo(cx + Math.cos(angle) * (radius - lineWidth * 1.5), cy + Math.sin(angle) * (radius - lineWidth * 1.5))
      }
      ctx.strokeStyle = colors.text
      ctx.lineWidth = 1
      ctx.stroke()

      // the full track
      ctx.beginPath()
      ctx.lineCap = 'round'
      ctx.lineWidth = lineWidth
      ctx.strokeStyle = colors.track
      ctx.arc(cx, cy, radius, 0, fullCircle)
      ctx.stroke()

      if (rate !== null && rate !== undefined && typeof rate === 'number' && Number.isFinite(rate)) {
        const clamped = Math.min(1, Math.max(0, rate))
        // the failure remainder sits under the success arc's end
        const failureShare = 1 - clamped
        if (failureShare > 0.0001 && colors.error) {
          ctx.beginPath()
          ctx.strokeStyle = colors.error
          ctx.arc(cx, cy, radius, start + fullCircle * clamped, start + fullCircle)
          ctx.stroke()
        }
        if (clamped > 0.0001) {
          ctx.beginPath()
          ctx.strokeStyle = colors.success
          ctx.arc(cx, cy, radius, start, start + fullCircle * clamped)
          ctx.stroke()
        }
      }
    }

    return { COLOR_TOKENS, successRate, resolveGaugeColors, drawGauge }
  },
})
