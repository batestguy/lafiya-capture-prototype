/**
 * Lafiya capture prototype — deployment worker.
 *
 * The app is a folder of static files. This worker adds exactly one thing on top of it: a
 * placeholder receiver at POST /api/sessions, so the offline demo can show a session actually
 * leaving the phone and being acknowledged.
 *
 * It is NOT the health-system push. It validates the shape, counts the sessions and answers
 * 201 with `accepted`. Nothing is stored, nothing is forwarded, nothing is retained. The real
 * aggregate push (DHIS2 dataValueSets) is a later stage and will replace this file's one route.
 *
 * Everything else falls through to the static assets.
 */

const MAX_BATCH = 50;

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/** The five capture fields, and nothing that identifies a person. */
function isValidSession(s) {
  if (!s || typeof s !== "object") return false;
  const textFields = ["client_age_group", "method_discussed", "concerns_text", "decision"];
  if (!textFields.every((k) => typeof s[k] === "string")) return false;
  // The stockout indicator arrives as a boolean from the app; accept the spoken form too, so a
  // second capture tool can post "yes"/"no" without this endpoint rejecting it.
  const stockout = s.stockout_indicator;
  return (
    typeof stockout === "boolean" ||
    (typeof stockout === "string" && ["yes", "no"].includes(stockout.toLowerCase()))
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/sessions") {
      if (request.method !== "POST") {
        return json(405, { error: "use POST" });
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return json(400, { error: "body is not JSON" });
      }

      const sessions = body && Array.isArray(body.sessions) ? body.sessions : null;
      if (!sessions || sessions.length === 0) {
        return json(400, { error: "no sessions in body" });
      }
      if (sessions.length > MAX_BATCH) {
        return json(413, { error: "batch too large", max: MAX_BATCH });
      }
      const bad = sessions.findIndex((s) => !isValidSession(s));
      if (bad !== -1) {
        return json(400, { error: "session is missing a capture field", index: bad });
      }

      // Visible in `wrangler tail`: the count, so a real-device send can be evidenced server-side.
      console.log("accepted batch of", sessions.length, "session(s) at", new Date().toISOString());

      return json(201, {
        accepted: sessions.length,
        received_at: new Date().toISOString(),
        note: "placeholder receiver: counted, not stored",
      });
    }

    // Everything else is the app itself.
    return env.ASSETS.fetch(request);
  },
};
