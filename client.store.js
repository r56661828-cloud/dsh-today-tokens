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
        calls: null,
        success: null,
        failure: null,
        date: null,
        updatedAt: null,
        stale: false,
      }
      let timer = null
      let onVisibility = null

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
          && next.success === before.success && next.failure === before.failure && next.date === before.date
          && next.updatedAt === before.updatedAt && next.stale === before.stale) return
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
        try {
          const response = await fetchImpl(url, { credentials: 'same-origin', cache: 'no-store' })
          if (!response || response.ok !== true) throw new Error('bad response')
          const body = await response.json()
          if (!body || body.ok !== true) throw new Error('bad body')
          const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
          emit({
            status: 'ready',
            tokens: number(body.tokens),
            calls: number(body.calls),
            success: number(body.success),
            failure: number(body.failure),
            date: typeof body.date === 'string' ? body.date : null,
            updatedAt: Date.now(),
            stale: false,
          })
        } catch {
          // keep the previous snapshot; once data exists, flag it as stale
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
