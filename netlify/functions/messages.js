const { getStore, connectLambda } = require("@netlify/blobs");
const { getActor, unauthorizedResponse } = require("./helpers/auth");

const json = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
});

// Messages from the site's forms, saved by submission-created.js.
// GET  -> { messages, newCount }
// POST { id, handled: true|false } -> marks a message handled (or new again)
exports.handler = async (event) => {
  const actor = await getActor(event);
  if (!actor) return unauthorizedResponse();

  try {
    connectLambda(event);
    const store = getStore("messages");

    if (event.httpMethod === "GET") {
      const { blobs } = await store.list({ prefix: "msg/" });
      const items = await Promise.all(blobs.map(b => store.get(b.key).then(raw => (raw ? JSON.parse(raw) : null)).catch(() => null)));
      const messages = items.filter(Boolean).sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)));
      return json(200, { messages, newCount: messages.filter(m => !m.handled).length });
    }

    if (event.httpMethod === "POST") {
      const { id, handled } = JSON.parse(event.body || "{}");
      const key = `msg/${String(id || "").replace(/[^a-zA-Z0-9_-]/g, "")}.json`;
      const raw = await store.get(key).catch(() => null);
      if (!raw) return json(404, { error: "Message not found" });
      const m = JSON.parse(raw);
      m.handled = !!handled;
      m.handledBy = handled ? actor.name : null;
      m.handledAt = handled ? new Date().toISOString() : null;
      await store.set(key, JSON.stringify(m, null, 2));
      return json(200, { ok: true, message: m });
    }

    return json(405, { error: "Method not allowed" });
  } catch (error) {
    console.error("messages error:", error);
    return json(500, { error: error.message });
  }
};
