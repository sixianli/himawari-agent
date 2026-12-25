import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { JINA_V5_SMALL_INT8_PROFILE } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import {
  CONVERSATIONS_DATASET,
  evaluateConversationRecall,
} from "../integration/memory-retrieval-eval/conversations.ts";
import {
  evaluateRetrieval,
  RETRIEVAL_DATASETS,
  type RetrievalEvaluationOptions,
  type RetrievalRound,
} from "../integration/memory-retrieval-eval/evaluate.ts";
import {
  assertCpuMatchesProduction,
  findArtifact,
  GATE_STATE_ROOT,
  readBaseline,
  regressions,
  scoreOf,
} from "../integration/memory-retrieval-eval/gate.ts";
import {
  picksAsRecorded,
  readPicksAsRecorded,
  recordPicks,
} from "../integration/memory-retrieval-eval/recorded-picks.ts";
import { useSqliteContractExecution } from "../integration/sqlite-contract-execution.fixture.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const STATE_ROOT = path.resolve(
  process.env["HIMAWARI_MEMORY_GATE_STATE_ROOT"] ?? path.join(ROOT, GATE_STATE_ROOT),
);
const OUTPUT = path.resolve(
  process.env["HIMAWARI_MEMORY_GATE_OUTPUT"] ?? path.join(ROOT, ".ci-output/memory-retrieval/gate"),
);

describe("memory retrieval regression gate", () => {
  useSqliteContractExecution("worker");

  const memories = async (options: RetrievalEvaluationOptions) =>
    (await evaluateRetrieval(options)).round;
  const rounds: readonly (readonly [
    string,
    string,
    (options: RetrievalEvaluationOptions) => Promise<RetrievalRound>,
  ])[] = [
    ...Object.entries(RETRIEVAL_DATASETS).map(([name, file]) => [name, file, memories] as const),
    [
      "conversations",
      CONVERSATIONS_DATASET,
      (options) =>
        evaluateConversationRecall({
          ...options,
          pick: readPicksAsRecorded(ROOT, CONVERSATIONS_DATASET),
        }),
    ],
  ];
  for (const [name, file, evaluate] of rounds)
    it(
      `${name} scores no worse than the committed baseline with the production model`,
      async () => {
        assertCpuMatchesProduction();
        const profile = JINA_V5_SMALL_INT8_PROFILE;
        const artifactSha256 = await findArtifact(STATE_ROOT, profile.model);
        const round = await evaluate({
          datasetPath: path.join(ROOT, file),
          datasetName: name,
          profile,
          thresholds: [profile.chatMinimumSimilarity],
          queryChunks: true,
          local: { stateRoot: STATE_ROOT, artifactSha256 },
        });
        await mkdir(OUTPUT, { recursive: true });
        await writeFile(path.join(OUTPUT, `${name}.json`), `${JSON.stringify(round)}\n`);
        const baseline = await readBaseline(ROOT);
        expect(
          regressions(baseline, round),
          `这次的分数 ${JSON.stringify(scoreOf(round))}`,
        ).toEqual([]);
      },
      10 * 60 * 1000,
    );
});

describe("the judge's recorded answers stand in the free gate only while they still count", () => {
  const conversations = {
    turns: [
      { id: "knee", owner: "膝盖刚动过手术" },
      { id: "bike", owner: "自行车后轮漏气" },
    ],
    queries: [{ id: "q1", text: "周末去哪爬山" }],
  };
  const recorded = recordPicks("magpie:jev/jev-1.16", [{ id: "q1", picked: ["knee"] }]);
  const offered = (...owners: readonly string[]) => ({
    said: "周末去哪爬山",
    before: [],
    memories: [],
    turns: owners.map((text, index) => ({
      id: `turn-${index}`,
      day: "2026-10-29",
      lines: [{ from: "user" as const, text }],
    })),
  });

  it("picks what the judge picked, and REVERSE cannot pick a conversation the search never offered", async () => {
    const pick = picksAsRecorded(recorded, conversations);
    const both = await pick.pick(offered("自行车后轮漏气", "膝盖刚动过手术"));
    expect([...both.turns]).toEqual(["turn-1"]);
    const lost = await pick.pick(offered("自行车后轮漏气"));
    expect([...lost.turns]).toEqual([]);
  });

  it("refuses answers given to another wording of the question, and questions nobody answered", async () => {
    expect(() =>
      picksAsRecorded({ ...recorded, questionSha256: "0".repeat(64) }, conversations),
    ).toThrow("MEMORY_GATE_QUESTION_CHANGED");
    const pick = picksAsRecorded({ ...recorded, picked: {} }, conversations);
    await expect(pick.pick(offered("膝盖刚动过手术"))).rejects.toThrow(
      "MEMORY_GATE_PICK_NOT_RECORDED q1",
    );
  });
});
