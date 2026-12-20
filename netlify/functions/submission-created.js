const { getStore, connectLambda } = require("@netlify/blobs");

// Netlify runs this automatically after every verified (non-spam) form
// submission on the site: contact form, wholesale inquiry and the email
// signup popup. It saves a copy to the dashboard's Messages tab.
const LABELS = {
  contact: "Contact form",
  "wholesale-inquiry": "Wholesale inquiry",
  "email-signup": "Email signup"
};
const SKIP = new Set(["bot-field", "form-name"]);

exports.handler = async (event) => {
  try {
    connectLambda(event);
    const { payload } = JSON.parse(event.body || "{}");
    if (!payload || typeof payload !== "object" || !payload.form_name) {
      return { statusCode: 400, body: "Bad payload" };
    }
    const data = {};
    for (const [k, v] of Object.entries(payload.data || {})) {
      if (SKIP.has(k) || k === "ip" || k === "user_agent") continue;
      if (Object.keys(data).length >= 30) break;
      data[String(k).slice(0, 60)] = String(v ?? "").slice(0, 4000);
    }
    const id = String(payload.id || `${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60) || `${Date.now()}`;
    const message = {
      id,
      form: String(payload.form_name).slice(0, 60),
      formLabel: LABELS[payload.form_name] || String(payload.form_name).slice(0, 60),
      receivedAt: payload.created_at || new Date().toISOString(),
      name: data.name || "",
      email: data.email || payload.email || "",
      phone: data.phone || "",
      business: data.business || "",
      subject: data.subject || "",
      message: data.message || "",
      data,
      handled: false
    };
    await getStore("messages").set(`msg/${id}.json`, JSON.stringify(message, null, 2));
    return { statusCode: 200, body: "ok" };
  } catch (error) {
    console.error("submission-created error:", error);
    return { statusCode: 500, body: "error" };
  }
};
