export async function actorFromRequest() {
  const error = new Error("Sign in to open the deal desk.");
  error.status = 401;
  throw error;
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
    hbsName: actor.hbs_name || "",
    repName: actor.hbs_name || actor.name || "",
  };
}
