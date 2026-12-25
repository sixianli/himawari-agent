import {
  OWED_BOARD_EMPTY,
  OWED_BOARD_HEADER,
  promptCatalogEntries,
  SUBTHREAD_IDENTITY,
  TOOL_ABILITY_LIST,
  TOOL_OWED_RECORD,
  TOOL_OWED_REVIEW_DONE,
  TOOL_OWED_UPDATE,
  TRUSTED_PROMPT_TEXTS,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { owedToolDescriptors } from "../src/production-owed.js";
import { HIMAWARI_IDENTITY } from "../src/production-run-policy.js";

describe("[ADR-0377] what the model is told about things it still owes", () => {
  it("tells the main conversation to record a missing ability in the same turn, and which failures not to record", () => {
    expect(HIMAWARI_IDENTITY).toContain("同一轮就记进欠着的事，不问用户要不要记");
    expect(HIMAWARI_IDENTITY).toContain(
      "换谁都办不到的、法律不许的、别人不肯的、用户没同意的、一时断线出错的，直说原因，不记",
    );
  });

  it("has a subthread hand back which ability was missing instead of recording it itself", () => {
    expect(SUBTHREAD_IDENTITY.text).toContain("写明差的是哪样、已经做到哪一步");
    expect(SUBTHREAD_IDENTITY.text).not.toContain("同一轮就记进欠着的事");
  });

  it("lists every owed prompt for review and sends the fixed ones to the model unmasked", () => {
    const reviewed = new Set(promptCatalogEntries().map(({ id }) => id));
    for (const { id, text } of [
      TOOL_OWED_RECORD,
      TOOL_OWED_UPDATE,
      TOOL_OWED_REVIEW_DONE,
      OWED_BOARD_HEADER,
      OWED_BOARD_EMPTY,
      TOOL_ABILITY_LIST,
    ]) {
      expect(reviewed).toContain(id);
      expect(TRUSTED_PROMPT_TEXTS).toContain(text);
    }
    expect(owedToolDescriptors()).toMatchObject([
      { name: "ability_list", description: TOOL_ABILITY_LIST.text },
      { name: "owed_record", description: TOOL_OWED_RECORD.text },
      { name: "owed_update", description: TOOL_OWED_UPDATE.text },
      { name: "owed_review_done", description: TOOL_OWED_REVIEW_DONE.text },
    ]);
  });
});
