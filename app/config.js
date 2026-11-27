/*
 * Lafiya capture app - single configuration file.
 *
 * The only thing a deployment changes. Stage 2 (the health-system push) points
 * SYNC_ENDPOINT at its own endpoint without touching app logic; nothing else in
 * this file is read by the capture app.
 *
 * Loaded by the page and, through importScripts(), by the service worker, so it
 * is written as a classic script that attaches to `self`.
 *
 * Note: the default is root-relative, exactly as the ticket specifies. A build
 * served from a sub-path must set a sub-path value here (e.g. "./api/sessions");
 * nothing else in the app assumes either form.
 */
self.LAFIYA_CONFIG = {
  SYNC_ENDPOINT: "/api/sessions",

  // An entry is retried for as long as it is unsent: never permanently parked.
  // This number no longer stops retries; it is only the point where the list
  // starts telling the volunteer the entry has been tried many times.
  SHOW_ATTEMPTS_AFTER: 5,

  // A POST that has not answered by this time is abandoned and counts as a
  // failed attempt. Without it a stalled connection freezes every later send.
  SYNC_TIMEOUT_MS: 20000,

  // Sessions sent in one POST.
  SYNC_BATCH_SIZE: 10,
};
