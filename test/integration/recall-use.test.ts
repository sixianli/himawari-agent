import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type ContextConversationRecallRequest,
  RecallUseJudgment,
  type RuntimeRequest,
} from "@himawari-agent/application";
import { RECALL_USE_QUESTION } from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionRecallCitations } from "../../apps/agent-service/src/production-recall-citations.js";
import {
  ProductionRecallUse,
  recallUseFile,
} from "../../apps/agent-service/src/production-recall-use.js";
import {
  type AskedJudgment,
  type JudgmentService,
  startJudgmentService,
} from "../fixtures/judgment-service.js";

const NOW = "2026-12-28T12:00:00.000Z";
const KNEE = "2026-12-20 thread-knee#3\n用户：上周膝盖做了手术\nHimawari：三个月内别走陡坡。";
const BOOK = "2026-12-21 thread-book#5\n用户：这本书值得看吗\nHimawari：前五章值得看。";
const SAID = "周末去哪爬山";
const REPLY = "膝盖还在恢复，去多摩川边走平路吧。";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const turn = (conversationId: string, sequence: number, text: string) => ({
  conversationId,
  sequence,
  day: "2026-12-20",
  startedAt: "2026-12-20T01:00:00.000Z",
  preview: text.slice(0, 10),
  text,
});

async function measuring(answer: (asked: AskedJudgment) => unknown) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-recall-use-"));
  cleanups.push(() => rm(stateRoot, { recursive: true, force: true }));
  const judging: JudgmentService = await startJudgmentService({ kinds: ["recallUse"], answer });
  cleanups.push(() => judging.close());
  const failures: unknown[] = [];
  const use = new ProductionRecallUse({
    judgment: new RecallUseJudgment(judging.judge),
    readText: async (ref) => (ref === "payload-said" ? SAID : undefined),
    stateRoot,
    clock: { now: () => NOW },
    onFailure: (error) => failures.push(error),
  });
  const citations = new ProductionRecallCitations(
    async () => undefined,
    (round) => use.answered(round),
  );
  return {
    judging,
    failures,
    file: recallUseFile(stateRoot),
    round: async (turns: readonly ReturnType<typeof turn>[], reply: string) => {
      const port = citations.conversations({
        find: async () => ({
          turns: [],
          complete: true,
          attach: async () => ({
            payloadRef: "payload-recall",
            dataClassification: "private" as const,
            turns,
          }),
        }),
      });
      const found = await port.find({
        runId: "run-hike",
        queryRef: "payload-said",
      } as ContextConversationRecallRequest);
      await found?.attach(new Set(), true);
      citations.finalAnswer("run-hike", reply);
      await citations.recordUsed({
        runId: "run-hike",
        dataClassification: "private",
      } as RuntimeRequest);
      await use.settled();
    },
  };
}

const usedWhen = (word: string) => (asked: AskedJudgment) => ({
  answers: (asked.data["items"] as readonly { readonly id: string }[]).map((item) => ({
    id: item.id,
    choice: JSON.stringify(item).includes(word) ? "used" : "not_used",
    confidence: 90,
  })),
});

describe("[ADR-0412-D7] whether the old conversations given to the model were used in the answer", () => {
  it("asks about each passage once the answer is written and keeps only the verdicts, readable by the service alone", async () => {
    const { judging, file, round, failures } = await measuring(usedWhen("膝盖"));

    await round(
      [turn("thread-knee", 3, KNEE), turn("thread-book", 5, BOOK)],
      `${REPLY}\n〔引用 thread-knee#3〕`,
    );

    expect(failures).toEqual([]);
    expect(judging.asked).toHaveLength(1);
    expect(judging.asked[0]?.system).toContain(RECALL_USE_QUESTION.text);
    expect(judging.asked[0]?.data).toMatchObject({
      said: SAID,
      reply: REPLY,
      items: [
        { id: "t1", 以前的对话: KNEE },
        { id: "t2", 以前的对话: BOOK },
      ],
    });
    const saved = await readFile(file, "utf8");
    expect(JSON.parse(saved)).toEqual({
      schema: "himawari-recall-use.v1",
      at: NOW,
      runId: "run-hike",
      passages: [
        { cited: true, used: true },
        { cited: false, used: false },
      ],
    });
    expect(saved).not.toContain("膝盖");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("REVERSE: a round that brought nothing back asks nothing and writes nothing", async () => {
    const { judging, file, round } = await measuring(usedWhen("膝盖"));

    await round([], "好。");

    expect(judging.asked).toEqual([]);
    await expect(readFile(file, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("REVERSE: when the judge does not answer, the round is kept as not judged instead of not used", async () => {
    const { file, round, failures } = await measuring(() => null);

    await round([turn("thread-knee", 3, KNEE)], REPLY);

    expect(failures).toHaveLength(1);
    expect(JSON.parse(await readFile(file, "utf8")).passages).toEqual([
      { cited: false, used: null },
    ]);
  });
});
