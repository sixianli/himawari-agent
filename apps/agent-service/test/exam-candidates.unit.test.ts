import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { MonthEndSpend } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ExamCandidateModel,
  examCandidates,
  writeExamCandidates,
} from "../src/exam-candidates.js";

const NOW = "2027-01-06T00:00:00.000Z";
const cost = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };

function model(name: string, over: Partial<ExamCandidateModel> = {}): ExamCandidateModel {
  return {
    ref: `magpie:account/${name}`,
    model: `account/${name}`,
    usable: true,
    cost,
    thinkingLevels: ["low", "medium", "high"],
    ...over,
  };
}

function spend(usdPerDay: Record<string, number>): MonthEndSpend {
  return {
    spentUsd: 20,
    capUsd: 100,
    daysLeft: 20,
    otherUsdPerDay: 1,
    mainConversationUsdPerDay: (ref) => usdPerDay[ref] ?? null,
  };
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("[ADR-0396] 哪些模型可以拿去考", () => {
  it("写出目录里用得了的模型、价格，照现在主对话的档位考，用起来超不超本月上限", () => {
    const candidates = examCandidates({
      now: NOW,
      main: { answeredBy: "account/steady", thinkingLevel: "high" },
      models: [model("steady"), model("clever"), model("simple", { thinkingLevels: ["low"] })],
      spend: spend({
        "magpie:account/steady": 2,
        "magpie:account/clever": 4,
        "magpie:account/simple": 0.1,
      }),
    });
    expect(candidates.answering).toBe("steady");
    expect(candidates.models).toEqual([
      { model: "steady", cost, mainThinkingLevel: "high", fitsMonthlyCap: true },
      { model: "clever", cost, mainThinkingLevel: "high", fitsMonthlyCap: false },
      { model: "simple", cost, mainThinkingLevel: "low", fitsMonthlyCap: true },
    ]);
    expect(candidates.suites).toContain("memory-dream");
    expect(candidates.suites).not.toContain(candidates.mainSuite);
  });

  it("REVERSE: 用不了的不写，同一个模型有两条路只写一次；不知道花了多少就不说放得下", () => {
    const candidates = examCandidates({
      now: NOW,
      main: { answeredBy: null, thinkingLevel: null },
      models: [
        model("gone", { usable: false }),
        model("steady"),
        model("steady", { ref: "magpie:other/steady", model: "other/steady" }),
      ],
      spend: null,
    });
    expect(candidates.answering).toBeNull();
    expect(candidates.models).toEqual([
      { model: "steady", cost, mainThinkingLevel: "medium", fitsMonthlyCap: false },
    ]);
  });

  it("整份换掉上一次写的，不留半截文件", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "exam-candidates-"));
    directories.push(directory);
    const target = path.join(directory, "evals");
    const written = (name: string) =>
      examCandidates({
        now: NOW,
        main: { answeredBy: name, thinkingLevel: null },
        models: [model(name)],
        spend: null,
      });
    await writeExamCandidates(target, written("first"));
    await writeExamCandidates(target, written("second"));
    expect(await readdir(target)).toEqual(["candidates.json"]);
    expect(JSON.parse(await readFile(path.join(target, "candidates.json"), "utf8"))).toMatchObject({
      answering: "second",
      models: [{ model: "second" }],
    });
  });
});
