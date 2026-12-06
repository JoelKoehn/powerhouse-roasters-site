const Stripe = require("stripe");
const { reportPurchase } = require("./helpers/server-tracking");
const { getStore, connectLambda } = require("@netlify/blobs");

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

function summarizeRoastNeeded(items) {
  const map = {};

  for (const item of items) {
    if (!map[item.name]) {
      map[item.name] = 0;
    }
    map[item.name] += item.quantity;
  }

  return Object.entries(map).map(([name, quantity]) => ({
    name,
    quantity,
    roasted: 0
  }));
}

// Reports a sale to the KSS Growth Portal (Results -> Shop sales). Never throws and never
// blocks the order. No customer name, email or address is sent: only the shipping state,
// what was bought, how much, and where the buyer came from. See the portal's docs/SALES_FEED.md.
async function reportSaleToPortal(sale) {
  const url = process.env.PORTAL_SALE_WEBHOOK_URL;
  if (!url) return;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ currency: "usd", ...sale })
    });
    if (!res.ok) console.error("portal sale report rejected:", res.status);
  } catch (err) {
    console.error("portal sale report failed:", err.message);
  }
}


// Reports a sale to the KSS portal (Results > Shop sales). Carries no customer
// name, email, phone or address: only state, items, amount and attribution.
// Never throws, so it can never break an order.
async function reportSaleToPortal(sale) {
  const url = process.env.PORTAL_SALE_WEBHOOK_URL;
  if (!url) return;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(sale)
    });
    if (!res.ok) console.error("portal sale report rejected:", res.status);
  } catch (err) {
    console.error("portal sale report failed:", err.message);
  }
}

function isoFromUnix(t) {
  return new Date((t || Math.floor(Date.now() / 1000)) * 1000).toISOString();
}

