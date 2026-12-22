import { describe, expect, it } from "vitest";
import {
  type MemoryDeletionEvidence,
  type MemoryVersionEvidence,
  planMemoryDeletion,
} from "../src/services/chat-deletion-memories.ts";

const TEXTS: Readonly<Record<string, string>> = {
  "message-kept": "我住在横滨",
  "quote-kept": "住在横滨",
  "quote-deleted": "下个月搬去大阪",
};

const version = (
  eventId: number,
  contentRef: string,
  quoteRef: string | null,
  writtenInDeletedRound = false,
): MemoryVersionEvidence => ({
  eventId,
  contentRef,
  stance: null,
  quoteRef,
  writtenInDeletedRound,
});

const memory = (
  versions: readonly MemoryVersionEvidence[],
  over: Partial<MemoryDeletionEvidence> = {},
): MemoryDeletionEvidence => ({
  memoryId: "m",
  status: "active",
  staysAs: null,
  contentRef: versions.at(-1)?.contentRef ?? "",
  deletedMessageRefs: [],
  keptMessageRefs: [],
  versions,
  ...over,
});

const plan = (evidence: MemoryDeletionEvidence, forgetMemories = true) =>
  planMemoryDeletion(
    [evidence],
    {
      deletedMessages: ["我下个月搬去大阪，帮我记一下"],
      read: (ref) => TEXTS[ref],
      quoteFrom: (quote, message) => message.includes(quote),
    },
    forgetMemories,
  );

const NOTHING = { forget: [], reword: [], dropEventIds: [], clearQuoteEventIds: [], stays: [] };

describe("[ADR-0375] which memories go with a deleted round", () => {
  it("forgets a memory that only the deleted round supports", () => {
    expect(plan(memory([version(1, "c1", "quote-deleted")]))).toEqual({
      ...NOTHING,
      forget: ["m"],
    });
  });

  it("goes back to the earlier wording when only the newer one came from the deleted round", () => {
    expect(
      plan(
        memory([version(1, "c1", "quote-kept"), version(2, "c2", "quote-deleted")], {
          keptMessageRefs: ["message-kept"],
          deletedMessageRefs: ["message-deleted"],
        }),
      ),
    ).toEqual({
      ...NOTHING,
      reword: [{ memoryId: "m", contentRef: "c1", stance: null }],
      dropEventIds: [2],
    });
  });

  it("keeps the wording and drops one source when it was only said again in the deleted round", () => {
    expect(
      plan(
        memory([version(1, "c1", "quote-kept"), version(2, "c1", "quote-deleted")], {
          keptMessageRefs: ["message-kept"],
        }),
      ),
    ).toEqual({ ...NOTHING, dropEventIds: [2] });
  });

  it("forgets what Himawari worked out by itself in the deleted round", () => {
    expect(plan(memory([version(1, "c1", null, true)]))).toEqual({ ...NOTHING, forget: ["m"] });
    expect(plan(memory([version(1, "c1", null)]))).toEqual(NOTHING);
  });

  it("does not touch a memory the deleted words do not support, even when written in that round", () => {
    expect(
      plan(memory([version(1, "c1", "quote-kept", true)], { keptMessageRefs: ["message-kept"] })),
    ).toEqual(NOTHING);
  });

  it("removes only the quoted words when memories are kept, or when it is a reminder or a rule", () => {
    const quoted = [version(1, "c1", "quote-deleted")];
    expect(plan(memory(quoted), false)).toEqual({ ...NOTHING, clearQuoteEventIds: [1] });
    expect(plan(memory(quoted, { staysAs: "reminder" }))).toEqual({
      ...NOTHING,
      clearQuoteEventIds: [1],
      stays: [{ memoryId: "m", as: "reminder" }],
    });
  });
});
