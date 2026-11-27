/*
 * Lafiya capture app - on-phone storage.
 *
 * IndexedDB, two object stores:
 *   "sessions"  the captured sessions, indexed on sync_status.
 *   "drafts"    one record, the form as it is being typed. Never sent.
 *
 * Classic script (no bundler): it attaches LafiyaDB to `self`, so the page and
 * the service worker can both use it through importScripts().
 *
 * Record shape (the five capture fields, then bookkeeping):
 *   id                  string  UUID v4, primary key
 *   client_age_group    string
 *   method_discussed    string
 *   concerns_text       string
 *   decision            string
 *   stockout_indicator  boolean
 *   created_at          string  ISO 8601
 *   synced_at           string | null  ISO 8601, set only after a confirmed send
 *   sync_status         "pending" | "synced"    ("failed" only on rows written by
 *                               version 1; those are moved back to "pending" on
 *                               upgrade, because an unsent entry is never
 *                               permanently parked)
 *   sync_attempts       number  failed POST attempts so far, for display only
 *
 * Draft shape (its own store, so it can never be listed or sent as a session):
 *   id          string  always "current"
 *   fields      object  the five capture fields as currently typed
 *   updated_at  string  ISO 8601
 */
(function (global) {
  "use strict";

  var DB_NAME = "lafiya-sessions";
  var DB_VERSION = 2;
  var STORE = "sessions";
  var STATUS_INDEX = "sync_status";
  var DRAFT_STORE = "drafts";
  var DRAFT_ID = "current";

  var dbPromise = null;

  function createStores(db) {
    if (!db.objectStoreNames.contains(STORE)) {
      var store = db.createObjectStore(STORE, { keyPath: "id" });
      // Kept for the background-sync queries: find everything still pending.
      store.createIndex(STATUS_INDEX, "sync_status", { unique: false });
    }
    if (!db.objectStoreNames.contains(DRAFT_STORE)) {
      db.createObjectStore(DRAFT_STORE, { keyPath: "id" });
    }
  }

  /**
   * Version 1 could set an entry to "failed" after five attempts, which no later
   * run ever looked at again. Nothing is parked permanently any more, so every
   * such row is moved back to "pending" once, during the upgrade.
   */
  function releaseParkedSessions(request) {
    var transaction = request.transaction;
    if (!transaction || !transaction.objectStoreNames.contains(STORE)) return;
    var cursorRequest = transaction.objectStore(STORE).openCursor();
    cursorRequest.onsuccess = function () {
      var cursor = cursorRequest.result;
      if (!cursor) return;
      var record = cursor.value;
      if (record && record.sync_status === "failed") {
        record.sync_status = "pending";
        cursor.update(record);
      }
      cursor.continue();
    };
  }

  function open() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise(function (resolve, reject) {
      if (!global.indexedDB) {
        reject(new Error("IndexedDB is not available in this browser"));
        return;
      }

      var request = global.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = function () {
        createStores(request.result);
        releaseParkedSessions(request);
      };

      request.onsuccess = function () {
        resolve(request.result);
      };

      request.onerror = function () {
        reject(request.error || new Error("IndexedDB could not be opened"));
      };
    });

    return dbPromise;
  }

  function tx(mode, storeName, work) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var transaction = db.transaction(storeName, mode);
        var store = transaction.objectStore(storeName);
        var result;
        try {
          result = work(store, transaction);
        } catch (error) {
          reject(error);
          return;
        }
        transaction.oncomplete = function () {
          if (result && result.error) {
            reject(result.error);
            return;
          }
          resolve(result && result.value !== undefined ? result.value : result);
        };
        transaction.onerror = function () {
          reject(transaction.error || new Error("IndexedDB transaction failed"));
        };
        transaction.onabort = function () {
          reject(transaction.error || new Error("IndexedDB transaction aborted"));
        };
      });
    });
  }

  function uuid() {
    if (global.crypto && typeof global.crypto.randomUUID === "function") {
      return global.crypto.randomUUID();
    }
    // Fallback for older WebViews: RFC 4122 version 4 from getRandomValues.
    var bytes = new Uint8Array(16);
    if (global.crypto && global.crypto.getRandomValues) {
      global.crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    var hex = [];
    for (var j = 0; j < 16; j += 1) hex.push((bytes[j] + 0x100).toString(16).slice(1));
    return (
      hex.slice(0, 4).join("") + "-" + hex.slice(4, 6).join("") + "-" +
      hex.slice(6, 8).join("") + "-" + hex.slice(8, 10).join("") + "-" +
      hex.slice(10, 16).join("")
    );
  }

  /**
   * Store one captured session as pending.
   * @param {object} fields the five capture fields
   * @param {string} [id] an id chosen by the caller before the write, so that a
   *   second press of the same button cannot mint a second record
   * @returns {Promise<object>} the stored record
   */
  function addSession(fields, id) {
    var record = {
      id: id || uuid(),
      client_age_group: fields.client_age_group,
      method_discussed: fields.method_discussed,
      concerns_text: fields.concerns_text,
      decision: fields.decision,
      stockout_indicator: fields.stockout_indicator,
      created_at: new Date().toISOString(),
      synced_at: null,
      sync_status: "pending",
      sync_attempts: 0,
    };

    return tx("readwrite", STORE, function (store) {
      store.add(record);
      return { value: record };
    });
  }

  function getSession(id) {
    return tx("readonly", STORE, function (store) {
      var request = store.get(id);
      var box = { value: null };
      request.onsuccess = function () {
        box.value = request.result || null;
      };
      return box;
    });
  }

  function listSessions() {
    return tx("readonly", STORE, function (store) {
      var request = store.getAll();
      var box = { value: [] };
      request.onsuccess = function () {
        box.value = (request.result || []).sort(function (a, b) {
          return String(a.created_at).localeCompare(String(b.created_at));
        });
      };
      return box;
    });
  }

  function listByStatus(status) {
    return tx("readonly", STORE, function (store) {
      var request = store.index(STATUS_INDEX).getAll(status);
      var box = { value: [] };
      request.onsuccess = function () {
        box.value = (request.result || []).sort(function (a, b) {
          return String(a.created_at).localeCompare(String(b.created_at));
        });
      };
      return box;
    });
  }

  /**
   * Replace a record's sync bookkeeping fields.
   * @param {string} id
   * @param {object} changes e.g. { sync_status: "synced", synced_at: "...", sync_attempts: 1 }
   * @returns {Promise<object>} the updated record
   */
  function updateSyncState(id, changes) {
    return tx("readwrite", STORE, function (store) {
      var request = store.get(id);
      var box = { value: null };
      request.onsuccess = function () {
        var record = request.result;
        if (!record) {
          box.error = new Error("No session with id " + id);
          return;
        }
        Object.keys(changes).forEach(function (key) {
          record[key] = changes[key];
        });
        store.put(record);
        box.value = record;
      };
      return box;
    });
  }

  function clearAll() {
    return tx("readwrite", STORE, function (store) {
      store.clear();
      return { value: true };
    });
  }

  /* ---------- the draft: the form as it is being typed ---------- */

  /**
   * Keep the half-typed form on the phone. The five fields are stored nested
   * under `fields`, so a draft can never be read as a session or sent as one.
   */
  function saveDraft(fields) {
    return tx("readwrite", DRAFT_STORE, function (store) {
      store.put({
        id: DRAFT_ID,
        fields: fields,
        updated_at: new Date().toISOString(),
      });
      return { value: true };
    });
  }

  /** @returns {Promise<{id:string, fields:object, updated_at:string}|null>} */
  function getDraft() {
    return tx("readonly", DRAFT_STORE, function (store) {
      var request = store.get(DRAFT_ID);
      var box = { value: null };
      request.onsuccess = function () {
        box.value = request.result || null;
      };
      return box;
    });
  }

  function clearDraft() {
    return tx("readwrite", DRAFT_STORE, function (store) {
      store.delete(DRAFT_ID);
      return { value: true };
    });
  }

  global.LafiyaDB = {
    DB_NAME: DB_NAME,
    DB_VERSION: DB_VERSION,
    STORE: STORE,
    STATUS_INDEX: STATUS_INDEX,
    DRAFT_STORE: DRAFT_STORE,
    open: open,
    addSession: addSession,
    getSession: getSession,
    listSessions: listSessions,
    listByStatus: listByStatus,
    updateSyncState: updateSyncState,
    clearAll: clearAll,
    saveDraft: saveDraft,
    getDraft: getDraft,
    clearDraft: clearDraft,
    uuid: uuid,
  };
})(self);
