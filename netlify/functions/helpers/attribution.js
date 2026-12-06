// Turns the visitor's attribution (sent by tracking.js) into Stripe metadata so
// every order records which channel it came from: visible in the Stripe
// dashboard, and read back by stripe-webhook.js for server-side ad reporting.
// Only known keys are accepted and values are trimmed -- the browser is untrusted.
const ALLOWED = [
  "ft_source", "ft_medium", "ft_campaign",
  "lt_source", "lt_medium", "lt_campaign", "lt_content",
  "gclid", "fbclid", "landing", "fbp", "fbc", "ga_cid"
];

function attributionMetadata(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of ALLOWED) {
    const v = raw[k];
    if (typeof v === "string" && v) out[k] = v.slice(0, 200);
  }
  return out;
}

module.exports = { attributionMetadata };
