import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { questionEntries, questionsSha256, readSuites } from "./suites.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const CANDIDATES_FRESH_MS = 3 * DAY_MS;
const HEADROOM = 1.5;
const EXAM_PROVIDER = "opencode-go";
const LARGEST_REQUEST = { input: 100_000, output: 32_768 };

function largestRequestUsd(cost) {
  return (
    (LARGEST_REQUEST.input * Math.max(cost.input, cost.cacheWrite) +
      LARGEST_REQUEST.output * cost.output) /
    1_000_000
  );
}

function cents(usd) {
  return Math.ceil(usd * 100 - 1e-9) / 100;
}

function sittings(rounds) {
  const found = new Map();
  for (const round of [...rounds].sort((one, other) =>
    one.recordedAt.localeCompare(other.recordedAt),
  )) {
    const { model, thinkingLevel, questionsInSet } = round.exam;
    const key = JSON.stringify([round.questionsSha256, model, thinkingLevel]);
    const known = found.get(key);
    const answers = new Map([
      ...(known?.answers ?? []),
      ...round.questions.map((question) => [question.id, question]),
    ]);
    found.set(key, {
      digest: round.questionsSha256,
      model,
      thinkingLevel,
      answers,
      complete: answers.size === questionsInSet,
      recordedAt: round.recordedAt,
      usdPerQuestion:
        [...answers.values()].reduce((sum, { usd }) => sum + usd, 0) / Math.max(1, answers.size),
    });
  }
  return [...found.values()];
}

function rightAnswers({ answers }) {
  return [...answers.values()].filter(({ ok }) => ok).length;
}

function lastBest(complete, offered) {
  const still = complete.filter(({ model }) => offered.some((entry) => entry.model === model));
  const newest = still.at(-1);
  const best = still
    .filter(({ digest }) => digest === newest.digest)
    .sort((one, other) => rightAnswers(other) - rightAnswers(one))[0];
  return offered.filter(({ model }) => model === best?.model);
}

function wrongAnswers(sitting) {
  return sitting.answers.size - rightAnswers(sitting);
}

function nextLevel(sat, { thinkingLevels }) {
  const [lowest = null] = thinkingLevels;
  const reached = thinkingLevels.findLastIndex((level) =>
    sat.some(({ thinkingLevel }) => thinkingLevel === level),
  );
  if (reached === -1) return { effort: lowest };
  const at = (index) => sat.find(({ thinkingLevel }) => thinkingLevel === thinkingLevels[index]);
  const deepest = at(reached);
  const before = at(reached - 1);
  const deeper = thinkingLevels[reached + 1];
  const gained = before ? rightAnswers(deepest) - rightAnswers(before) : Number.POSITIVE_INFINITY;
  return deeper === undefined || wrongAnswers(deepest) <= 1 || gained <= 1
    ? null
    : { effort: deeper };
}

function climbing(suite, complete, models) {
  const now = complete.filter(({ digest }) => digest === suite.digest);
  return models.flatMap((entry) => {
    const sat = now.filter(({ model }) => model === entry.model);
    const next = sat.length > 0 ? nextLevel(sat, entry) : null;
    return next ? [{ candidate: entry, ...next }] : [];
  });
}

function dueIn(suite, complete, { models, firstListed, main }) {
  const nowComplete = new Set(
    complete.filter(({ digest }) => digest === suite.digest).map(({ model }) => model),
  );
  const offered = models.filter(({ model }) => !nowComplete.has(model));
  if (nowComplete.size === 0) {
    const comparedAgainst = lastBest(complete, offered);
    if (comparedAgainst.length > 0) return comparedAgainst;
  }
  const firstExamined = complete.map(({ recordedAt }) => recordedAt).sort()[0];
  const listed = ({ model }) => Date.parse(firstListed[model]);
  return offered
    .filter((entry) => listed(entry) > Date.parse(firstExamined) && (!main || entry.fitsMonthlyCap))
    .sort((one, other) => listed(one) - listed(other));
}

function sheet(suite, candidate, judge, { effort, only, cap }) {
  const { contextWindow, maxTokens, thinkingLevels } = candidate;
  return {
    suite: suite.id,
    model: candidate.model,
    api: candidate.messagesEndpoint ? "anthropic-messages" : "",
    cost: JSON.stringify(candidate.cost),
    abilities: JSON.stringify({ contextWindow, maxTokens, thinkingLevels }),
    effort: effort ?? "",
    only,
    judge_model: judge?.model ?? "",
    judge_cost: judge ? JSON.stringify(judge.cost) : "",
    cap_usd: cap.toFixed(2),
  };
}

