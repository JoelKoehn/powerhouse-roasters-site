const crypto = require("crypto");
const { getStore, connectLambda } = require("@netlify/blobs");

// Two ways into the dashboard API:
//   1. A personal account: username + password -> a signed session token sent
//      as the x-session-token header. Every action records that person's name.
//   2. The shared dashboard key (x-admin-key), kept as a backup admin login.
// Session tokens are signed with ADMIN_DASHBOARD_KEY and carry the user's
// password version, so changing a password or removing a person signs them
// out everywhere.

const USERS_KEY = "users";

function getAdminKey(event) {
  return event.headers["x-admin-key"] || event.headers["X-Admin-Key"];
}

function getSessionToken(event) {
  return event.headers["x-session-token"] || event.headers["X-Session-Token"];
}

function secret() {
  return process.env.ADMIN_DASHBOARD_KEY || "";
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function sign(body) {
  return b64url(crypto.createHmac("sha256", secret()).update(`session.${body}`).digest());
}

function signToken(payload) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

function readToken(token) {
  if (!token || typeof token !== "string" || !secret()) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(body));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    if (!p || typeof p.exp !== "number" || p.exp < Date.now()) return null;
    return p;
  } catch (e) {
    return null;
  }
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return { salt, hash };
}

function checkPassword(password, user) {
  if (!user || !user.hash || !user.salt) return false;
  const a = Buffer.from(hashPassword(password, user.salt).hash, "hex");
  const b = Buffer.from(user.hash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function loadUsers() {
  const raw = await getStore("ops").get(USERS_KEY).catch(() => null);
  return raw ? JSON.parse(raw) : {};
}

async function saveUsers(users) {
  await getStore("ops").set(USERS_KEY, JSON.stringify(users, null, 2));
}

function publicUser(u) {
  return { username: u.username, name: u.name, role: u.role };
}

// Who is calling? Returns { username, name, role } or null.
// The shared key acts as an admin named "Shared key".
async function getActor(event) {
  const key = getAdminKey(event);
  if (key && secret() && key === secret()) {
    return { username: "shared-key", name: "Shared key", role: "admin" };
  }
  const p = readToken(getSessionToken(event));
  if (!p) return null;
  connectLambda(event);
  const users = await loadUsers();
  const u = users[p.u];
  if (!u || u.v !== p.v) return null;
  return publicUser(u);
}

async function isAuthorized(event) {
  return !!(await getActor(event));
}

function unauthorizedResponse() {
  return {
    statusCode: 401,
    body: JSON.stringify({ error: "Unauthorized" })
  };
}

module.exports = {
  getAdminKey,
  getActor,
  isAuthorized,
  unauthorizedResponse,
  signToken,
  readToken,
  hashPassword,
  checkPassword,
  loadUsers,
  saveUsers,
  publicUser
};
