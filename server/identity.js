const EMAIL_HEADERS = [
  "x-grok-user-email",
  "x-cursor-user-email",
  "x-forwarded-email",
  "x-user-email",
];
const NAME_HEADERS = [
  "x-grok-user-name",
  "x-cursor-user-name",
  "x-forwarded-user",
  "x-user-name",
];
const ID_HEADERS = ["x-grok-user-id", "x-cursor-user-id", "x-user-id"];

function header(req, names) {
  for (const name of names) {
    const value = req.headers[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export function actorFromRequest(req, db) {
  const email = header(req, EMAIL_HEADERS).toLowerCase();
  const name = header(req, NAME_HEADERS);
  const externalId = header(req, ID_HEADERS);
  if (email) {
    let user = db.prepare("SELECT * FROM users WHERE lower(email) = ?").get(email);
    if (!user) {
      const info = db.prepare(
        "INSERT INTO users (name, email, role, title, hbs_name) VALUES (?, ?, 'team', 'Team', ?)",
      ).run(name || email, email, name || "");
      user = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(info.lastInsertRowid));
    }
    return { ...user, source: "grok", externalId };
  }
  const dakota = db.prepare("SELECT * FROM users WHERE email = ?").get("dakota@selltoltd.com");
  return { ...dakota, source: "preview", externalId: "" };
}

export function publicActor(actor) {
  if (!actor) return null;
  return {
    id: actor.id,
    name: actor.name,
    email: actor.email,
    role: actor.role,
    title: actor.title,
    source: actor.source || "preview",
    canEditWorkflow: actor.role === "manager",
    canOverride: actor.role === "manager",
  };
}
