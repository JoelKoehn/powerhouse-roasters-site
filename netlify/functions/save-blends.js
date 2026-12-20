const { getStore, connectLambda } = require("@netlify/blobs");
const { isAuthorized, unauthorizedResponse } = require("./helpers/auth");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }
  if (!(await isAuthorized(event))) return unauthorizedResponse();

  try {
    connectLambda(event);
    const { blends, roastLevels } = JSON.parse(event.body || "{}");

    if (!blends || typeof blends !== "object") {
      return { statusCode: 400, body: JSON.stringify({ error: "Invalid blends data" }) };
    }

    // Validate each blend percentages sum to 100
    for (const [name, formula] of Object.entries(blends)) {
      const total = Object.values(formula).reduce((s, v) => s + Number(v), 0);
      if (Math.abs(total - 100) > 0.5) {
        return {
          statusCode: 400,
          body: JSON.stringify({ error: `Blend "${name}" percentages must sum to 100 (got ${total})` })
        };
      }
    }

    // Optional roast level per origin inside each blend, e.g.
    // { "Full Power Dark": { "Brazil": "Dark" } }. Saved beside the blends so
    // the blend formulas themselves keep their { origin: percent } shape.
    let cleanLevels = null;
    if (roastLevels !== undefined) {
      if (!roastLevels || typeof roastLevels !== "object" || Array.isArray(roastLevels)) {
        return { statusCode: 400, body: JSON.stringify({ error: "Invalid roast levels" }) };
      }
      cleanLevels = {};
      for (const [blend, map] of Object.entries(roastLevels)) {
        if (!blends[blend] || !map || typeof map !== "object") continue;
        for (const [origin, level] of Object.entries(map)) {
          const lv = String(level || "").trim().slice(0, 30);
          if (lv && blends[blend][origin] !== undefined) {
            if (!cleanLevels[blend]) cleanLevels[blend] = {};
            cleanLevels[blend][origin] = lv;
          }
        }
      }
    }

    const store = getStore("ops");
    await store.set("blends", JSON.stringify(blends, null, 2));
    if (cleanLevels) await store.set("roast-levels", JSON.stringify(cleanLevels, null, 2));

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ok: true })
    };
  } catch (error) {
    console.error("save-blends error:", error);
    return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
  }
};
