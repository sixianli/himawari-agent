import type { PhoneTalkModelPort } from "@himawari-agent/application/runtime-port";
import { describe, expect, it } from "vitest";
import { QUICK_TALKER, startQuickTalker } from "../../../test/fixtures/quick-talker.js";
import { otherRouteOf, quickestRouteOf } from "../src/quick-routes.js";
import { thoughtTeller } from "../src/thought-teller.js";

const listed = [{ ref: "gate:go/chat" }, { ref: "gate:go/chat-fast" }, { ref: "gate:go/alone" }];

describe("[ADR-0426] the two routes of one model", () => {
  it("finds the other version of the same model in what the gateway lists, both ways", () => {
    expect(otherRouteOf("gate:go/chat", listed)).toBe("gate:go/chat-fast");
    expect(otherRouteOf("gate:go/chat-fast", listed)).toBe("gate:go/chat");
    expect(quickestRouteOf("gate:go/chat", listed)).toBe("gate:go/chat-fast");
    expect(quickestRouteOf("gate:go/chat-fast", listed)).toBe("gate:go/chat-fast");
  });

  it("finds none for a model listed once", () => {
    expect(otherRouteOf("gate:go/alone", listed)).toBeUndefined();
    expect(quickestRouteOf("gate:go/alone", listed)).toBe("gate:go/alone");
  });
});

describe("[ADR-0426] saying what it is thinking about", () => {
  const teller = (written: string) => {
    const asked: { modelRef: string; content: string }[] = [];
    const talk = (modelRef: string): PhoneTalkModelPort => ({
      next: async ({ messages }) => {
        asked.push({ modelRef, content: messages[0]?.content ?? "" });
        return written;
      },
    });
    return {
      asked,
      tell: thoughtTeller({ talk, modelRefFor: (ref) => quickestRouteOf(ref, listed) }),
    };
  };
  const about = { question: "去京都怎么走", thought: "先比三条路线", modelRef: "gate:go/chat" };

  it("asks the quick version with the question and the latest part of the thought", async () => {
    const { asked, tell } = teller(" 在比较三条\n去京都的路线 ");
    expect(
      await tell({ ...about, thought: `${"旧".repeat(9_000)}新` }, AbortSignal.timeout(1_000)),
    ).toBe("在比较三条 去京都的路线");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.modelRef).toBe("gate:go/chat-fast");
    const { question, thought } = JSON.parse(asked[0]?.content ?? "{}");
    expect(question).toBe("去京都怎么走");
    expect(thought).toHaveLength(6_000);
    expect(thought.endsWith("新")).toBe(true);
  });

  it("goes out through the production model composition and its use is recorded under its own name", async () => {
    const talker = await startQuickTalker(() => "在比较三条去京都的路线");
    try {
      const tell = thoughtTeller({ talk: talker.thoughtTalk, modelRefFor: () => QUICK_TALKER });
      expect(await tell(about, AbortSignal.timeout(5_000))).toBe("在比较三条去京都的路线");
      expect(JSON.stringify(talker.asked)).toContain("先比三条路线");
      await expect.poll(() => talker.used.length).toBe(1);
      expect(talker.used[0]?.runId).toMatch(/^thought-told:/u);
    } finally {
      await talker.close();
    }
  });

  it("shows nothing when the model wrote nothing or wrote an answer instead of a line", async () => {
    expect(await teller("  ").tell(about, AbortSignal.timeout(1_000))).toBeNull();
    expect(await teller("坐新干线".repeat(30)).tell(about, AbortSignal.timeout(1_000))).toBeNull();
  });
});
