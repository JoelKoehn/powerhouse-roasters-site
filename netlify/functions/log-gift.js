const { getStore, connectLambda } = require("@netlify/blobs");
const { getActor, unauthorizedResponse } = require("./helpers/auth");
const { RETAIL_BAG_CENTS } = require("../../roast-plan.js");

// Records bags given away as a gift. Gifts are not a loss: the coffee is paid
// for from a different account, so each one is saved as a completed, paid order
// at retail price (payment method "gift"). It counts toward revenue but not the
// commission, and the bags come off shelf stock.
exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }
  const actor = await getActor(event);
  if (!actor) return unauthorizedResponse();

  try {
    connectLambda(event);
    const { blend, bags, recipient, notes, date } = JSON.parse(event.body || "{}");
    const qty = Number(bags);

    if (!blend) return { statusCode: 400, body: JSON.stringify({ error: "Pick a coffee" }) };
    if (!Number.isInteger(qty) || qty <= 0 || qty > 200) {
      return { statusCode: 400, body: JSON.stringify({ error: "Enter a whole number of bags" }) };
    }

    const opsStore = getStore("ops");
    const inventoryRaw = await opsStore.get("inventory").catch(() => null);
    const inventory = inventoryRaw ? JSON.parse(inventoryRaw) : { green: {}, shelf: {} };
    if (!inventory.shelf) inventory.shelf = {};
    const have = Number(inventory.shelf[blend]) || 0;
    if (have < qty) {
      return { statusCode: 400, body: JSON.stringify({ error: `Only ${have} bags of ${blend} on the shelf` }) };
    }

    const now = new Date().toISOString();
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) ? date : now.split("T")[0];
    const id = `gift_${Date.now()}`;
    const order = {
      id,
      source: "Gift",
      orderType: "Gift",
      paymentMethod: "gift",
      paymentStatus: "paid",
      fulfillmentStatus: "Delivered",
      shippingStatus: "Delivered",
      dashboardStatus: "completed",
      createdAt: `${day}T${now.split("T")[1]}`,
      updatedAt: now,
      amountTotal: qty * RETAIL_BAG_CENTS,
      currency: "usd",
      customer: { name: String(recipient || "Gift").slice(0, 120), email: "" },
      shippingAddress: { line1: "", line2: "", city: "", state: "", postal_code: "", country: "" },
      items: [{
        name: blend,
        quantity: qty,
        unit_amount: RETAIL_BAG_CENTS,
        amount_total: qty * RETAIL_BAG_CENTS,
        currency: "usd",
        grind: "whole-bean"
      }],
      roastNeeded: [{ name: blend, quantity: qty, roasted: qty }],
      notes: String(notes || "").slice(0, 500),
      trackingNumber: "",
      archived: false,
      recordedBy: actor.name
    };

    inventory.shelf[blend] = have - qty;

    await Promise.all([
      getStore("orders").set(`orders/${id}.json`, JSON.stringify(order, null, 2)),
      opsStore.set("inventory", JSON.stringify(inventory, null, 2))
    ]);

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ok: true, order, inventory })
    };
  } catch (error) {
    console.error("log-gift error:", error);
    return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
  }
};
