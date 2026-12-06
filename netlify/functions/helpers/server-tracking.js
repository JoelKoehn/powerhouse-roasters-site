// Server-side purchase reporting, called from stripe-webhook.js after an order
// is saved. Browsers with ad-blockers or Safari tracking limits can hide a sale
// from the pixel; Stripe's own webhook can't be hidden.
//
// Everything is optional and failure-proof: with no env vars set it does nothing,
// and an error here must never stop an order from being recorded.
//
// Env vars (Netlify site settings):
//   META_CAPI_TOKEN        Events Manager > dataset > Settings > Conversions API > generate access token
//   META_TEST_EVENT_CODE   optional, from Events Manager > Test events (remove after testing)
//   GA4_MEASUREMENT_ID     G-XXXXXXXXXX
//   GA4_API_SECRET         GA4 > Admin > Data streams > (stream) > Measurement Protocol API secrets
const crypto = require("crypto");

const META_PIXEL_ID = "2154409848483174";
const SITE = "https://powerhouseroasters.com";

const sha = (v) => crypto.createHash("sha256").update(String(v || "").trim().toLowerCase()).digest("hex");

async function post(url, body, timeoutMs = 4000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}

const slug = (n) => String(n || "").toLowerCase().replace(/[^a-z0-9]+/g, "-");

async function sendMetaPurchase(session, items) {
  const token = process.env.META_CAPI_TOKEN;
  if (!token) return "skipped (no META_CAPI_TOKEN)";
  const m = session.metadata || {};
  const cd = session.customer_details || {};
  const addr = cd.address || {};
  const first = (cd.name || "").trim().split(/\s+/)[0];
  const last = (cd.name || "").trim().split(/\s+/).slice(1).join(" ");

  const user = {};
  if (cd.email) user.em = [sha(cd.email)];
  if (cd.phone) user.ph = [sha(String(cd.phone).replace(/\D/g, ""))];
  if (first) user.fn = [sha(first)];
  if (last) user.ln = [sha(last)];
  if (addr.city) user.ct = [sha(addr.city.replace(/\s/g, ""))];
  if (addr.state) user.st = [sha(addr.state)];
  if (addr.postal_code) user.zp = [sha(String(addr.postal_code).slice(0, 5))];
  user.country = [sha(addr.country || "us")];
  if (m.fbp) user.fbp = m.fbp;
  if (m.fbc) user.fbc = m.fbc;
  user.external_id = [sha(cd.email || session.id)];

  const payload = {
    data: [{
      event_name: "Purchase",
      event_time: Math.floor(Date.now() / 1000),
      event_id: `purchase_${session.id}`, // same id the browser pixel uses -> Meta counts it once
      action_source: "website",
      event_source_url: `${SITE}/thank-you`,
      user_data: user,
      custom_data: {
        value: (session.amount_total || 0) / 100,
        currency: (session.currency || "usd").toUpperCase(),
        content_type: "product",
        content_ids: items.map((i) => slug(i.name)),
        num_items: items.reduce((s, i) => s + (i.quantity || 1), 0),
        order_id: session.id
      }
    }]
  };
  if (process.env.META_TEST_EVENT_CODE) payload.test_event_code = process.env.META_TEST_EVENT_CODE;

  const res = await post(`https://graph.facebook.com/v21.0/${META_PIXEL_ID}/events?access_token=${encodeURIComponent(token)}`, payload);
  return res.ok ? "sent" : `meta ${res.status}`;
}

async function sendGa4Purchase(session, items) {
  const id = process.env.GA4_MEASUREMENT_ID;
  const secret = process.env.GA4_API_SECRET;
  if (!id || !secret) return "skipped (no GA4 env)";
  const m = session.metadata || {};
  // Without the browser's client id GA4 would count this as a brand-new visitor,
  // so fall back to something stable per order.
  const clientId = m.ga_cid || `${Date.now()}.${(session.id || "").slice(-9)}`;
  const body = {
    client_id: clientId,
    events: [{
      name: "purchase",
      params: {
        transaction_id: session.id,
        value: (session.amount_total || 0) / 100,
        currency: (session.currency || "usd").toUpperCase(),
        shipping: (session.total_details?.amount_shipping || 0) / 100,
        tax: (session.total_details?.amount_tax || 0) / 100,
        source: m.lt_source || m.ft_source,
        medium: m.lt_medium || m.ft_medium,
        campaign: m.lt_campaign || m.ft_campaign,
        items: items.map((i) => ({ item_id: slug(i.name), item_name: i.name, quantity: i.quantity, price: i.quantity ? i.amount_total / 100 / i.quantity : 0 }))
      }
    }]
  };
  const res = await post(`https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(id)}&api_secret=${encodeURIComponent(secret)}`, body);
  return res.ok || res.status === 204 ? "sent" : `ga4 ${res.status}`;
}

// Never throws.
async function reportPurchase(session, items) {
  const out = {};
  for (const [k, fn] of [["meta", sendMetaPurchase], ["ga4", sendGa4Purchase]]) {
    try { out[k] = await fn(session, items); } catch (e) { out[k] = `error: ${e.message}`; }
  }
  console.log("server tracking:", JSON.stringify(out));
  return out;
}

module.exports = { reportPurchase };
