// Gives the thank-you page the real order total so the browser Purchase event
// carries the true value. Returns totals and product names only -- no name,
// email or address -- and the Stripe session id is unguessable.
const Stripe = require("stripe");

const slug = (n) => String(n || "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
const json = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  body: JSON.stringify(body)
});

exports.handler = async (event) => {
  if (event.httpMethod !== "GET") return json(405, { error: "Method not allowed" });

  const id = event.queryStringParameters?.session_id || "";
  if (!/^cs_(live|test)_[A-Za-z0-9]+$/.test(id)) return json(400, { error: "Bad session id" });
  if (!process.env.STRIPE_SECRET_KEY) return json(500, { error: "Not configured" });

  try {
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    const s = await stripe.checkout.sessions.retrieve(id, { expand: ["line_items.data.price.product"] });
    if (s.payment_status !== "paid" && s.payment_status !== "no_payment_required") return json(409, { error: "Not paid" });

    return json(200, {
      mode: s.mode,
      value: (s.amount_total || 0) / 100,
      currency: s.currency || "usd",
      shipping: (s.total_details?.amount_shipping || 0) / 100,
      tax: (s.total_details?.amount_tax || 0) / 100,
      items: (s.line_items?.data || []).map((l) => {
        const name = l.price?.product?.name || l.description || "Coffee";
        return { item_id: slug(name), item_name: name, quantity: l.quantity || 1, price: l.quantity ? l.amount_total / 100 / l.quantity : 0 };
      })
    });
  } catch (err) {
    console.error("order-summary error:", err.message);
    return json(404, { error: "Order not found" });
  }
};
