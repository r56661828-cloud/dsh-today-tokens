/**
 * The browser-side store for today's tokens: one GET of the host route on
 * mount, every 15 seconds while mounted, and immediately whenever the page
 * turns visible. Failures keep the last good value and never surface.
 *
 * Chunk `client.store.js`. Pure state, no React.
 * @module dsh-today-tokens/client.store
 */

window.__ModuleLoader__.load({
  id: 'dsh-today-tokens',
  chunk: 'client.store.js',
  factory() {
    /** Host route (root-absolute, mirrors the host constant). */
    const TODAY_URL = '/api/dsh-today-tokens/today'

    /** Default refresh cadence. */
    const REFRESH_INTERVAL_MS = 15000

    /** Whether a string is a `YYYY-MM-DD` calendar key. */
    function isDayKeyText(key) {
      return typeof key === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(key)
    }

    /**
     * Parse the route's `days` array into chart-ready rows: date strings are
     * validated, amounts must be finite non-negative numbers (anything else
     * counts as 0), `calls` falls back to `success + failure` when missing,
     * the four token breakdown fields default to 0, and the rows are sorted
     * oldest → newest. A non-array body yields `null`
     * so the modal can degrade to its empty state instead of guessing.
     * @param raw - the `body.days` value, anything.
     * @returns the parsed rows or `null`.
     */
    function parseDays(raw) {
      if (!Array.isArray(raw)) return null
      const rows = []
      for (const item of raw) {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
        if (!isDayKeyText(item.date)) continue
        const number = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
        const success = number(item.success)
        const failure = number(item.failure)
        rows.push({
          date: item.date,
          tokens: number(item.tokens),
          inputTokens: number(item.inputTokens),
          cacheReadTokens: number(item.cacheReadTokens),
          cacheWriteTokens: number(item.cacheWriteTokens),
          outputTokens: number(item.outputTokens),
          calls: number(item.calls) || success + failure,
          success,
          failure,
        })
      }
      rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      return rows
    }

    /** Whether two parsed `days` rows carry exactly the same values. */
    function daysEqual(a, b) {
      if (a === b) return true
      if (a === null || b === null || !Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
      for (let index = 0; index < a.length; index += 1) {
        const left = a[index]
        const right = b[index]
        if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
        for (const field of ['date', 'tokens', 'inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'calls', 'success', 'failure']) {
          if (left[field] !== right[field]) return false
        }
      }
      return true
    }

    /**
     * @param options - `fetchImpl`, `url`, `intervalMs`, `doc` — all
     *   injectable for tests; defaults fit the web GUI.
     * @returns an external store: `getSnapshot` / `subscribe` / `start` /
     *   `stop` / `refresh`.
     */
    function createTodayTokensStore(options = {}) {
      const fetchImpl = options.fetchImpl !== undefined ? options.fetchImpl
        : typeof fetch === 'function' ? fetch : null
      const url = options.url || TODAY_URL
      const intervalMs = options.intervalMs || REFRESH_INTERVAL_MS
      const doc = options.doc !== undefined ? options.doc
        : typeof document !== 'undefined' ? document : undefined

      const listeners = new Set()
      let snapshot = {
        status: 'loading',
        tokens: null,
        inputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        outputTokens: null,
        calls: null,
        success: null,
        failure: null,
        date: null,
        days: null,
        updatedAt: null,
        stale: false,
      }
      let timer = null
      let onVisibility = null
      let requestSeq = 0

      function getSnapshot() {
        return snapshot
      }

      function subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }

      function emit(next) {
        const before = snapshot
        if (next.status === before.status && next.tokens === before.tokens && next.calls === before.calls
          && next.inputTokens === before.inputTokens && next.cacheReadTokens === before.cacheReadTokens
          && next.cacheWriteTokens === before.cacheWriteTokens && next.outputTokens === before.outputTokens
          && next.success === before.success && next.failure === before.failure && next.date === before.date
          && next.updatedAt === before.updatedAt && next.stale === before.stale
          && daysEqual(next.days, before.days)) return
        snapshot = next
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch (error) {
            console.warn('[dsh-today-tokens] snapshot listener failed', error)
          }
        }
      }

      /** One GET; a failure marks the last good value stale and stays put. */
      async function refresh() {
        if (!fetchImpl) return
        const seq = ++requestSeq
        try {
          const response = await fetchImpl(url, { credentials: 'same-origin', cache: 'no-store' })
          if (!response || response.ok !== true) throw new Error('bad response')
          const body = await response.json()
          if (!body || body.ok !== true) throw new Error('bad body')
          if (seq !== requestSeq) return
          const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
          const amount = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
          emit({
            status: 'ready',
            tokens: number(body.tokens),
            inputTokens: amount(body.inputTokens),
            cacheReadTokens: amount(body.cacheReadTokens),
            cacheWriteTokens: amount(body.cacheWriteTokens),
            outputTokens: amount(body.outputTokens),
            calls: number(body.calls),
            success: number(body.success),
            failure: number(body.failure),
            date: typeof body.date === 'string' ? body.date : null,
            days: parseDays(body.days),
            updatedAt: Date.now(),
            stale: false,
          })
        } catch {
          // keep the previous snapshot; once data exists, flag it as stale.
          // An older request must not touch the state owned by a newer one.
          if (seq !== requestSeq) return
          if (snapshot.status === 'ready') emit({ ...snapshot, stale: true })
        }
      }

      function start() {
        if (timer !== null) return
        void refresh()
        timer = setInterval(() => {
          if (doc && doc.visibilityState !== undefined && doc.visibilityState !== 'visible') return
          void refresh()
        }, intervalMs)
        if (typeof timer.unref === 'function') timer.unref()
        if (doc && typeof doc.addEventListener === 'function') {
          onVisibility = () => {
            if (doc.visibilityState === 'visible') void refresh()
          }
          doc.addEventListener('visibilitychange', onVisibility)
        }
      }

      function stop() {
        if (timer !== null) {
          clearInterval(timer)
          timer = null
        }
        if (onVisibility !== null && doc && typeof doc.removeEventListener === 'function') {
          doc.removeEventListener('visibilitychange', onVisibility)
        }
        onVisibility = null
      }

      return { getSnapshot, subscribe, start, stop, refresh, intervalMs }
    }

    /**
     * The shared open state of the dashboard modal: the sidebar row toggles
     * it, the modal reads it and closes it. A plain external store like the
     * data store, minus the polling.
     * @returns `{ getSnapshot, subscribe, toggle, close }`.
     */
    function createOpenStore() {
      const listeners = new Set()
      let open = false

      function emit() {
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch (error) {
            console.warn('[dsh-today-tokens] open listener failed', error)
          }
        }
      }

      return {
        getSnapshot: () => open,
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        toggle() {
          open = !open
          emit()
        },
        close() {
          if (!open) return
          open = false
          emit()
        },
      }
    }

    return { TODAY_URL, REFRESH_INTERVAL_MS, createTodayTokensStore, createOpenStore }
  },
})
