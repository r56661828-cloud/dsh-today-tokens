/**
 * HTTP surface of the today-tokens ledger: one GET for today's snapshot.
 *
 * The route declares `auth: 'required'`, so the host's WebServer admission
 * decides before the handler runs; the handler only adds the one check the
 * host leaves to it — the peer must be the owner.
 * @module dsh-today-tokens/host/routes
 */

/** Root-absolute route path (also mirrored by the client). */
export const TODAY_ROUTE_PATH = '/api/dsh-today-tokens/today'

/**
 * Write one JSON response with the privacy headers every route shares.
 * @param res - node HTTP response.
 * @param status - HTTP status code.
 * @param value - JSON-serializable body.
 * @param headers - extra response headers.
 */
export function writeJson(res, status, value, headers = {}) {
  const payload = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'referrer-policy': 'no-referrer',
    'content-length': Buffer.byteLength(payload),
    ...headers,
  })
  res.end(payload)
}

/**
 * Whether a request was admitted for the deployment owner.
 * @param peer - peer passed to the handler.
 */
function isOwner(peer) {
  return peer !== null && typeof peer === 'object'
    && peer.principal !== null && typeof peer.principal === 'object'
    && peer.principal.kind === 'owner'
}

/**
 * The today read route.
 *
 * An initialized ledger is served immediately from the in-memory snapshot;
 * background reconcile is never awaited. Only a fresh/corrupt ledger with no
 * servable old data waits for initial readiness, and returns 503
 * `{ ok: false, error: 'initializing' }` if the safety timeout expires first.
 * @param ledger - the host token ledger.
 * @returns a `WebRoute` (exact path, auth required).
 */
export function makeTodayRoute(ledger) {
  return {
    kind: 'exact',
    auth: 'required',
    path: TODAY_ROUTE_PATH,
    handler: async (req, res, peer) => {
      if (!isOwner(peer)) {
        writeJson(res, 403, { ok: false, error: 'forbidden: owner access required' })
        return
      }
      if (req === null || typeof req !== 'object' || req.method !== 'GET') {
        writeJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      try {
        if (!ledger.isInitialized()) {
          try {
            await ledger.whenReady()
          } catch {
            /* readiness is a promise that cannot reject; defend anyway */
          }
          if (!ledger.isInitialized()) {
            writeJson(res, 503, { ok: false, error: 'initializing' }, { 'cache-control': 'no-store' })
            return
          }
        }
        const snapshot = ledger.snapshotToday()
        writeJson(res, 200, {
          ok: true,
          date: snapshot.date,
          tokens: snapshot.tokens,
          inputTokens: snapshot.inputTokens,
          cacheReadTokens: snapshot.cacheReadTokens,
          cacheWriteTokens: snapshot.cacheWriteTokens,
          outputTokens: snapshot.outputTokens,
          calls: snapshot.calls,
          success: snapshot.success,
          failure: snapshot.failure,
          days: snapshot.days,
        }, { 'cache-control': 'no-store' })
      } catch (error) {
        writeJson(res, 500, { ok: false, error: String(error && error.message ? error.message : error) })
      }
    },
  }
}
