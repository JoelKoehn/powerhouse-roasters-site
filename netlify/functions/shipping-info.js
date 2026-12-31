// Tells the site what standard shipping costs, read from the same Stripe shipping
// rate that checkout charges, so the product pages can show the real number
// before anyone reaches checkout. Never throws a page error: on any problem it
// returns nulls and the page keeps its "shown at checkout" wording.
const Stripe = require("stripe");

const FREE_SHIPPING_THRESHOLD = 7500; // keep in step with create-checkout.js

exports.handler = async () => {
  const headers = { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" };
  try {
    const key = process.env.STRIPE_SECRET_KEY;
    const rateId = process.env.STRIPE_STANDARD_SHIPPING_RATE_ID;
    if (!key || !rateId) throw new Error("missing config");
    const rate = await new Stripe(key).shippingRates.retrieve(rateId);
    const fixed = rate && rate.type === "fixed_amount" && rate.fixed_amount;
    const cents = fixed && fixed.currency === "usd" ? fixed.amount : null;
    return { statusCode: 200, headers, body: JSON.stringify({ standardCents: cents, freeThresholdCents: FREE_SHIPPING_THRESHOLD }) };
  } catch (err) {
    console.error("shipping-info:", err.message);
    return { statusCode: 200, headers, body: JSON.stringify({ standardCents: null, freeThresholdCents: FREE_SHIPPING_THRESHOLD }) };
  }
};
