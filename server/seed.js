import { many, run } from "./db.js";
import { ensureTemplate, retireRemovedReps, upgradeRepTokens } from "./logic.js";
import { randomUUID } from "node:crypto";

const SEEDED_ENVELOPE = "02AE7E60-06B3-884D-83F2-CF612F2DFACC";

export async function seed() {
  await ensureTemplate();
  await removeSeededContract();
  await retireRemovedReps();
  await upgradeRepTokens();
  await assignFileIds();
  return false;
}

async function removeSeededContract() {
  const rows = await many(
    "SELECT id FROM deals WHERE lower(docusign_envelope_id) = lower(?)",
    [SEEDED_ENVELOPE],
  );
  for (const row of rows) {
    await run("DELETE FROM files WHERE deal_id = ?", [row.id]);
    await run("DELETE FROM tasks WHERE deal_id = ?", [row.id]);
    await run("DELETE FROM activity WHERE deal_id = ?", [row.id]);
    await run("DELETE FROM notifications WHERE deal_id = ?", [row.id]);
    await run("DELETE FROM deals WHERE id = ?", [row.id]);
  }
}

async function assignFileIds() {
  const rows = await many("SELECT id FROM files WHERE public_id IS NULL OR public_id = ''");
  for (const row of rows) {
    await run("UPDATE files SET public_id = ? WHERE id = ?", [randomUUID(), row.id]);
  }
}
