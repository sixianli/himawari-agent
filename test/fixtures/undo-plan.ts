import type { ActionUndoPlan, ActionUndoResult } from "@himawari-agent/application";

export async function carryOut(
  planned: Promise<ActionUndoPlan>,
  undoId = "action-undo:test",
): Promise<ActionUndoResult> {
  const plan = await planned;
  return typeof plan === "string" ? plan : plan.apply(undoId);
}
