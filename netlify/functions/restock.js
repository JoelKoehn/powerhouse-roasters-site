const { getStore, connectLambda } = require("@netlify/blobs");
const { getActor, unauthorizedResponse } = require("./helpers/auth");

const json = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
});

// Store restocks: coffee a store needs, requested by one person and approved
// by someone before it reaches Dad's To Roast list. Each one is saved as an
// order (orderType "Store Restock") so it flows through the same roast session
// and order screens. It stays unpaid until someone marks it paid, which works
// for stores that pay on delivery and for consignment.
//
// POST { action: "request", store, blend, bags, neededBy, notes, unitPrice }
// POST { action: "approve", orderId }
// POST { action: "decline", orderId, reason }
exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
  const actor = await getActor(event);
  if (!actor) return unauthorizedResponse();

  try {
    connectLambda(event);
    const body = JSON.parse(event.body || "{}");
    const store = getStore("orders");
    const now = new Date().toISOString();

    if (body.action === "request") {
      const storeName = String(body.store || "").trim().slice(0, 120);
      const blend = String(body.blend || "").trim();
      const bags = Number(body.bags);
      const unitPrice = Math.round(Number(body.unitPrice) || 0); // cents, optional
      if (!storeName) return json(400, { error: "Enter the store's name." });
      if (!blend) return json(400, { error: "Pick a coffee." });
      if (!Number.isInteger(bags) || bags <= 0 || bags > 500) return json(400, { error: "Enter a whole number of bags." });
      if (unitPrice < 0 || unitPrice > 100000) return json(400, { error: "Check the price per bag." });
      const neededBy = /^\d{4}-\d{2}-\d{2}$/.test(String(body.neededBy || "")) ? body.neededBy : "";

      const id = `restock_${Date.now()}`;
      const order = {
        id,
        source: "Restock",
        orderType: "Store Restock",
        paymentMethod: "invoice",
        paymentStatus: "unpaid",
        fulfillmentStatus: "Needs Roast",
        shippingStatus: "Unfulfilled",
        dashboardStatus: "active",
        approvalStatus: "pending",
        requestedBy: actor.name,
        requestedAt: now,
        neededBy,
        createdAt: now,
        updatedAt: now,
        amountTotal: unitPrice * bags,
        currency: "usd",
        customer: { name: storeName, email: "" },
        shippingAddress: { line1: "", line2: "", city: "", state: "", postal_code: "", country: "" },
        items: [{ name: blend, quantity: bags, unit_amount: unitPrice, amount_total: unitPrice * bags, currency: "usd", grind: "whole-bean" }],
        roastNeeded: [{ name: blend, quantity: bags, roasted: 0 }],
        notes: String(body.notes || "").slice(0, 500),
        trackingNumber: "",
        archived: false,
        createdBy: actor.name
      };
      await store.set(`orders/${id}.json`, JSON.stringify(order, null, 2));
      return json(200, { ok: true, order });
    }

    if (body.action === "approve" || body.action === "decline") {
      const id = String(body.orderId || "");
      if (!/^restock_\d+$/.test(id)) return json(400, { error: "Not a restock request." });
      const key = `orders/${id}.json`;
      const raw = await store.get(key).catch(() => null);
      if (!raw) return json(404, { error: "That request wasn't found." });
      const order = JSON.parse(raw);
      if (order.approvalStatus !== "pending") return json(400, { error: `That request was already ${order.approvalStatus}.` });

      if (body.action === "approve") {
        order.approvalStatus = "approved";
        order.approvedBy = actor.name;
        order.approvedAt = now;
      } else {
        order.approvalStatus = "declined";
        order.declinedBy = actor.name;
        order.declinedAt = now;
        order.declineReason = String(body.reason || "").slice(0, 300);
        order.dashboardStatus = "archived";
        order.archived = true;
      }
      order.updatedAt = now;
      order.updatedBy = actor.name;
      await store.set(key, JSON.stringify(order, null, 2));
      return json(200, { ok: true, order });
    }

    return json(400, { error: "Unknown action" });
  } catch (error) {
    console.error("restock error:", error);
    return json(500, { error: error.message });
  }
};
