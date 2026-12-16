/**
 * Pure token formatting for the today-tokens bundle: no React, no DOM, no
 * locale text — the components wrap these numbers in their own templates.
 *
 * Chunk `client.format.js`.
 * @module dsh-today-tokens/client.format
 */

window.__ModuleLoader__.load({
  id: 'dsh-today-tokens',
  chunk: 'client.format.js',
  factory() {
    /** Group an integer with `,` thousands separators, independent of locale. */
    function group(value) {
      return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    }

    /**
     * Scale a divided value the way `dsh-usage` does: >=100 renders as an
     * integer, >=10 keeps one decimal, below that two decimals — and
     * trailing zeros disappear in the number's own string form.
     */
    function trimScale(value) {
      let rounded
      if (value >= 100) rounded = Math.round(value)
      else if (value >= 10) rounded = Math.round(value * 10) / 10
      else rounded = Math.round(value * 100) / 100
      return String(rounded)
    }

    /** The unit ladder of the wide display, mirroring `dsh-usage`. */
    const COMPACT_LADDER = [
      [1e6, 1e3, 'k'],
      [1e9, 1e6, 'M'],
      [1e12, 1e9, 'B'],
      [Infinity, 1e12, 'B'],
    ]

    /** The M-suffixed compact form shared by the wide and rail displays. */
    function milliFormat(tokens) {
      const millions = tokens / 1e6
      const value = tokens >= 1e9 ? Math.round(millions) : Math.round(millions * 100) / 100
      return `${value}M`
    }

    /**
     * The numeric part of the wide sidebar row, in `dsh-usage`'s compact
     * form: raw below 1000, then `k`/`M`/`B` with trimmed decimals
     * (`12.3k`, `123k`, `1.23M`, `2.5B`).
     */
    function formatCompact(tokens) {
      if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return '0'
      if (tokens < 1000) return String(Math.round(tokens))
      for (const [bound, scale, suffix] of COMPACT_LADDER) {
        if (tokens < bound) return trimScale(tokens / scale) + suffix
      }
      return '0'
    }

    /**
     * The numeric part of the collapsed rail: only value + unit M, kept to a
     * width that fits 36px (`0M`, `0.5M`, `1.23M`, `2500M`).
     */
    function formatMilli(tokens) {
      if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return '0M'
      return milliFormat(tokens)
    }

    /** The exact value with thousands separators, for the hover title. */
    function formatExact(tokens) {
      if (typeof tokens !== 'number' || Number.isNaN(tokens)) return '0'
      if (!Number.isFinite(tokens)) return '∞'
      if (tokens <= 0) return '0'
      return group(tokens)
    }

    /**
     * The local clock time of a timestamp, as `HH:MM:SS` — the modal's
     * "updated at" stamp. Unusable values render as the em dash placeholder.
     */
    function formatClock(ms) {
      const date = typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms) : null
      if (date === null || Number.isNaN(date.getTime())) return '—'
      const two = (value) => String(value).padStart(2, '0')
      return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
    }

    return { formatCompact, formatMilli, formatExact, formatClock }
  },
})
