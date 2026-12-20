const { getStore, connectLambda } = require("@netlify/blobs");
const { getActor, unauthorizedResponse } = require("./helpers/auth");
const { planSession, r2 } = require("../../roast-plan.js");

// Logs a whole roast night: several coffees, each with finished pounds and a
// destination (Shelf Stock, House Use or Fill an Order). The green weights are
// recomputed here from the saved blends and loss %, never trusted from the
// browser, then deducted from green inventory in one go.
exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }
  const actor = await getActor(event);
  if (!actor) return unauthorizedResponse();

  try {
    connectLambda(event);
    const body = JSON.parse(event.body || "{}");
    const { date, notes } = body;
    const lines = Array.isArray(body.lines) ? body.lines : [];

    if (!lines.length || lines.length > 25) {
      return { statusCode: 400, body: JSON.stringify({ error: "Add between 1 and 25 coffees to the session" }) };
    }
    for (const l of lines) {
      if (Number(l.finishedLbs) > 500) {
        return { statusCode: 400, body: JSON.stringify({ error: `${l.blend}: ${l.finishedLbs} finished lbs looks like a typo` }) };
      }
    }

    const store = getStore("ops");
    const [blendsRaw, inventoryRaw, logRaw, lossRaw, levelsRaw] = await Promise.all([
      store.get("blends").catch(() => null),
      store.get("inventory").catch(() => null),
      store.get("roast-log").catch(() => null),
      store.get("roast-loss").catch(() => null),
      store.get("roast-levels").catch(() => null)
    ]);

    const blends = blendsRaw ? JSON.parse(blendsRaw) : {};
    const inventory = inventoryRaw ? JSON.parse(inventoryRaw) : { green: {}, shelf: {} };
    if (!inventory.green) inventory.green = {};
    if (!inventory.shelf) inventory.shelf = {};
    const roastLog = logRaw ? JSON.parse(logRaw) : [];
    const roastLoss = lossRaw ? JSON.parse(lossRaw) : {};
    const roastLevels = levelsRaw ? JSON.parse(levelsRaw) : {};

    const plan = planSession({ lines, blends, roastLoss, roastLevels, inventory });

    if (plan.errors.length) {
      return { statusCode: 400, body: JSON.stringify({ error: plan.errors.join("\n") }) };
    }
    if (plan.shortages.length) {
      const msg = plan.shortages
        .map(s => `${s.origin}: need ${s.need} lbs green, have ${s.have} lbs`)
        .join("\n");
      return { statusCode: 400, body: JSON.stringify({ error: `Not enough green beans:\n${msg}`, shortages: plan.shortages }) };
    }

    // Load and check every order line before changing anything.
    const ordersStore = getStore("orders");
    const orders = {};
    for (const line of plan.lines.filter(l => l.destination === "order")) {
      const key = `orders/${line.orderId}.json`;
      if (!orders[key]) {
        const raw = await ordersStore.get(key).catch(() => null);
        if (!raw) {
          return { statusCode: 400, body: JSON.stringify({ error: `Order "${line.orderId}" was not found` }) };
        }
        orders[key] = JSON.parse(raw);
      }
      if (orders[key].approvalStatus && orders[key].approvalStatus !== "approved") {
        return { statusCode: 400, body: JSON.stringify({ error: `The restock for ${orders[key].customer?.name || "that store"} hasn't been approved yet` }) };
      }
      const hasLine = (orders[key].roastNeeded || []).some(i => i.name === line.blend);
      if (!hasLine) {
        return { statusCode: 400, body: JSON.stringify({ error: `That order has no ${line.blend} on it` }) };
      }
    }

    // Green beans out
    for (const [origin, lbs] of Object.entries(plan.greenByOrigin)) {
      inventory.green[origin] = r2((Number(inventory.green[origin]) || 0) - lbs);
    }

    // Shelf stock in
    for (const line of plan.lines.filter(l => l.destination === "shelf")) {
      inventory.shelf[line.blend] = Math.round((Number(inventory.shelf[line.blend]) || 0) + line.bags);
    }

    // Orders filled
    const touched = new Set();
    for (const line of plan.lines.filter(l => l.destination === "order")) {
      const key = `orders/${line.orderId}.json`;
      const order = orders[key];
      const item = order.roastNeeded.find(i => i.name === line.blend);
      item.roasted = Math.min(item.quantity, (item.roasted || 0) + line.bags);
      const allDone = order.roastNeeded.every(i => (i.roasted || 0) >= i.quantity);
      if (allDone && order.fulfillmentStatus === "Needs Roast") order.fulfillmentStatus = "Roasted";
      order.updatedAt = new Date().toISOString();
      order.updatedBy = actor.name;
      touched.add(key);
    }

    const session = {
      id: `session_${Date.now()}`,
      type: "session",
      date: date || new Date().toISOString().split("T")[0],
      notes: String(notes || "").slice(0, 500),
      lines: plan.lines,
      greenUsed: plan.greenByOrigin,
      batches: plan.batches,
      totalGreen: plan.totalGreen,
      createdAt: new Date().toISOString(),
      loggedBy: actor.name
    };
    roastLog.unshift(session);

    await Promise.all([
      store.set("inventory", JSON.stringify(inventory, null, 2)),
      store.set("roast-log", JSON.stringify(roastLog, null, 2)),
      ...[...touched].map(key => ordersStore.set(key, JSON.stringify(orders[key], null, 2)))
    ]);

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ok: true, session, inventory, updatedOrders: [...touched].map(k => orders[k]) })
    };
  } catch (error) {
    console.error("log-roast-session error:", error);
    return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
  }
};
