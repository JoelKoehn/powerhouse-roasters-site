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

// Where to send the coffee. Stripe's shipping address (what the buyer typed
// under "Ship to") comes first; billing details are only the fallback.
function shipToFromSession(session) {
  const ship = session.collected_information?.shipping_details || session.shipping_details;
  const a = ship?.address || session.customer_details?.address || {};
  return {
    name: ship?.name || session.customer_details?.name || "",
    line1: a.line1 || "",
    line2: a.line2 || "",
    city: a.city || "",
    state: a.state || "",
    postal_code: a.postal_code || "",
    country: a.country || ""
  };
}

// A subscription renewal is a new shipment, so it needs its own order in the
// dashboard. The id comes from the invoice, so a Stripe retry never duplicates it.
async function createRenewalOrder(invoice) {
  const store = getStore("orders");
  const id = `ord_${invoice.id}`;
  if (await store.get(`orders/${id}.json`)) return;

  const items = [];
  for (const line of invoice.lines?.data || []) {
    const ref = line.pricing?.price_details?.product || line.price?.product;
    let product = typeof ref === "object" ? ref : null;
    if (!product && ref) product = await stripe.products.retrieve(ref);
    items.push({
      name: product?.name || line.description || "Subscription",
      grind: product?.metadata?.grind === "ground" ? "ground" : "whole-bean",
      quantity: line.quantity || 1,
      amount_total: line.amount,
      currency: invoice.currency
    });
  }

  const subscriptionId = invoice.parent?.subscription_details?.subscription || invoice.subscription;
  const savedRaw = subscriptionId ? await getStore("subscriptions").get(String(subscriptionId)) : null;
  const saved = savedRaw ? JSON.parse(savedRaw) : null;
  const fallback = invoice.customer_shipping?.address || invoice.customer_address || {};
  const shippingAddress = saved?.shippingAddress || {
    name: invoice.customer_shipping?.name || invoice.customer_name || "",
    line1: fallback.line1 || "",
    line2: fallback.line2 || "",
    city: fallback.city || "",
    state: fallback.state || "",
    postal_code: fallback.postal_code || "",
    country: fallback.country || ""
  };
  const hasAddress = Boolean(shippingAddress.line1);
  const now = new Date().toISOString();

  await store.set(`orders/${id}.json`, JSON.stringify({
    id,
    source: "Subscription",
    stripeInvoiceId: invoice.id,
    paymentStatus: "paid",
    fulfillmentStatus: "Needs Roast",
    shippingStatus: "Unfulfilled",
    dashboardStatus: hasAddress ? "active" : "review",
    createdAt: now,
    updatedAt: now,
    amountTotal: invoice.amount_paid || 0,
    currency: invoice.currency || "usd",
    customer: {
      name: invoice.customer_name || saved?.customer?.name || "",
      email: invoice.customer_email || saved?.customer?.email || ""
    },
    shippingAddress,
    items,
    roastNeeded: summarizeRoastNeeded(items),
    notes: hasAddress ? "Subscription renewal" : "Subscription renewal - NO ADDRESS, check Stripe",
    trackingNumber: ""
  }, null, 2));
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
        shippingAddress: shipToFromSession(session),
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

      // A retry from Stripe must not reset an order that is already being worked.
      if (!(await store.get(`orders/${order.id}.json`))) {
        await store.set(
          `orders/${order.id}.json`,
          JSON.stringify(order, null, 2)
        );
      }

      if (session.subscription) {
        await getStore("subscriptions").set(String(session.subscription), JSON.stringify({
          shippingAddress: order.shippingAddress,
          customer: order.customer
        }));
        if (isUnsupportedState && !session.payment_intent) {
          order.notes += " - CANCEL SUBSCRIPTION AND REFUND IN STRIPE";
          await store.set(`orders/${order.id}.json`, JSON.stringify(order, null, 2));
        }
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

    if (stripeEvent.type === "invoice.paid") {
      const invoice = stripeEvent.data.object;
      if (invoice.billing_reason === "subscription_cycle") {
        await createRenewalOrder(invoice);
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