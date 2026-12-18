/**
 * Host half of the today-tokens bundle.
 *
 * It owns one durable, rebuildable ledger — per-session day partitions for the
 * recent display window under `<dshHome>/dsh-today-tokens/ledger.json`, with
 * day totals derived as their sum. A background single-flight reconcile keeps
 * it aligned with the host's session logs (incremental on valid v5 ledgers,
 * one full rebuild after a fresh/corrupt install or a v1-v4 migration), while
 * live `session/event` events update it immediately outside passes. The
 * owner-only GET route serves the in-memory snapshot; it only waits for
 * initialization on a fresh/corrupt ledger with no old data to show.
 * @module dsh-today-tokens
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

import { eventTotals } from './host/ledger.js'
import { makeTodayRoute } from './host/routes.js'
import { TodayTokensLedger } from './host/store.js'

export const name = 'dsh-today-tokens'

/**
 * The route family needs the web server only: the route declares
 * `auth: 'required'`, so WebServer's route-level admission decides before the
 * handler runs. The optional session services are looked up through `ctx.get`,
 * not injected: a host without them simply has no session-log reconcile, and
 * the plugin still serves the ledger and live events.
 */
export const inject = ['webServer']

/** How many times the startup waits for the optional session services to appear. */
const SERVICE_RETRY_LIMIT = 10

/** Delay between those checks; the session tree can start after this plugin. */
const SERVICE_RETRY_DELAY_MS = 500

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
 * @param options - optional `ledgerOptions` / service-wait overrides for tests.
 */
export function apply(ctx, options = {}) {
  const directory = join(resolveDshHome(), 'dsh-today-tokens')
  const ledgerOptions = options && typeof options === 'object'
    ? (options.ledgerOptions !== undefined ? options.ledgerOptions : options)
    : {}
  const ledger = new TodayTokensLedger(join(directory, 'ledger.json'), ledgerOptions)
  try {
    ledger.load()
  } catch (error) {
    // load() is defensive, but a ledger that cannot be prepared still must
    // not fail activation: the route serves the in-memory snapshot from here.
    console.warn(TAG, 'failed to load the ledger', error)
  }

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
      ledger.recordLive(id, event.seq, totals.tokens, totals.success, totals.failure, eventTimeOf(event), totals)
    } catch (error) {
      console.warn(TAG, 'usage listener failed', error)
    }
  })

  ctx.effect(() => {
    const serviceRetryLimit = options && typeof options.serviceRetryLimit === 'number'
      ? options.serviceRetryLimit
      : SERVICE_RETRY_LIMIT
    const serviceRetryDelayMs = options && typeof options.serviceRetryDelayMs === 'number'
      ? options.serviceRetryDelayMs
      : SERVICE_RETRY_DELAY_MS
    ledger.start(() => {
      let controller
      let query
      try {
        controller = typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined
        query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
      } catch {
        controller = undefined
        query = undefined
      }
      return { controller, query }
    }, { serviceRetryLimit, serviceRetryDelayMs })
    return () => {
      try {
        ledger.dispose()
      } catch (error) {
        console.warn(TAG, 'failed to dispose the ledger', error)
      }
    }
  }, 'dsh-today-tokens: reconcile')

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
