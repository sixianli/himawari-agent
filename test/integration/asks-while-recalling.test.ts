import type { ContextConversationRecallPort } from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ScriptedReply } from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import { runProductionTurn } from "../fixtures/production-run-harness.ts";

const REMEMBERED = "用户说过只坐靠窗的位子";
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function turn(replies: readonly ScriptedReply[], needed: boolean) {
  const executed: string[] = [];
  let choose: () => void = () => undefined;
  const chosen = new Promise<void>((resolve) => {
    choose = resolve;
  });
  const conversationRecall: ContextConversationRecallPort = {
    find: async () => ({
      turns: [
        { id: "turn-1", day: "2026-12-01", lines: [{ from: "user", text: "我只坐靠窗的位子" }] },
      ],
      complete: true,
      attach: async (chosenTurns) =>
        chosenTurns.size === 0
          ? undefined
          : { payloadRef: "recalled-window-seat", dataClassification: "private", turns: [] },
    }),
  };
  const done = await runProductionTurn(
    {
      prompt: "订去京都的票",
      answer: "",
      toolBatches: [],
      replies: replies.map((reply, index) =>
        index === 0 ? { ...reply, before: () => void setTimeout(choose, 60) } : reply,
      ),
      execute: ({ toolCallId }) => {
        executed.push(toolCallId);
        throw new Error("no tool may run");
      },
      observe: false,
      inMainThread: true,
      storedTexts: { "recalled-window-seat": REMEMBERED },
      recall: {
        conversationRecall,
        recallPick: {
          pick: async () => {
            await chosen;
            return {
              memories: new Set(),
              turns: new Set(needed ? ["turn-1"] : []),
              complete: true,
            };
          },
        },
      },
    },
    cleanups,
  );
  const read = openQualifiedDatabase(done.databasePath);
  try {
    const calls = read
      .prepare(
        "SELECT status, settled_at AS settledAt FROM model_invocation_identities WHERE run_id = ? ORDER BY rowid",
      )
      .all(done.runId);
    return { ...done, executed, calls };
  } finally {
    read.close();
  }
}

describe("[ADR-0429] the model is asked while old conversations are still being chosen", () => {
  it("throws the first reply away, asks again with the old conversation at the end, and books both requests", async () => {
    const round = await turn(
      [
        { text: "随便订了", tools: [{ name: "weather", id: "w", arguments: { city: "京都" } }] },
        { text: "订了靠窗的" },
      ],
      true,
    );
    expect(round.failure).not.toHaveBeenCalled();
    expect(round.status).toBe("completed");
    expect(round.executed).toEqual([]);
    expect(round.modelRequests).toHaveLength(2);
    const [first, second] = round.modelRequests.map(
      (context) => (context as { messages: readonly unknown[] }).messages,
    );
    expect(JSON.stringify(first)).not.toContain(REMEMBERED);
    expect(second?.slice(0, first?.length)).toEqual(first);
    expect(JSON.stringify(second?.at(-1))).toContain(REMEMBERED);
    expect(round.calls).toHaveLength(2);
    expect(round.calls.every((call) => (call as { settledAt: unknown }).settledAt !== null)).toBe(
      true,
    );
  });

  it("REVERSE: keeps the first reply when nothing was needed", async () => {
    const round = await turn([{ text: "订好了" }], false);
    expect(round.status).toBe("completed");
    expect(round.modelRequests).toHaveLength(1);
    expect(round.calls).toHaveLength(1);
  });
});
