/*
 * Lafiya capture app - the page.
 *
 * Saves a session to IndexedDB first, then tries to send. Three ways out of the
 * phone, in this order of who is awake:
 *   1. the page, immediately, when the phone has a network;
 *   2. the page again on the `online` event and on load;
 *   3. a background-sync tick, registered on submit while offline, handled by
 *      sw.js. Only Chrome-family browsers have it, so it is never the only path.
 * The "Send now" button is the always-available fallback.
 *
 * Two rules the volunteer can feel:
 *   - one press, one session. The Save button is disabled from the first press
 *     until the write has finished, and the id is minted before the write, so a
 *     double tap cannot store the same session twice.
 *   - what she has typed is never lost to a reload. The form is written to a
 *     draft record as she types, restored on load, and cleared only after a
 *     successful save. A draft is never sent.
 */
(function () {
  "use strict";

  var form = document.getElementById("capture-form");
  var formMessage = document.getElementById("form-message");
  var syncMessage = document.getElementById("sync-message");
  var syncButton = document.getElementById("sync-now");
  var saveButton = form.querySelector('button[type="submit"]');
  var list = document.getElementById("session-list");
  var emptyList = document.getElementById("empty-list");
  var counts = document.getElementById("counts");
  var banner = document.getElementById("connection-banner");

  var SYNC_TAG = "sync-sessions";
  var PERSIST_FLAG = "lafiya-storage-persisted-asked";
  var syncPending = self.LafiyaSync.syncPending;
  var db = self.LafiyaDB;

  // One save at a time: set before the write, cleared once it has settled.
  var saveInFlight = false;
  var draftWrite = Promise.resolve();

  /* ---------- connection banner ---------- */

  /**
   * What the bar says, in the volunteer's words rather than the machine's.
   * Offline: what happens to a session, not what is broken. Online: nothing -
   * the bar is cleared, because a permanent "online" notice stops being read.
   */
  function paintConnection() {
    if (navigator.onLine) {
      banner.textContent = "";
      banner.classList.remove("is-offline");
    } else {
      banner.textContent =
        "No network. Sessions are saved on this phone and sent when signal returns.";
      banner.classList.add("is-offline");
    }
  }

  /* ---------- the draft ---------- */

  function draftFields() {
    var stockout = form.querySelector('input[name="stockout_indicator"]:checked');
    return {
      client_age_group: form.elements.client_age_group.value,
      method_discussed: form.elements.method_discussed.value,
      concerns_text: form.elements.concerns_text.value,
      decision: form.elements.decision.value,
      stockout_indicator: stockout ? stockout.value : "",
    };
  }

  function draftIsEmpty(fields) {
    return (
      !fields.client_age_group &&
      !fields.method_discussed &&
      !fields.concerns_text &&
      !fields.decision &&
      !fields.stockout_indicator
    );
  }

  /**
   * Write the form as it stands to the draft store. Chained so two keystrokes
   * cannot write out of order; failures are ignored, because losing a draft is
   * not a reason to interrupt the volunteer.
   */
  function persistDraft() {
    var fields = draftFields();
    draftWrite = draftWrite
      .then(function () {
        return draftIsEmpty(fields) ? db.clearDraft() : db.saveDraft(fields);
      })
      .catch(function () {
        /* A draft that cannot be stored must not stop the form being used. */
      });
    return draftWrite;
  }

  function applyDraft(draft) {
    if (!draft || !draft.fields) return;
    var fields = draft.fields;
    if (fields.client_age_group) form.elements.client_age_group.value = fields.client_age_group;
    if (fields.method_discussed) form.elements.method_discussed.value = fields.method_discussed;
    if (typeof fields.concerns_text === "string") {
      form.elements.concerns_text.value = fields.concerns_text;
    }
    if (fields.decision) form.elements.decision.value = fields.decision;
    if (fields.stockout_indicator) {
      var radio = form.querySelector(
        'input[name="stockout_indicator"][value="' + fields.stockout_indicator + '"]'
      );
      if (radio) radio.checked = true;
    }
  }

  form.addEventListener("input", persistDraft);
  form.addEventListener("change", persistDraft);

  /* ---------- ask the phone to keep what it holds ---------- */

  /**
   * Ask for persistent storage once, and only once. A refusal changes nothing
   * the volunteer sees and blocks nothing; it only means the browser may clear
   * this site's data under pressure.
   */
  function requestPersistentStorage() {
    var asked = false;
    try {
      asked = self.localStorage.getItem(PERSIST_FLAG) === "1";
    } catch (error) {
      asked = false;
    }
    if (asked) return;
    if (!navigator.storage || typeof navigator.storage.persist !== "function") return;

    try {
      // Marked before the ask, so a reload mid-request cannot ask twice.
      self.localStorage.setItem(PERSIST_FLAG, "1");
    } catch (error) {
      /* Private modes can refuse localStorage; asking twice is harmless. */
    }

    navigator.storage
      .persist()
      .then(function (granted) {
        // The answer, recorded for whoever looks; nothing waits on it.
        self.LAFIYA_STORAGE_PERSISTED = Boolean(granted);
      })
      .catch(function () {
        self.LAFIYA_STORAGE_PERSISTED = false;
      });
  }

  /* ---------- the list ---------- */

  /**
   * The words for a state the phone has stored. The stored values do not
   * change - only what she reads does. "failed" is deliberately absent: nothing
   * is ever abandoned, an entry is only still waiting.
   */
  function statusWords(record) {
    if (record.sync_status === "synced") return { word: "Sent", tries: "" };
    if (record.sync_status === "failed") return { word: "Waiting to send", tries: "" };
    return {
      word: "On this phone",
      tries:
        record.sync_attempts > 0
          ? "tried " + record.sync_attempts + (record.sync_attempts === 1 ? " time" : " times")
          : "",
    };
  }

  /** What she reads after a save, always counting what is actually waiting. */
  function savedMessage(waiting) {
    if (waiting === 0) return "Saved on this phone. Nothing waiting to send.";
    return "Saved on this phone. " + waiting + " waiting to send.";
  }

  function countWaiting(records) {
    return records.filter(function (record) {
      return record.sync_status !== "synced";
    }).length;
  }

  /** How many entries are still on the phone. Read from storage, never counted up. */
  function waitingCount() {
    return db.listSessions().then(countWaiting);
  }

  function countsLine(records) {
    if (!records.length) return "No sessions captured yet.";
    var sent = 0;
    var waiting = 0;
    records.forEach(function (record) {
      if (record.sync_status === "synced") sent += 1;
      else waiting += 1;
    });
    var parts = [];
    if (waiting) parts.push(waiting + " waiting to send");
    if (sent) parts.push(sent + " sent");
    return (
      records.length +
      (records.length === 1 ? " session" : " sessions") +
      ": " +
      parts.join(", ") +
      "."
    );
  }

  function renderList(records) {
    list.textContent = "";
    records.forEach(function (record) {
      var item = document.createElement("li");

      var when = document.createElement("span");
      when.className = "when";
      when.textContent = new Date(record.created_at).toLocaleString();

      var what = document.createElement("span");
      what.textContent =
        (record.method_discussed || "method unrecorded") +
        " - age " +
        (record.client_age_group || "unrecorded") +
        " - " +
        (record.decision || "decision unrecorded") +
        (record.stockout_indicator ? " - out of stock" : "");

      var words = statusWords(record);
      var status = document.createElement("span");
      status.className = "status status-" + record.sync_status;

      var word = document.createElement("span");
      word.className = "status-word";
      word.textContent = words.word;
      status.appendChild(word);

      if (words.tries) {
        var tries = document.createElement("span");
        tries.className = "status-tries";
        tries.textContent = words.tries;
        // A space between the two lines, so anything that reads the text
        // without the layout still gets two words: "On this phone tried 4 times".
        status.appendChild(document.createTextNode(" "));
        status.appendChild(tries);
      }

      item.appendChild(what);
      item.appendChild(document.createTextNode(" "));
      item.appendChild(status);
      item.appendChild(when);
      list.appendChild(item);
    });

    emptyList.hidden = records.length > 0;
    counts.textContent = countsLine(records);
  }

  function refresh() {
    return db.listSessions().then(renderList);
  }

  /* ---------- sync ---------- */

  function whyNotSent(summary) {
    if (summary.lastReason === "unconfirmed") {
      return "the endpoint answered " + summary.lastStatus + " but did not confirm it received them";
    }
    if (summary.lastReason === "no-answer") {
      return "no answer within " + Math.round(self.LafiyaSync.TIMEOUT_MS / 1000) + " seconds";
    }
    return summary.lastStatus === 0
      ? "no network"
      : "the endpoint answered " + summary.lastStatus;
  }

  function describeSync(summary) {
    if (summary.lastStatus === null) return "Nothing is waiting to send.";
    if (summary.sent > 0 && summary.failedAttempts === 0) {
      return "Sent " + summary.sent + (summary.sent === 1 ? " session." : " sessions.");
    }
    if (summary.sent > 0) {
      return "Sent " + summary.sent + ". " + summary.failedAttempts + " still on this phone.";
    }
    return (
      "Could not send just now (" +
      whyNotSent(summary) +
      "). Everything is still on this phone."
    );
  }

  function runSync(source) {
    syncMessage.textContent = "Sending\u2026";
    syncMessage.classList.remove("is-error");

    return syncPending()
      .then(function (summary) {
        if (summary.lastStatus !== null && summary.sent === 0) {
          syncMessage.classList.add("is-error");
        }
        syncMessage.textContent = describeSync(summary);
        return db.listSessions().then(function (records) {
          renderList(records);
          // A line already under the form must not contradict this one. Only
          // a "Saved on this phone" line is repainted; an error stays.
          if (formMessage.textContent.indexOf("Saved on this phone") === 0) {
            formMessage.textContent = savedMessage(countWaiting(records));
          }
          return summary;
        });
      })
      .catch(function () {
        syncMessage.classList.add("is-error");
        syncMessage.textContent = "Could not send just now. Everything is still on this phone.";
      })
      .then(function () {
        return source;
      });
  }

  /* ---------- background sync ---------- */

  function registerBackgroundSync() {
    if (!("serviceWorker" in navigator)) return Promise.resolve(false);
    return navigator.serviceWorker.ready
      .then(function (registration) {
        if (!registration.sync) return false; // Firefox, Safari: manual paths only.
        return registration.sync
          .register(SYNC_TAG)
          .then(function () {
            return true;
          })
          .catch(function () {
            return false;
          });
      })
      .catch(function () {
        return false;
      });
  }

  /* ---------- capture ---------- */

  function clearInvalid() {
    Array.prototype.forEach.call(form.querySelectorAll("[aria-invalid]"), function (el) {
      el.removeAttribute("aria-invalid");
    });
  }

  function markInvalid(el) {
    el.setAttribute("aria-invalid", "true");
  }

  function readForm() {
    clearInvalid();
    formMessage.classList.remove("is-error");

    var age = form.elements.client_age_group;
    var method = form.elements.method_discussed;
    var decision = form.elements.decision;
    var stockout = form.querySelector('input[name="stockout_indicator"]:checked');

    if (!age.value) {
      markInvalid(age);
      age.focus();
      return { error: "Choose an age group." };
    }
    if (!method.value) {
      markInvalid(method);
      method.focus();
      return { error: "Choose the method discussed." };
    }
    if (!decision.value) {
      markInvalid(decision);
      decision.focus();
      return { error: "Choose the decision." };
    }
    if (!stockout) {
      markInvalid(form.elements.stockout_indicator[0]);
      form.elements.stockout_indicator[0].focus();
      return { error: "Say whether the method was out of stock." };
    }

    return {
      fields: {
        client_age_group: age.value,
        method_discussed: method.value,
        concerns_text: form.elements.concerns_text.value.trim(),
        decision: decision.value,
        stockout_indicator: stockout.value === "yes",
      },
    };
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();

    // A second tap while the first write is still running must not store a
    // second copy. The button is disabled too; this covers the same instant.
    if (saveInFlight) return;

    var result = readForm();
    if (result.error) {
      formMessage.classList.add("is-error");
      formMessage.textContent = result.error;
      return;
    }

    // The id is minted before the write, so a repeat of this same press cannot
    // produce a second id and therefore a second record.
    var id = db.uuid();

    saveInFlight = true;
    saveButton.disabled = true;
    formMessage.classList.remove("is-error");
    formMessage.textContent = "Saving\u2026";

    // The write, and only the write, holds the guard: a second press may start
    // as soon as the session is on disk.
    var written = db
      .addSession(result.fields, id)
      .then(function () {
        // Let any draft write already queued finish, or it would put the text
        // back after it has been cleared.
        return draftWrite.catch(function () {});
      })
      .then(function () {
        return db.clearDraft();
      })
      .finally(function () {
        saveInFlight = false;
        saveButton.disabled = false;
      });

    written
      .then(function () {
        form.reset();
        form.elements.client_age_group.focus();
        requestPersistentStorage();
        return refresh();
      })
      .then(function () {
        // The count is read back out of storage, not kept in a running total:
        // a total in a variable is a total that can disagree with the database.
        return waitingCount().then(function (waiting) {
          formMessage.textContent = savedMessage(waiting);
        });
      })
      .then(function () {
        if (navigator.onLine) {
          return runSync("submit").then(function () {
            // A send may just have emptied the queue; say how it stands now.
            return waitingCount().then(function (waiting) {
              formMessage.textContent = savedMessage(waiting);
            });
          });
        }
        return registerBackgroundSync().then(function (registered) {
          return waitingCount().then(function (waiting) {
            formMessage.textContent =
              savedMessage(waiting) +
              (registered
                ? " It sends by itself when the signal returns."
                : " Press \u201cSend now\u201d when the signal returns.");
          });
        });
      })
      .catch(function () {
        formMessage.classList.add("is-error");
        formMessage.textContent = "Not saved yet. Press Save again.";
      });
  });

  /* ---------- wiring ---------- */

  syncButton.addEventListener("click", function () {
    if (!navigator.onLine) {
      syncMessage.classList.remove("is-error");
      syncMessage.textContent = "No network right now. Everything is safe on this phone.";
      return;
    }
    runSync("button");
  });

  window.addEventListener("online", function () {
    // Say what is happening, then stop saying it. A bar that never clears is a
    // bar she stops reading.
    banner.classList.remove("is-offline");
    banner.textContent = "Network back. Sending\u2026";
    runSync("online").then(function () {
      if (navigator.onLine && banner.textContent.indexOf("Network back") === 0) {
        banner.textContent = "";
      }
    });
  });

  window.addEventListener("offline", paintConnection);

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", function (event) {
      if (event.data && event.data.type === "lafiya-synced") {
        refresh().then(function () {
          if (event.data.summary && event.data.summary.sent > 0) {
            syncMessage.textContent = describeSync(event.data.summary);
          }
        });
      }
    });

    navigator.serviceWorker
      .register("./sw.js")
      .then(function () {
        return navigator.serviceWorker.ready;
      })
      .catch(function () {
        /* No service worker: the page still captures and the button still sends. */
      });
  }

  paintConnection();
  db.getDraft()
    .then(applyDraft)
    .catch(function () {
      /* No draft: the form starts empty. */
    })
    .then(function () {
      return refresh();
    })
    .then(function () {
      if (navigator.onLine) runSync("load");
    });
})();
