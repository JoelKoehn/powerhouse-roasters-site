const { connectLambda } = require("@netlify/blobs");
const { getActor, unauthorizedResponse, hashPassword, checkPassword, loadUsers, saveUsers, publicUser } = require("./helpers/auth");

const json = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
});

const MIN_PASSWORD = 8;

// Team accounts.
// GET                                   -> { users } (admins only; everyone else gets just themselves)
// POST { action: "create", username, name, password, role }   admins
// POST { action: "reset", username, password }                admins (person must change it next sign-in)
// POST { action: "remove", username }                         admins
// POST { action: "set-role", username, role }                 admins
// POST { action: "change-own", currentPassword, newPassword } any signed-in person
exports.handler = async (event) => {
  const actor = await getActor(event);
  if (!actor) return unauthorizedResponse();

  try {
    connectLambda(event);
    const users = await loadUsers();
    const isAdmin = actor.role === "admin";

    if (event.httpMethod === "GET") {
      const list = Object.values(users)
        .filter(u => isAdmin || u.username === actor.username)
        .map(u => ({ ...publicUser(u), lastLoginAt: u.lastLoginAt || null, createdBy: u.createdBy || null }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return json(200, { users: list, me: actor });
    }
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

    const body = JSON.parse(event.body || "{}");
    const action = body.action;

    if (action === "change-own") {
      const me = users[actor.username];
      if (!me) return json(400, { error: "The shared key has no password to change here." });
      if (!checkPassword(body.currentPassword, me)) return json(400, { error: "Your current password isn't right." });
      if (String(body.newPassword || "").length < MIN_PASSWORD) return json(400, { error: `Use at least ${MIN_PASSWORD} characters.` });
      Object.assign(me, hashPassword(body.newPassword));
      me.v = (me.v || 1) + 1; // signs out other devices
      me.mustChange = false;
      await saveUsers(users);
      return json(200, { ok: true, signedOut: true });
    }

    if (!isAdmin) return json(403, { error: "Only an admin can manage accounts." });

    const uname = String(body.username || "").trim().toLowerCase();
    // A username can be a short name ("mom") or an email address.
    if (!/^[a-z0-9._+@-]{2,80}$/.test(uname)) return json(400, { error: "Use a short name or an email address, with no spaces." });
    const adminCount = Object.values(users).filter(u => u.role === "admin").length;

    if (action === "create") {
      if (users[uname]) return json(400, { error: `${uname} already has an account.` });
      const name = String(body.name || "").trim().slice(0, 60);
      if (!name) return json(400, { error: "Enter the person's name." });
      if (String(body.password || "").length < MIN_PASSWORD) return json(400, { error: `Use at least ${MIN_PASSWORD} characters for the starting password.` });
      users[uname] = {
        username: uname,
        name,
        role: body.role === "admin" ? "admin" : "member",
        ...hashPassword(body.password),
        v: 1,
        mustChange: true,
        createdAt: new Date().toISOString(),
        createdBy: actor.name
      };
      await saveUsers(users);
      return json(200, { ok: true, user: publicUser(users[uname]) });
    }

    const target = users[uname];
    if (!target) return json(404, { error: "No account with that username." });

    if (action === "reset") {
      if (String(body.password || "").length < MIN_PASSWORD) return json(400, { error: `Use at least ${MIN_PASSWORD} characters.` });
      Object.assign(target, hashPassword(body.password));
      target.v = (target.v || 1) + 1;
      target.mustChange = true;
      target.failed = 0;
      target.lockUntil = 0;
      await saveUsers(users);
      return json(200, { ok: true });
    }

    if (action === "set-role") {
      const role = body.role === "admin" ? "admin" : "member";
      if (target.role === "admin" && role !== "admin" && adminCount <= 1) return json(400, { error: "Keep at least one admin." });
      target.role = role;
      await saveUsers(users);
      return json(200, { ok: true, user: publicUser(target) });
    }

    if (action === "remove") {
      if (uname === actor.username) return json(400, { error: "You can't remove your own account." });
      if (target.role === "admin" && adminCount <= 1) return json(400, { error: "Keep at least one admin." });
      delete users[uname];
      await saveUsers(users);
      return json(200, { ok: true });
    }

    return json(400, { error: "Unknown action" });
  } catch (error) {
    console.error("team error:", error);
    return json(500, { error: error.message });
  }
};
