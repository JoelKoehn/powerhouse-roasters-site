// "Your coffee is on the way" email. Does nothing until SENDGRID_API_KEY is set.
// Returns true only when the email was accepted. Never throws.
async function sendShippedEmail(order) {
  const { SENDGRID_API_KEY } = process.env;
  const email = order.customer?.email;
  if (!SENDGRID_API_KEY || !email) return false;

  const first = (order.customer?.name || "").split(" ")[0] || "there";
  const items = (order.items || []).map((i) => `${i.quantity} x ${i.name}`).join(", ");
  const tracking = order.trackingNumber ? `\nTracking number: ${order.trackingNumber}` : "";

  try {
    const res = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: { Authorization: `Bearer ${SENDGRID_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        personalizations: [{ to: [{ email }] }],
        from: { email: "info@powerhouseroasters.com", name: "Powerhouse Roasters" },
        subject: "Your coffee is on the way",
        content: [{
          type: "text/plain",
          value: `Hi ${first},\n\nYour Powerhouse Roasters order has shipped: ${items}.${tracking}\n\nThank you,\nWes & Michelle`
        }]
      })
    });
    if (!res.ok) console.error("shipped email rejected:", res.status);
    return res.ok;
  } catch (err) {
    console.error("shipped email failed:", err.message);
    return false;
  }
}

module.exports = { sendShippedEmail };