function saleAttribution(meta) {
  const out = {};
  for (const [k, v] of Object.entries(meta || {})) {
    if (/^(ft_|lt_)/.test(k) || k === "fbclid" || k === "gclid" || k === "landing") out[k] = v;
  }
  return out;
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      body: "Method not allowed"
    };
  }

  try {
    connectLambda(event);

    const signature =
      event.headers["stripe-signature"] ||
      event.headers["Stripe-Signature"];

    if (!signature) {
      return {
        statusCode: 400,
        body: "Missing Stripe signature"
      };
    }

    const rawBody = event.isBase64Encoded
      ? Buffer.from(event.body, "base64").toString("utf8")
      : event.body;

    const stripeEvent = stripe.webhooks.constructEvent(
      rawBody,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET
    );

    if (stripeEvent.type === "checkout.session.completed") {
      const session = stripeEvent.data.object;

      const lineItemsResponse = await stripe.checkout.sessions.listLineItems(
        session.id,
        { limit: 100, expand: ["data.price.product"] }
      );

      const items = lineItemsResponse.data.map((line) => ({
        name: line.price?.product?.name || line.description,
        grind: line.price?.product?.metadata?.grind === "ground" ? "ground" : "whole-bean",
        quantity: line.quantity,
        amount_total: line.amount_total,
        currency: line.currency
      }));

      const now = new Date().toISOString();

      const order = {
        id: `ord_${session.id}`,
        source: "Retail",
        stripeSessionId: session.id,
        paymentStatus: session.payment_status || "paid",
        fulfillmentStatus: "Needs Roast",
        shippingStatus: "Unfulfilled",
        dashboardStatus: "active", // ✅ NEW FIELD
        createdAt: now,
        updatedAt: now,
        amountTotal: session.amount_total || 0,
        currency: session.currency || "usd",
        customer: {
          name: session.customer_details?.name || "",
          email: session.customer_details?.email || ""
        },
        shippingAddress: {
          line1: session.customer_details?.address?.line1 || "",
          line2: session.customer_details?.address?.line2 || "",
          city: session.customer_details?.address?.city || "",
          state: session.customer_details?.address?.state || "",
          postal_code: session.customer_details?.address?.postal_code || "",
          country: session.customer_details?.address?.country || ""
        },
        items,
        roastNeeded: summarizeRoastNeeded(items),
        notes: "",
        trackingNumber: ""
      };

      const state = order.shippingAddress.state?.toUpperCase();
      const isUnsupportedState = ["AK", "HI"].includes(state);

      if (isUnsupportedState) {
        order.fulfillmentStatus = "DO NOT FULFILL";
        order.notes = `Unsupported shipping state: ${state}`;
        order.dashboardStatus = "review"; // ✅ AUTO SEND TO REVIEW

        console.warn(`Blocked order ${order.id} from ${state}`);

        try {
          if (session.payment_intent) {
            await stripe.refunds.create({
              payment_intent: session.payment_intent
            });

            order.paymentStatus = "refunded";
            order.notes += " - Auto-refunded";
          }
        } catch (refundError) {
          console.error("Refund failed:", refundError);
          order.notes += " - REFUND FAILED";
        }
      }

      const store = getStore("orders");

      await store.set(
        `orders/${order.id}.json`,
        JSON.stringify(order, null, 2)
      );

      // Tell the KSS portal about the sale (the refund follows below for blocked states).
      await reportSaleToPortal({
        id: session.id,
        kind: session.mode === "subscription" ? "subscription_start" : "order",
        amount_cents: session.amount_total || 0,
        currency: session.currency || "usd",
        paid_at: now,
        state: order.shippingAddress.state || undefined,
        items: items.map((i) => ({ name: i.name, quantity: i.quantity, amount_total: i.amount_total })),
        attribution: session.metadata || {}
      });

      if (isUnsupportedState && order.paymentStatus === "refunded" && session.payment_intent) {
        await reportSaleToPortal({
          id: `refund_${session.payment_intent}`,
          kind: "refund",
          amount_cents: session.amount_total || 0,
          paid_at: new Date().toISOString(),
          state: order.shippingAddress.state || undefined
        });
      }

      // Store review request — check-review-requests scheduled function processes these 7+ days later
      if (!isUnsupportedState && order.customer?.email) {
        const reviewStore = getStore("review-requests");
        await reviewStore.set(order.id, JSON.stringify({
          orderId: order.id,
          customerEmail: order.customer.email,
          customerName: order.customer.name,
          items: order.items,
          createdAt: now
        }));
      }

      // Server-side ad/analytics reporting (Meta Conversions API + GA4). Never
      // throws and never blocks the order, which is already saved above.
      if (!isUnsupportedState) await reportPurchase(session, items);

      // Sales feed for the KSS portal. Blocked-state orders are sent too: the
      // auto-refund arrives as charge.refunded, so the net comes to zero.
      await reportSaleToPortal({
        id: session.id,
        kind: session.mode === "subscription" ? "subscription_start" : "order",
        amount_cents: session.amount_total || 0,
        currency: session.currency || "usd",
        paid_at: isoFromUnix(session.created),
        state: session.customer_details?.address?.state || undefined,
        items: items.map((i) => ({ name: i.name, quantity: i.quantity, amount_total: i.amount_total })),
        attribution: saleAttribution(session.metadata)
      });
    }

    // Subscription renewals (not the first payment, which checkout.session.completed already covers).
    if (stripeEvent.type === "invoice.paid") {
      const invoice = stripeEvent.data.object;
      if (invoice.billing_reason === "subscription_cycle") {
        await reportSaleToPortal({
          id: invoice.id,
          kind: "renewal",
          amount_cents: invoice.amount_paid || 0,
          currency: invoice.currency || "usd",
          paid_at: new Date((invoice.status_transitions?.paid_at || invoice.created) * 1000).toISOString(),
          state: invoice.customer_address?.state || undefined
        });
      }
    }

    // Refunds. Keyed on the payment intent so the automatic refund of a blocked-state
    // order (reported above) and Stripe's own charge.refunded event count once, not twice.
    if (stripeEvent.type === "charge.refunded") {
      const charge = stripeEvent.data.object;
      await reportSaleToPortal({
        id: `refund_${charge.payment_intent || charge.id}`,
        kind: "refund",
        amount_cents: charge.amount_refunded || 0,
        currency: charge.currency || "usd",
        paid_at: new Date().toISOString(),
        state: charge.shipping?.address?.state || charge.billing_details?.address?.state || undefined
      });
    }

    if (stripeEvent.type === "invoice.paid") {
      const invoice = stripeEvent.data.object;
      if (invoice.billing_reason === "subscription_cycle") {
        const meta = invoice.subscription_details?.metadata || invoice.parent?.subscription_details?.metadata || {};
        await reportSaleToPortal({
          id: invoice.id,
          kind: "renewal",
          amount_cents: invoice.amount_paid || 0,
          currency: invoice.currency || "usd",
          paid_at: isoFromUnix(invoice.status_transitions?.paid_at || invoice.created),
          state: invoice.customer_shipping?.address?.state || undefined,
          items: (invoice.lines?.data || []).map((l) => ({
            name: l.description || "Subscription",
            quantity: l.quantity || 1,
            amount_total: l.amount
          })),
          attribution: saleAttribution(meta)
        });
      }
    }

    if (stripeEvent.type === "charge.refunded") {
      const charge = stripeEvent.data.object;
      // amount_refunded is cumulative; send only what this event added.
      const before = stripeEvent.data.previous_attributes?.amount_refunded || 0;
      const delta = (charge.amount_refunded || 0) - before;
      if (delta > 0) {
        await reportSaleToPortal({
          id: `refund_${charge.id}_${stripeEvent.id}`,
          kind: "refund",
          amount_cents: delta,
          currency: charge.currency || "usd",
          paid_at: isoFromUnix(stripeEvent.created),
          state: charge.shipping?.address?.state || charge.billing_details?.address?.state || undefined,
          items: [],
          attribution: {}
        });
      }
    }

    return {
      statusCode: 200,
      body: JSON.stringify({ received: true })
    };
  } catch (error) {
    return {
      statusCode: 400,
      body: `Webhook error: ${error.message}`
    };
  }
};