export function namedExam({ candidates, suites, named }) {
  const refuse = (note) => ({ exams: [], notes: [note] });
  const suite = suites.find(({ id }) => id === named.suite);
  if (!suite) return refuse(`没有 ${named.suite} 这套考题`);
  const candidate = candidates.models.find(({ model }) => model === named.model);
  if (!candidate) return refuse(`生产机的模型名单里没有 ${named.model}`);
  if (candidate.provider !== EXAM_PROVIDER)
    return refuse(`${named.model} 不在 ${EXAM_PROVIDER} 的套餐里，考试没有它的钥匙`);
  const cap = Number(named.capUsd);
  if (!(cap > 0)) return refuse("要写明这一次最多花多少美元");
  const unknown = named.only
    .split(",")
    .filter((id) => id !== "" && !(suite.questionIds ?? []).includes(id));
  if (unknown.length > 0) return refuse(`${suite.id} 里没有这些题：${unknown.join("、")}`);
  const main = suite.id === candidates.mainSuite;
  const effort =
    named.effort || (main ? candidate.mainThinkingLevel : nextLevel([], candidate).effort);
  if (effort && !candidate.thinkingLevels.includes(effort))
    return refuse(
      `${named.model} 没有“${effort}”这一档，只有 ${candidate.thinkingLevels.join("、")}`,
    );
  const judge = suite.judged
    ? candidates.models.find(({ model }) => model === candidates.answering)
    : undefined;
  if (suite.judged && judge?.provider !== EXAM_PROVIDER)
    return refuse("不知道现在是哪个模型在答，或者考试没有它的钥匙，没有人判对错");
  return {
    exams: [sheet(suite, candidate, judge, { effort, only: named.only, cap })],
    notes: [`${suite.id}：按点名考 ${candidate.model}，最多 ${cap.toFixed(2)} 美元`],
  };
}

function expectedPerQuestion(complete, models, candidate, trials) {
  const byModel = new Map(models.map((entry) => [entry.model, entry.cost]));
  return (
    trials *
    Math.max(
      ...complete.map(({ model, usdPerQuestion }) => {
        const before = byModel.get(model);
        if (!before) return usdPerQuestion;
        const dearer = Math.max(
          ...["input", "output", "cacheRead", "cacheWrite"]
            .filter((part) => before[part] > 0)
            .map((part) => candidate.cost[part] / before[part]),
        );
        return usdPerQuestion * dearer;
      }),
    )
  );
}

