import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { MonthEndSpend } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ExamCandidateModel,
  examCandidates,
  readFirstListed,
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
    contextWindow: 200_000,
    maxTokens: 32_768,
    messagesEndpoint: false,
    ...over,
  };
}

const listed = {
  provider: "account",
  messagesEndpoint: false,
  contextWindow: 200_000,
  maxTokens: 32_768,
  thinkingLevels: ["low", "medium", "high"],
  cost,
};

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
      firstListed: {},
    });
    expect(candidates.answering).toBe("steady");
    expect(candidates.models).toEqual([
      { ...listed, model: "steady", mainThinkingLevel: "high", fitsMonthlyCap: true },
      { ...listed, model: "clever", mainThinkingLevel: "high", fitsMonthlyCap: false },
      {
        ...listed,
        thinkingLevels: ["low"],
        model: "simple",
        mainThinkingLevel: "low",
        fitsMonthlyCap: true,
      },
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
      firstListed: {},
    });
    expect(candidates.answering).toBeNull();
    expect(candidates.models).toEqual([
      { ...listed, model: "steady", mainThinkingLevel: "medium", fitsMonthlyCap: false },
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
        firstListed: {},
      });
    await writeExamCandidates(target, written("first"));
    await writeExamCandidates(target, written("second"));
    expect(await readdir(target)).toEqual(["candidates.json"]);
    expect(JSON.parse(await readFile(path.join(target, "candidates.json"), "utf8"))).toMatchObject({
      answering: "second",
      models: [{ model: "second" }],
    });
  });

  it("记住每个模型哪天头一次在名单里，下架过再回来也不算新款；没写过名单就从现在算起", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "exam-candidates-"));
    directories.push(directory);
    const look = async (now: string, names: readonly string[]) =>
      writeExamCandidates(
        directory,
        examCandidates({
          now,
          main: { answeredBy: null, thinkingLevel: null },
          models: names.map((name) => model(name)),
          spend: null,
          firstListed: await readFirstListed(directory),
        }),
      );
    expect(await readFirstListed(directory)).toEqual({});
    await look("2027-01-01T00:00:00.000Z", ["steady", "gone"]);
    await look("2027-01-02T00:00:00.000Z", ["steady"]);
    await look("2027-01-03T00:00:00.000Z", ["steady", "gone", "fresh"]);
    expect(await readFirstListed(directory)).toEqual({
      steady: "2027-01-01T00:00:00.000Z",
      gone: "2027-01-01T00:00:00.000Z",
      fresh: "2027-01-03T00:00:00.000Z",
    });
  });
});
