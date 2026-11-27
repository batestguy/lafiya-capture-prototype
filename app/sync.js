/*
 * Lafiya capture app - sending captured sessions to the sync endpoint.
 *
 * Shared by the page (app.js) and the service worker (sw.js) so there is one
 * definition of "sent". Classic script: attaches LafiyaSync to `self`.
 *
 * What "sent" means, implemented here and nowhere else:
 *   - an entry becomes "synced" only when the endpoint answers 2xx AND the body
 *     is JSON AND it reports `accepted` as a number at least as large as the
 *     batch that was posted. A 2xx that says anything else - an HTML page from a
 *     captive sign-in portal, a proxy notice, a static host's fallback page, a
 *     `{"accepted": 0}` - is a FAILED ATTEMPT, never a send.
 *   - every other outcome (network throw, timeout, non-2xx, unconfirmed 2xx)
 *     leaves the entry "pending" with one more failed attempt;
 *   - an entry is retried for as long as it is unsent. There is no permanent
 *     "failed" state and no attempt limit: the attempt count is kept for the
 *     list to display, not to decide anything.
 *   - nothing here is health-system specific. Stage 2 replaces the endpoint.
 */
(function (global) {
  "use strict";

  var config = global.LAFIYA_CONFIG || {};
  var ENDPOINT = config.SYNC_ENDPOINT || "/api/sessions";
  var TIMEOUT_MS = config.SYNC_TIMEOUT_MS || 20000;
  var BATCH_SIZE = config.SYNC_BATCH_SIZE || 10;

  var db = global.LafiyaDB;
  var inFlight = null;

  function toPayload(record) {
    return {
      id: record.id,
      client_age_group: record.client_age_group,
      method_discussed: record.method_discussed,
      concerns_text: record.concerns_text,
      decision: record.decision,
      stockout_indicator: record.stockout_indicator,
      created_at: record.created_at,
    };
  }

  function chunk(items, size) {
    var out = [];
    for (var i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
  }

  function markSynced(records) {
    var now = new Date().toISOString();
    return Promise.all(
      records.map(function (record) {
        return db.updateSyncState(record.id, {
          sync_status: "synced",
          synced_at: now,
        });
      })
    );
  }

  /**
   * Count one failed attempt. The status stays "pending" on every attempt: an
   * unsent entry must always be offered to the next run, however many times it
   * has already failed.
   */
  function markFailedAttempt(records) {
    return Promise.all(
      records.map(function (record) {
        return db.updateSyncState(record.id, {
          sync_attempts: (record.sync_attempts || 0) + 1,
          sync_status: "pending",
        });
      })
    );
  }

  /**
   * Does this answer confirm that the batch arrived?
   *
   * `accepted` has to be a number at least as large as the batch. Anything else
   * - a missing key, a string, a page of HTML, zero for a batch of two - is no
   * confirmation, and the entries stay unsent.
   */
  function confirms(batchLength, payload) {
    return Boolean(
      payload &&
        typeof payload.accepted === "number" &&
        isFinite(payload.accepted) &&
        payload.accepted >= batchLength
    );
  }

  /**
   * Send one batch.
   *
   * @returns {Promise<{ok:boolean, status:number, reason?:string}>}
   *   ok is true only on a confirmed send. A stalled request is abandoned after
   *   TIMEOUT_MS and comes back as ok:false with status 0 - a failed attempt,
   *   not an exception the caller has to catch.
   */
  function sendBatch(records) {
    var body = JSON.stringify({ sessions: records.map(toPayload) });
    var controller =
      typeof global.AbortController === "function" ? new global.AbortController() : null;
    var timer = null;

    if (controller) {
      timer = global.setTimeout(function () {
        controller.abort();
      }, TIMEOUT_MS);
    }

    function settle(result) {
      if (timer !== null) {
        global.clearTimeout(timer);
        timer = null;
      }
      return result;
    }

    var options = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body,
      // Never let a cached response stand in for a real answer.
      cache: "no-store",
      credentials: "same-origin",
    };
    if (controller) options.signal = controller.signal;

    return fetch(ENDPOINT, options).then(
      function (response) {
        if (!response.ok) {
          return settle({ ok: false, status: response.status, reason: "not-2xx" });
        }
        return response
          .json()
          .then(
            function (payload) {
              if (!confirms(records.length, payload)) {
                return { ok: false, status: response.status, reason: "unconfirmed" };
              }
              return { ok: true, status: response.status, accepted: payload.accepted };
            },
            function () {
              return { ok: false, status: response.status, reason: "unconfirmed" };
            }
          )
          .then(settle);
      },
      function () {
        // A network throw or an abort after TIMEOUT_MS. Both are a failed attempt.
        return settle({ ok: false, status: 0, reason: controller ? "no-answer" : "no-network" });
      }
    );
  }

  /**
   * One sender at a time across this origin: the page and the service worker can
   * both wake on the same reconnect, and a double POST would count a session
   * twice on the server. Web Locks is shared between the page and the worker;
   * where it is missing, the call simply runs unguarded.
   */
  function withLock(work) {
    var locks = global.navigator && global.navigator.locks;
    if (!locks || typeof locks.request !== "function") return work();
    return locks.request("lafiya-sync", { mode: "exclusive" }, work);
  }

  /**
   * Push every unsent session to the endpoint.
   *
   * @returns {Promise<{sent:number, failedAttempts:number, remaining:number,
   *                    lastStatus:(number|null), lastReason:(string|null)}>}
   */
  function syncPending() {
    // One run at a time in this context: the online event, "Sync now" and a
    // background-sync tick can all fire together.
    if (inFlight) return inFlight;

    inFlight = withLock(function () {
      return db
        .listByStatus("pending")
        .then(function (pending) {
          var summary = {
            sent: 0,
            failedAttempts: 0,
            remaining: 0,
            lastStatus: null,
            lastReason: null,
          };
          if (!pending.length) return summary;

          var batches = chunk(pending, BATCH_SIZE);
          return batches
            .reduce(function (chain, batch) {
              return chain.then(function () {
                return sendBatch(batch).then(function (result) {
                  summary.lastStatus = result.status;
                  summary.lastReason = result.reason || null;
                  if (result.ok) {
                    summary.sent += batch.length;
                    return markSynced(batch);
                  }
                  summary.failedAttempts += batch.length;
                  return markFailedAttempt(batch);
                });
              });
            }, Promise.resolve())
            .then(function () {
              return db.listByStatus("pending");
            })
            .then(function (stillPending) {
              summary.remaining = stillPending.length;
              return summary;
            });
        });
    }).finally(function () {
      inFlight = null;
    });

    return inFlight;
  }

  global.LafiyaSync = {
    ENDPOINT: ENDPOINT,
    TIMEOUT_MS: TIMEOUT_MS,
    syncPending: syncPending,
    toPayload: toPayload,
  };
})(self);