export function examPlan({ now, candidates, rounds, suites, weeklyUsd, failedThisWeek }) {
  const notes = [];
  if (!(now - Date.parse(candidates.writtenAt) <= CANDIDATES_FRESH_MS))
    return {
      exams: [],
      notes: [`生产机上的模型名单是 ${candidates.writtenAt} 写的，太旧了，不照它考`],
    };
  if (failedThisWeek)
    return { exams: [], notes: ["7 天内有一次自动考试没考完，先查原因，不再花钱"] };
  const spent = rounds
    .filter(({ recordedAt }) => now - Date.parse(recordedAt) < WEEK_MS)
    .reduce((sum, { exam }) => sum + exam.spentUsd, 0);
  let left = weeklyUsd - spent;
  notes.push(`最近 7 天考试花了 ${spent.toFixed(2)} 美元，每周上限 ${weeklyUsd} 美元`);
  const exams = [];
  const models = candidates.models.filter(({ provider }) => provider === EXAM_PROVIDER);
  for (const suite of suites) {
    const main = suite.id === candidates.mainSuite;
    const sat = sittings(rounds.filter((round) => round.suite === suite.id));
    const complete = sat.filter((sitting) => sitting.complete);
    if (complete.length === 0) {
      notes.push(`${suite.id}：还没有一个模型考完过，第一次由人开考`);
      continue;
    }
    const judge = suite.judged
      ? models.find(({ model }) => model === candidates.answering)
      : undefined;
    if (suite.judged && !judge) {
      notes.push(`${suite.id}：还不知道现在是哪个模型在答，没有人判对错，下次再看`);
      continue;
    }
    const fresh = dueIn(suite, complete, { models, firstListed: candidates.firstListed, main });
    const due = [
      ...(main ? [] : climbing(suite, complete, models)),
      ...fresh.map((candidate) => ({
        candidate,
        effort: main ? candidate.mainThinkingLevel : nextLevel([], candidate).effort,
      })),
    ];
    if (due.length === 0) notes.push(`${suite.id}：没有要考的新款，也没有要再往上想一档的`);
    for (const { candidate, effort } of due) {
      const answered = new Set(
        sat
          .filter(
            ({ digest, model, thinkingLevel }) =>
              digest === suite.digest && model === candidate.model && thinkingLevel === effort,
          )
          .flatMap(({ answers }) => [...answers.keys()]),
      );
      const missing = suite.questionIds?.filter((id) => !answered.has(id)) ?? null;
      const count = missing?.length ?? complete.at(-1).answers.size;
      const perQuestion = expectedPerQuestion(complete, models, candidate, suite.trials) * HEADROOM;
      const reserve =
        largestRequestUsd(candidate.cost) + (judge ? largestRequestUsd(judge.cost) : 0);
      const affordable = Math.floor((left - reserve) / perQuestion);
      const asked = missing ? Math.min(count, affordable) : affordable >= count ? count : 0;
      if (!(asked >= 1)) {
        notes.push(`${suite.id}：${candidate.model} 要考，这周剩下的钱不够，等空出来再考`);
        continue;
      }
      const cap = cents(perQuestion * asked + reserve);
      left -= cap;
      const part = missing && asked < suite.questionIds.length;
      exams.push(
        sheet(suite, candidate, judge, {
          effort,
          only: part ? missing.slice(0, asked).join(",") : "",
          cap,
        }),
      );
      notes.push(
        `${suite.id}：考 ${candidate.model}（想多深：${effort ?? "不分档"}），${asked} 道题，最多 ${cap.toFixed(2)} 美元`,
      );
    }
  }
  return { exams, notes };
}

export function suitesToPlan(root, candidates) {
  const { suites, budget } = readSuites(root);
  const wanted = [...candidates.suites, candidates.mainSuite];
  return {
    weeklyUsd: budget.weeklyUsd,
    suites: wanted.map((id) => {
      const entry = suites.find((suite) => suite.id === id);
      if (!entry) throw new Error(`EXAM_SUITE_UNKNOWN ${id}`);
      const { questions, judge, run } = entry.manifest;
      const listed = questions.every((source) => typeof source === "object");
      return {
        id,
        digest: questionsSha256(root, entry.manifest),
        judged: judge !== "program",
        trials: run.trials,
        questionIds: listed
          ? questions.flatMap((source) =>
              questionEntries(root, source)
                .map(({ id: entryId }) => entryId.slice(entryId.indexOf("#") + 1))
                .filter((entryId) => entryId !== "shared"),
            )
          : null,
      };
    }),
  };
}

export function readProduction(log) {
  const values = (name) =>
    log
      .split("\n")
      .filter((line) => line.startsWith(`${name} `))
      .map((line) => JSON.parse(line.slice(name.length + 1)));
  const [candidates] = values("OPS_EVAL_EXAM_CANDIDATES");
  return { candidates: candidates ?? null, rounds: values("OPS_EVAL_EXAM_ROUND") };
}

function planned(opsLog) {
  const root = path.resolve(import.meta.dirname, "../..");
  const { candidates, rounds } = readProduction(readFileSync(opsLog, "utf8"));
  if (!candidates?.firstListed)
    return { exams: [], notes: ["生产机上还没有模型名单，等新版服务跑起来再看"] };
  const known = suitesToPlan(root, candidates);
  const { EXAM_SUITE = "auto", EXAM_MODEL, EXAM_EFFORT, EXAM_ONLY, EXAM_CAP_USD } = process.env;
  if (EXAM_SUITE !== "auto")
    return namedExam({
      candidates,
      suites: known.suites,
      named: {
        suite: EXAM_SUITE,
        model: EXAM_MODEL ?? "",
        effort: EXAM_EFFORT ?? "",
        only: EXAM_ONLY ?? "",
        capUsd: EXAM_CAP_USD,
      },
    });
  return examPlan({
    now: Date.now(),
    candidates,
    rounds,
    failedThisWeek: process.env.EXAM_FAILED_THIS_WEEK === "true",
    ...known,
  });
}

function main([opsLog]) {
  const { exams, notes } = planned(opsLog);
  for (const note of notes) console.log(note);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `exams=${JSON.stringify(exams)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
  main(process.argv.slice(2));
