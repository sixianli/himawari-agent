import { ExecutionLiveFeed } from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { thoughtTeller } from "../../apps/agent-service/src/thought-teller.ts";
import {
  longThought,
  type ScriptedReply,
} from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import { runProductionTurn } from "../fixtures/production-run-harness.ts";
import { QUICK_TALKER, startQuickTalker } from "../fixtures/quick-talker.ts";

const FAST = "pi-local-test-fast";
const EMPTY_WORDS = ["Now", "Tool", "Go", "Emit", "Stop"];
const CIRCLES = Array.from(
  { length: 1_200 },
  (_, at) => `${EMPTY_WORDS[at % EMPTY_WORDS.length]}. ${at}\n\n...\n\n`,
).join("");
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function turn(replies: readonly ScriptedReply[], inMainThread = true, whenStuck = FAST) {
  const live = new ExecutionLiveFeed();
  const told: (string | null)[] = [];
  const asked: string[] = [];
  const bubbles = new Map<string, string>();
  let longest = 0;
  live.subscribe((event) => {
    if (event.kind !== "text") return;
    const text = (bubbles.get(event.itemId) ?? "").slice(0, event.offset) + event.text;
    bubbles.set(event.itemId, text);
    longest = Math.max(longest, text.length);
  });
  const thought = live.thought.bind(live);
  live.thought = (input) => {
    told.push(input.words);
    thought(input);
  };
  const done = await runProductionTurn(
    {
      prompt: "去京都怎么走最快",
      answer: "",
      toolBatches: [],
      replies,
      tokensPerSecond: 2_000,
      execute: () => {
        throw new Error("no tool is called");
      },
      observe: false,
      inMainThread,
      otherModelRef: FAST,
      live,
      answersInTime: {
        otherRoute: () => whenStuck,
        onOtherRouteAsked: (_request, modelRef) => asked.push(modelRef),
        tellThought: async () => "在比较三条去京都的路线",
        limits: {
          otherRouteAfterMs: 300,
          tellThoughtAfterMs: 100,
          tellThoughtAgainAfterMs: 5_000,
          stopThinkingAfterMs: 60_000,
        },
      },
    },
    cleanups,
  );
  const read = openQualifiedDatabase(done.databasePath);
  try {
    const calls = read
      .prepare(
        `SELECT i.model_ref AS modelRef, i.sequence, i.logical_slot AS slot
           FROM model_invocation_identities i WHERE i.run_id = ? ORDER BY i.rowid`,
      )
      .all(done.runId) as { modelRef: string; sequence: number; slot: string }[];
    const shown = [...bubbles.values()].filter((text) => text !== "");
    return { ...done, calls, asked, told, live, shown, longest };
  } finally {
    read.close();
  }
}

describe("[ADR-0426] the main conversation answers in time on the real store", () => {
  it("keeps two requests of one round open at once, records both, and finishes with one answer", async () => {
    const round = await turn([{ text: "慢的", silentForMs: 20_000 }, { text: "坐新干线" }]);
    expect(round.failure).not.toHaveBeenCalled();
    expect(round.status).toBe("completed");
    expect(round.asked).toEqual([FAST]);
    expect(round.calls.map(({ modelRef }) => modelRef)).toEqual(["pi-local-test", FAST]);
    expect(new Set(round.calls.map(({ slot }) => slot)).size).toBe(2);
  });

  it("asks the same version again when that is the route to take, and records both", async () => {
    const round = await turn(
      [{ text: "慢的", silentForMs: 20_000 }, { text: "坐新干线" }],
      true,
      "pi-local-test",
    );
    expect(round.failure).not.toHaveBeenCalled();
    expect(round.status).toBe("completed");
    expect(round.asked).toEqual(["pi-local-test"]);
    expect(round.calls.map(({ modelRef }) => modelRef)).toEqual(["pi-local-test", "pi-local-test"]);
    expect(new Set(round.calls.map(({ slot }) => slot)).size).toBe(2);
  });

  it("REVERSE: asks one route only when the first reacts in time, and outside the main conversation", async () => {
    const quick = await turn([{ text: "坐新干线" }]);
    expect(quick.status).toBe("completed");
    expect(quick.calls).toHaveLength(1);
    const aside = await turn([{ text: "坐新干线", silentForMs: 700 }], false);
    expect(aside.status).toBe("completed");
    expect(aside.asked).toEqual([]);
    expect(aside.calls).toHaveLength(1);
  });

  it("shows what it is thinking about through the live feed and clears it when it answers", async () => {
    const round = await turn([{ thinking: longThought(500), text: "坐新干线" }]);
    expect(round.status).toBe("completed");
    expect(round.told).toEqual(["在比较三条去京都的路线", null]);
    expect(round.live.thoughtOf(round.runId)).toBeNull();
  });

  it("[I-261231-h6ak] takes an answer that goes round in circles back off the screen and shows the new one", async () => {
    const round = await turn([{ text: CIRCLES }, { text: "坐新干线" }]);
    expect(round.status).toBe("completed");
    expect(round.calls).toHaveLength(2);
    expect(round.longest).toBeGreaterThan(1_000);
    expect(round.longest).toBeLessThan(CIRCLES.length / 2);
    expect(round.shown).toEqual(["坐新干线"]);
  });

  it("writes that line through the production model composition and records its use under its own name", async () => {
    const talker = await startQuickTalker(() => "在比较三条去京都的路线");
    cleanups.push(() => talker.close());
    const tell = thoughtTeller({ talk: talker.thoughtTalk, modelRefFor: () => QUICK_TALKER });
    const about = { question: "去京都怎么走", thought: "先比三条路线", modelRef: QUICK_TALKER };
    expect(await tell(about, AbortSignal.timeout(5_000))).toBe("在比较三条去京都的路线");
    expect(JSON.stringify(talker.asked)).toContain("先比三条路线");
    await expect.poll(() => talker.used.length).toBe(1);
    expect(talker.used[0]?.runId).toMatch(/^thought-told:/u);
  });
});
