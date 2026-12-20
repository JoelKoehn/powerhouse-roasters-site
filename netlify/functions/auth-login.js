const { connectLambda } = require("@netlify/blobs");
const { getActor, signToken, checkPassword, loadUsers, saveUsers, publicUser } = require("./helpers/auth");

const LOCK_AFTER = 5;               // wrong passwords in a row
const LOCK_MS = 15 * 60 * 1000;     // then locked for 15 minutes
const SHORT_MS = 12 * 60 * 60 * 1000;      // signed in for 12 hours
const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000; // or 30 days on a trusted device

const json = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
});

// POST { username, password, remember } -> { token, user, expiresAt }
// GET with x-session-token or x-admin-key -> { user } (who am I)
exports.handler = async (event) => {
  try {
    connectLambda(event);

    if (event.httpMethod === "GET") {
      const actor = await getActor(event);
      return actor ? json(200, { user: actor }) : json(401, { error: "Signed out" });
    }
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

    const { username, password, remember } = JSON.parse(event.body || "{}");
    const uname = String(username || "").trim().toLowerCase();

    // No name: the password is the shared dashboard key.
    if (!uname) {
      const actor = await getActor({ headers: { "x-admin-key": String(password || "") } });
      if (!actor) return json(401, { error: "Incorrect name or password." });
      return json(200, { user: actor, sharedKey: true });
    }

    const users = await loadUsers();
    const user = users[uname];
    if (!user) return json(401, { error: "Incorrect name or password." });

    if (user.lockUntil && user.lockUntil > Date.now()) {
      const mins = Math.ceil((user.lockUntil - Date.now()) / 60000);
      return json(429, { error: `Too many wrong tries. Try again in ${mins} minute${mins === 1 ? "" : "s"}.` });
    }

    if (!checkPassword(password, user)) {
      user.failed = (user.failed || 0) + 1;
      if (user.failed >= LOCK_AFTER) { user.lockUntil = Date.now() + LOCK_MS; user.failed = 0; }
      await saveUsers(users);
      return json(401, { error: "Incorrect name or password." });
    }

    if (user.failed || user.lockUntil) { user.failed = 0; user.lockUntil = 0; }
    user.lastLoginAt = new Date().toISOString();
    await saveUsers(users);

    const expiresAt = Date.now() + (remember ? REMEMBER_MS : SHORT_MS);
    const token = signToken({ u: user.username, v: user.v, exp: expiresAt });
    return json(200, { token, user: publicUser(user), expiresAt, mustChangePassword: !!user.mustChange });
  } catch (error) {
    console.error("auth-login error:", error);
    return json(500, { error: "Sign-in failed. Try again." });
  }
};

