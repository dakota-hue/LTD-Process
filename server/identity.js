import { getIdentity } from "../cursor/identity.js";
import { one, run } from "./db.js";

export async function actorFromRequest(req) {
  const identity = await getIdentity(req);
  if (!identity.verified || identity.kind !== "person" || !identity.email) {
    const error = new Error("Sign in to open the deal desk.");
    error.status = 401;
    throw error;
  }
  const email = identity.email.toLowerCase();
  let user = await one("SELECT * FROM users WHERE lower(email) = ?", [email]);
  if (!user) {
    const name = identity.name || email;
    const info = await run(
      "INSERT INTO users (name, email, role, title, hbs_name) VALUES (?, ?, 'team', 'Team', '')",
      [name, email],
    );
    user = await one("SELECT * FROM users WHERE id = ?", [Number(info.lastInsertRowid)]);
  }
  return { ...user, source: "signed-in" };
}

export function publicActor(actor) {
  if (!actor) return null;
  return {
    id: actor.id,
    name: actor.name,
    email: actor.email,
    role: actor.role,
    title: actor.title,
    source: actor.source || "signed-in",
    canEditWorkflow: actor.role === "manager",
    canOverride: actor.role === "manager",
  };
}
