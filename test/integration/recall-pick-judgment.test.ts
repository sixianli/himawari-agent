import { RecallPickJudgment, type RecallPickTurn } from "@himawari-agent/application";
import { EGRESS_PLACEHOLDER_LEGEND } from "@himawari-agent/application/runtime-port";
import { RECALL_PICK_QUESTION } from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  type AskedJudgment,
  type JudgmentService,
  startJudgmentService,
} from "../fixtures/judgment-service.js";

interface AskedItem {
  readonly id: string;
  readonly 记忆?: string;
  readonly lines?: readonly Readonly<Record<string, string>>[];
}

let service: JudgmentService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});

const itemsOf = ({ data }: AskedJudgment) => data["items"] as readonly AskedItem[];
const mentions = (word: string) => (item: AskedItem) => JSON.stringify(item).includes(word);
const choosing = (needed: (item: AskedItem) => boolean) => (asked: AskedJudgment) => ({
  answers: itemsOf(asked).map((item) => ({
    id: item.id,
    choice: needed(item) ? "needed" : "not_needed",
    confidence: 60,
  })),
});
const turn = (id: string, owner: string, agent: string): RecallPickTurn => ({
  id,
  day: "2026-11-20",
  lines: [
    { from: "user", text: owner },
    { from: "himawari", text: agent },
  ],
});
const KNEE = turn("turn-knee", "上周膝盖做了手术", "好好休息，六周内别下陡坡。");
const TAXES = turn("turn-taxes", "报税要带什么", "带上源泉征收票。");

describe("[ADR-0412-D2] which old talk the reply needs", () => {
  it("asks about every old conversation and unlisted memory in one go, with the round just before, and keeps the ones that are needed", async () => {
    service = await startJudgmentService({
      kinds: ["recallPick"],
      answer: choosing(mentions("膝盖")),
    });

    const picked = await new RecallPickJudgment(service.judge).pick({
      said: "那周末去哪爬山",
      before: [
        { from: "user", text: "最近天气真好" },
        { from: "himawari", text: "周末适合出门走走。" },
      ],
      memories: [
        { id: "memory-knee", text: "主人膝盖怕冷" },
        { id: "memory-tea", text: "主人爱喝乌龙茶" },
      ],
      turns: [KNEE, TAXES],
    });

    expect([...picked.memories]).toEqual(["memory-knee"]);
    expect([...picked.turns]).toEqual(["turn-knee"]);
    expect(picked.complete).toBe(true);
    expect(service.asked).toHaveLength(1);
    expect(service.asked[0]?.data).toEqual({
      rule: `${RECALL_PICK_QUESTION.text}\n\n${EGRESS_PLACEHOLDER_LEGEND}`,
      said: "那周末去哪爬山",
      before: [{ 用户说: "最近天气真好" }, { Himawari说: "周末适合出门走走。" }],
      items: [
        { id: "m1", 记忆: "主人膝盖怕冷" },
        { id: "m2", 记忆: "主人爱喝乌龙茶" },
        {
          id: "t1",
          date: "2026-11-20",
          lines: [{ 用户说: "上周膝盖做了手术" }, { Himawari说: "好好休息，六周内别下陡坡。" }],
        },
        {
          id: "t2",
          date: "2026-11-20",
          lines: [{ 用户说: "报税要带什么" }, { Himawari说: "带上源泉征收票。" }],
        },
      ],
    });
  });

  it("REVERSE: keeps nothing when nothing is needed, and asks nothing when there is nothing to look at", async () => {
    service = await startJudgmentService({ kinds: ["recallPick"], answer: choosing(() => false) });
    const judgment = new RecallPickJudgment(service.judge);

    const picked = await judgment.pick({
      said: "好的",
      before: [],
      memories: [],
      turns: [KNEE, TAXES],
    });
    expect([picked.memories.size, picked.turns.size, picked.complete]).toEqual([0, 0, true]);

    await judgment.pick({ said: "好的", before: [], memories: [], turns: [] });
    expect(service.asked).toHaveLength(1);
  });

  it("[I-261229-z7fb] tells the rule once for the whole request, never again for each of a hundred conversations", async () => {
    service = await startJudgmentService({ kinds: ["recallPick"], answer: choosing(() => false) });
    await new RecallPickJudgment(service.judge).pick({
      said: "周末去哪爬山",
      before: [],
      memories: [],
      turns: Array.from({ length: 100 }, (_, index) => turn(`turn-${index}`, `第${index}段`, "答")),
    });
    const questions = service.asked.flatMap((asked) => Object.values(asked.questions));
    expect(questions).toHaveLength(100);
    for (const told of [RECALL_PICK_QUESTION.text, EGRESS_PLACEHOLDER_LEGEND]) {
      for (const { data } of service.asked) expect(data["rule"]).toContain(told);
      for (const instructions of questions) expect(instructions).not.toContain(told);
    }
  });

  it("asks about a hundred long old conversations in parts that each fit one judgment", async () => {
    service = await startJudgmentService({
      kinds: ["recallPick"],
      answer: choosing(mentions("第99段")),
    });

    const picked = await new RecallPickJudgment(service.judge).pick({
      said: "字".repeat(20_000),
      before: [{ from: "himawari", text: "答".repeat(5_000) }],
      memories: [],
      turns: Array.from({ length: 100 }, (_, index) =>
        turn(`turn-${index}`, `第${index}段`, "长".repeat(3_000)),
      ),
    });

    expect([...picked.turns]).toEqual(["turn-99"]);
    expect(service.asked.length).toBeGreaterThan(1);
    expect(service.asked.flatMap(itemsOf)).toHaveLength(100);
    for (const { data } of service.asked)
      expect(
        Buffer.byteLength(JSON.stringify({ ...data, rule: undefined }), "utf8"),
      ).toBeLessThanOrEqual(32_768);
  });
});

describe("[ADR-0412-D4] when the answer does not come in time", () => {
  it("keeps what the answered parts chose and says the rest was not looked at", async () => {
    service = await startJudgmentService({
      kinds: ["recallPick"],
      settings: { timeoutMs: 500 },
      answer: (asked) =>
        itemsOf(asked).some(mentions("第0段")) ? choosing(mentions("第0段"))(asked) : undefined,
    });

    const picked = await new RecallPickJudgment(service.judge).pick({
      said: "上次说的那件事",
      before: [],
      memories: [],
      turns: Array.from({ length: 60 }, (_, index) =>
        turn(`turn-${index}`, `第${index}段。`, "嗯"),
      ),
    });

    expect([...picked.turns]).toEqual(["turn-0"]);
    expect(picked.complete).toBe(false);
  });

  it("REVERSE: brings nothing when the judge refuses, and stops when the owner stops the round", async () => {
    service = await startJudgmentService({ kinds: ["recallPick"], answer: () => null });
    const judgment = new RecallPickJudgment(service.judge);
    const request = { said: "周末去哪爬山", before: [], memories: [], turns: [KNEE] };

    const refused = await judgment.pick(request);
    expect([refused.turns.size, refused.complete]).toEqual([0, false]);
    await expect(judgment.pick(request, AbortSignal.abort())).rejects.toThrow("JUDGMENT_CANCELLED");
  });
});
