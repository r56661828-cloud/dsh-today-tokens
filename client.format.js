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

    /** The M-suffixed compact form shared by the wide and rail displays. */
    function milliFormat(tokens) {
      const millions = tokens / 1e6
      const value = tokens >= 1e9 ? Math.round(millions) : Math.round(millions * 100) / 100
      return `${value}M`
    }

    /**
     * The 亿 form shared by the wide and rail displays: strictly above
     * 100M (100000000), scaled by 1e8 with the same trimmed rounding as
     * `trimScale` (`1.31亿`, `25亿`, `10000亿`).
     */
    function yiFormat(tokens) {
      return trimScale(tokens / 1e8) + '亿'
    }

    /**
     * The numeric part of the wide sidebar row, in `dsh-usage`'s compact
     * form: raw below 1000, `k`/`M` up to and including 100M with trimmed
     * decimals (`12.3k`, `123k`, `1.23M`, `100M`), and 亿 strictly above
     * 100M (`1.31亿`, `2亿`, `25亿`).
     */
    function formatCompact(tokens) {
      if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return '0'
      if (tokens > 1e8) return yiFormat(tokens)
      if (tokens < 1000) return String(Math.round(tokens))
      if (tokens < 1e6) return trimScale(tokens / 1e3) + 'k'
      return trimScale(tokens / 1e6) + 'M'
    }

    /**
     * The numeric part of the collapsed rail: only value + unit, M up to
     * and including 100M (`0M`, `0.5M`, `1.23M`, `100M`) and 亿 strictly
     * above 100M (`1.31亿`, `25亿`).
     */
    function formatMilli(tokens) {
      if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return '0M'
      if (tokens > 1e8) return yiFormat(tokens)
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

    /**
     * The `MM-DD` label of a `YYYY-MM-DD` calendar key.
     *
     * The key is split textually — `new Date('YYYY-MM-DD')` parses as UTC and
     * can shift a day across time zones, so it is never used here. Unusable
     * values render as the em dash placeholder.
     * @param dateKey - `YYYY-MM-DD` bucket, or anything.
     */
    function formatMonthDay(dateKey) {
      if (typeof dateKey !== 'string') return '—'
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
      if (match === null) return '—'
      const month = Number(match[2])
      const day = Number(match[3])
      if (!(month >= 1 && month <= 12) || !(day >= 1 && day <= 31)) return '—'
      // impossible calendar dates (e.g. 2026-02-30) are degraded too
      const check = new Date(Date.UTC(Number(match[1]), month - 1, day))
      if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return '—'
      return `${match[2]}-${match[3]}`
    }

    /**
     * A signed percentage change against yesterday's value.
     *
     * Returns `null` when there is no positive usable baseline (yesterday had
     * no usage), otherwise one decimal place with trailing `.0` trimmed and a
     * leading `+` for positive changes (`+13.3%`, `-50%`, `0%`). A missing or
     * non-finite current value reads as 0 so the result never contains NaN.
     * @param current - today's amount, anything.
     * @param previous - yesterday's baseline amount, anything.
     * @returns the formatted delta, or `null` without a baseline.
     */
    function formatSignedDelta(current, previous) {
      if (typeof previous !== 'number' || !Number.isFinite(previous) || previous <= 0) return null
      const now = typeof current === 'number' && Number.isFinite(current) ? current : 0
      const rounded = Math.round(((now - previous) / previous) * 1000) / 10
      if (rounded === 0) return '0%'
      return (rounded > 0 ? '+' : '') + rounded.toFixed(1).replace(/\.0$/, '') + '%'
    }

    return { formatCompact, formatMilli, formatExact, formatClock, formatMonthDay, formatSignedDelta }
  },
})
