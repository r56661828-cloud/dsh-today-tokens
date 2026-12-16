/**
 * Host half of the today-tokens bundle.
 *
 * It owns one durable ledger — today's token count per local calendar day —
 * under `<dshHome>/dsh-today-tokens/ledger.json`, serves today's bucket to
 * the browser through one owner-only GET route, and keeps the current day
 * full from two sources: a boot backfill that folds every assistant usage
 * event of today out of the session logs (fork-inherited events excluded),
 * and live `session/event` assistant messages from then on.
 * @module dsh-today-tokens
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

import { backfillRange } from './host/backfill.js'
import { eventTotals, localDateKey, shiftDateKey } from './host/ledger.js'
import { makeTodayRoute } from './host/routes.js'
import { TodayTokensLedger } from './host/store.js'

export const name = 'dsh-today-tokens'

/**
 * The route family needs the web server only: the route declares
 * `auth: 'required'`, so WebServer's route-level admission decides before the
 * handler runs. The optional session services are looked up through `ctx.get`,
 * not injected: a host without them simply has no backfill, and the plugin
 * still serves the ledger.
 */
export const inject = ['webServer']

/** Concurrent `readSession` calls during the backfill. */
const BACKFILL_CONCURRENCY = 3

/** How many times the backfill waits for the optional session services to appear. */
const BACKFILL_RETRY_LIMIT = 10

/** Delay between those checks; the session tree can start after this plugin. */
const BACKFILL_RETRY_DELAY_MS = 500

const TAG = '[dsh-today-tokens]'

/**
 * Resolve the DSH home directory.
 * @param env - environment map, injectable for tests.
 * @returns `DSH_HOME` when set, otherwise `~/.dsh`.
 */
export function resolveDshHome(env = process.env) {
  const configured = env && typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (configured !== '') return configured
  return join(homedir(), '.dsh')
}

/**
 * Mount the host half.
 * @param ctx - host plugin context with the web server.
 */
export function apply(ctx) {
  const directory = join(resolveDshHome(), 'dsh-today-tokens')
  const ledger = new TodayTokensLedger(join(directory, 'ledger.json'))
  try {
    ledger.load()
  } catch (error) {
    // load() is defensive, but a ledger that cannot be prepared still must
    // not fail activation: the route serves the in-memory snapshot from here.
    console.warn(TAG, 'failed to load the ledger', error)
  }
  // Enter backfill mode before any listener exists: live events arriving
  // during the backfill are queued and merged once it settles, so the
  // recomputed day bucket can never lose them.
  ledger.beginBackfill()

  ctx.effect(() => {
    let dispose
    try {
      dispose = ctx.webServer.register(makeTodayRoute(ledger))
    } catch (error) {
      console.warn(TAG, 'failed to register the today route', error)
      dispose = () => {}
    }
    return () => {
      try {
        dispose()
      } catch (error) {
        console.warn(TAG, 'failed to release the today route', error)
      }
    }
  }, 'dsh-today-tokens: today route')

  ctx.on('session/event', (session, event) => {
    // A listener that throws into the session pipeline would break live turns;
    // everything here is best effort and fully guarded.
    try {
      if (event === null || typeof event !== 'object') return
      const data = event.data
      const totals = eventTotals(event.type, data)
      if (totals === null) return // events outside the day's usage scope
      const id = session !== null && typeof session === 'object' && typeof session.id === 'string'
        ? session.id
        : null
      ledger.recordLive(id, event.seq, totals.tokens, totals.success, totals.failure, eventTimeOf(event))
    } catch (error) {
      console.warn(TAG, 'usage listener failed', error)
    }
  })

  ctx.effect(() => {
    const abort = new AbortController()
    const signal = abort.signal
    let timer = null
    let attempts = 0
    let settled = false

    // Settle exactly once: success overwrites the day bucket with the
    // recomputed total and merges the queued live events; failure keeps the
    // old bucket and merges them anyway. Either way the route's whenReady
    // resolves and the result lands on disk.
    const finish = (result) => {
      if (settled) return
      settled = true
      try {
        ledger.completeBackfill(result)
      } catch (error) {
        console.warn(TAG, 'failed to settle the backfill', error)
      }
    }

    const run = () => {
      timer = null
      if (signal.aborted) {
        finish({ ok: false })
        return
      }
      let controller
      let query
      try {
        controller = typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined
        query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
      } catch {
        controller = undefined
        query = undefined
      }
      if (!controller || !query) {
        // The session tree can start after this plugin; give it a moment,
        // then skip the backfill silently — the live listener keeps working.
        attempts += 1
        if (attempts <= BACKFILL_RETRY_LIMIT) {
          timer = setTimeout(run, BACKFILL_RETRY_DELAY_MS)
          if (timer !== null && typeof timer.unref === 'function') timer.unref()
        } else {
          finish({ ok: false })
        }
        return
      }
      // The window is pinned when the backfill starts: completing after
      // midnight must not overwrite the new day with yesterday's totals.
      const todayKey = localDateKey()
      const fromKey = shiftDateKey(todayKey, -6)
      void backfillRange({
        controller,
        query,
        fromKey,
        toKey: todayKey,
        signal,
        concurrency: BACKFILL_CONCURRENCY,
        log: (...parts) => console.warn(TAG, ...parts),
      })
        .then((result) => {
          finish({
            ok: result.ok === true,
            fromKey,
            toKey: todayKey,
            days: result.days,
            maxSeqBySession: result.maxSeqBySession,
          })
        })
        .catch((error) => {
          if (!signal.aborted) console.warn(TAG, 'backfill failed', error)
          finish({ ok: false })
        })
    }

    run()

    return () => {
      abort.abort()
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      finish({ ok: false })
      ledger.dispose()
    }
  }, 'dsh-today-tokens: backfill')

  ctx.effect(() => () => ledger.dispose(), 'dsh-today-tokens: ledger')
}

/**
 * The event's own time, so a record is bucketed by the local day it happened
 * on rather than the day the host happened to observe it.
 * @param event - the session event.
 * @returns a valid date; a missing or unusable `time` becomes now.
 */
function eventTimeOf(event) {
  const time = new Date(event.time)
  return Number.isNaN(time.getTime()) ? new Date() : time
}
