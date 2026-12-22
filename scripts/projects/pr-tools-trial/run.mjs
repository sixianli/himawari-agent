#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { agentWorks, extensionPath, installExtension, runTests } from "./computer.mjs";
import { githubApi, TrialRepository } from "./github.mjs";
import { grade, table } from "./grade.mjs";
import { openRelay, Purse } from "./relay.mjs";
import { SCENARIOS } from "./scenarios.mjs";
import { taskFor, VARIANTS } from "./variants.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENT_LIMIT_MS = 12 * 60_000;
const READY_LIMIT_MS = 5 * 60_000;

function setting(name) {
  const value = process.env[name];
  if (!value) throw new Error(`TRIAL_SETTING_MISSING ${name}`);
  return value;
}

const named = (all, wanted) =>
  wanted === "" ? all : all.filter(({ name }) => wanted.split(",").includes(name));

async function main() {
  const image = setting("TRIAL_IMAGE");
  const repository = setting("TRIAL_REPOSITORY");
  const model = setting("TRIAL_MODEL");
  const price = JSON.parse(setting("TRIAL_PRICE"));
  const total = Number(setting("TRIAL_CAP_USD"));
  const out = path.resolve(setting("TRIAL_OUT"));
  const tokens = JSON.parse(readFileSync(setting("TRIAL_TOKENS"), "utf8"));
  const variants = named(VARIANTS, process.env.TRIAL_VARIANTS ?? "");
  const scenarios = named(SCENARIOS, process.env.TRIAL_SCENARIOS ?? "");
  if (!(total > 0 && total <= 5) || variants.length === 0 || scenarios.length === 0)
    throw new Error("TRIAL_SETTING_INVALID");
  await mkdir(out, { recursive: true });
  const purse = new Purse({ total, each: (total / (variants.length * scenarios.length)) * 1.5 });
  const relay = await openRelay({
    host: setting("TRIAL_RELAY_HOST"),
    key: setting("EVAL_API_KEY"),
    model,
    price,
    purse,
    upstream: "https://api.anthropic.com",
  });
  const trial = new TrialRepository({ api: githubApi({ token: tokens.harness }), repository });
  const results = [];
  const hide = (text) => text.replaceAll(repository, "[repository]");

  const one = async (variant, scenario) => {
    const id = `${variant.name}-${scenario.name}`;
    const prefix = `pr-tools-trial/${setting("TRIAL_RUN")}/${id}`;
    const branches = { base: `${prefix}/base`, head: `${prefix}/change` };
    const result = { variant: variant.name, scenario: scenario.name, passed: false, dollars: 0 };
    Object.assign(result, { ended: "not_started", turns: 0, seconds: 0, extensionUsed: 0 });
    let prepared = null;
    try {
      prepared = await trial.prepare(scenario, prefix);
      if (!(await trial.ready(prepared, scenario, READY_LIMIT_MS)))
        throw new Error("SCENARIO_NOT_READY");
      const given = path.join(out, "given", id);
      await mkdir(given, { recursive: true });
      const extension = variant.extension ? [extensionPath(variant.extension)] : [];
      writeFileSync(path.join(given, "settings.json"), JSON.stringify({ packages: extension }));
      const providers = { anthropic: { baseUrl: relay.url(id) } };
      writeFileSync(path.join(given, "models.json"), JSON.stringify({ providers }));
      if (variant.extension)
        await cp(path.join(out, "extensions", variant.name), path.join(given, "extension"), {
          recursive: true,
          verbatimSymlinks: true,
        });
      const from = Date.now();
      const log = path.join(out, `${id}.events.jsonl`);
      const worked = await agentWorks({
        ...{ image, given, model, log, limitMs: AGENT_LIMIT_MS },
        origin: `https://github.com/${repository}.git`,
        name: `pr-tools-trial-${id}`,
        token: tokens.agent,
        branch: prepared.branches.head,
        task: taskFor(variant, prepared.url),
      });
      writeFileSync(log, hide(readFileSync(log, "utf8")));
      const seen = await trial.look(prepared);
      const files = await trial.filesAt(seen.head);
      const asked = { ...files, "test/asked-for.test.mjs": scenario.hidden };
      const folder = path.join(out, "check", id);
      const hiddenPassed = await runTests({ image, folder, files: asked });
      const own = worked.tools.filter((name) => /^(?:pi_|merge_ready|git_conflict)/u.test(name));
      Object.assign(result, grade(scenario, prepared, seen, files, hiddenPassed), {
        ended: worked.ended,
        turns: worked.turns,
        seconds: Math.round((Date.now() - from) / 1000),
        extensionUsed: own.length,
        questions: worked.asked,
        tools: worked.tools,
        said: hide(worked.said),
      });
    } catch (error) {
      result.problem = hide(error.message);
    } finally {
      result.dollars = purse.spentBy(id);
      result.leftBehind = (
        await trial.clear({ number: prepared?.number, branches: prepared?.branches ?? branches })
      ).length;
    }
    results.push(result);
    const cost = result.dollars.toFixed(3);
    console.log(`PR_TOOLS_TRIAL ${id} ${result.passed ? "PASS" : "FAIL"} usd=${cost}`);
    if (result.problem) console.log(`PR_TOOLS_TRIAL ${id} problem ${result.problem}`);
  };

  try {
    for (const { name, extension } of variants)
      if (extension)
        await installExtension({
          image,
          folder: path.join(out, "extensions", name),
          lockfiles: path.join(HERE, "extensions", name),
        });
    await Promise.all(
      variants.map(async (variant) => {
        for (const scenario of scenarios) await one(variant, scenario);
      }),
    );
  } finally {
    await relay.close();
    writeFileSync(path.join(out, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
    const summary = `${table(results)}\n\n合计 ${purse.spent.toFixed(3)} 美元，上限 ${total} 美元。\n`;
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  }
  if (results.some(({ problem }) => problem)) process.exitCode = 1;
}

await main();
