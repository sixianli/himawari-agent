import {
  promptCatalogEntries,
  RECOVERY_BOARD_HEADER,
  TOOL_RECOVERY_WAIT_CANCEL,
  TOOL_RECOVERY_WAIT_CREATE,
  TOOL_RESULT_RECOVERY_REJECTED,
  TRUSTED_PROMPT_TEXTS,
} from "@himawari-agent/prompt-catalog";
import { expect, it } from "vitest";
import { toolRecoveryDescriptors } from "../src/production-tool-recovery.js";

it("[ADR-0400] lists every prompt about waiting for a broken tool for review and sends the fixed ones to the model unmasked", () => {
  const reviewed = new Set(promptCatalogEntries().map(({ id }) => id));
  for (const { id, text } of [
    TOOL_RECOVERY_WAIT_CREATE,
    TOOL_RECOVERY_WAIT_CANCEL,
    TOOL_RESULT_RECOVERY_REJECTED,
    RECOVERY_BOARD_HEADER,
  ]) {
    expect(reviewed).toContain(id);
    expect(TRUSTED_PROMPT_TEXTS).toContain(text);
  }
  expect(toolRecoveryDescriptors()).toMatchObject([
    { name: "recovery_wait_create", description: TOOL_RECOVERY_WAIT_CREATE.text },
    { name: "recovery_wait_cancel", description: TOOL_RECOVERY_WAIT_CANCEL.text },
  ]);
});
