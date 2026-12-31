import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  ANSWER_MAX_TOKENS,
  asked,
  chatConnection,
  earlierTalk,
  middle,
  plain,
  say,
} from "./gateway-talk.mjs";

const [configPath, secretDirectory, databasePath, datasetPath, planAddress, candidatesPath] =
  process.argv.slice(2);
const MOST_USD_TO_READ = 0.03;
const LINES_PER_MODEL = 4;
const TOO_MANY = 429;
const SYSTEM = "你在和用户通电话。用一两句口语回答。";

const config = JSON.parse(readFileSync(configPath, "utf8"));
const dataset = JSON.parse(readFileSync(datasetPath, "utf8"));
const planKey = readFileSync(0, "utf8").trim();
const { baseUrl, gatewayKey, model } = chatConnection(
  config,
  secretDirectory,
  databasePath,
  "FIRST_WORD_CONNECTION_MISSING",
);
const ways = [
  {
    name: "gateway",
    address: baseUrl,
    key: gatewayKey,
    model,
    sessionHeader: "x-magpie-session",
  },
  {
    name: "straight",
    address: planAddress,
    key: planKey,
    model: model.slice(model.indexOf("/") + 1),
    sessionHeader: "x-opencode-session",
  },
].filter(({ key }) => key);

say("first_word_probe", { model, ways: ways.map(({ name }) => name) });
let failed = false;
let longestInput = 0;
const longest = Math.max(...dataset.historyCharacters);
for (const characters of dataset.historyCharacters) {
  const talks = ways.map((way) => ({
    way,
    messages: earlierTalk(dataset, characters),
    session: randomUUID(),
    heard: [],
    silent: false,
  }));
  for (const { id, says } of dataset.lines)
    for (const talk of talks.filter(({ silent }) => !silent)) {
      talk.messages.push({ role: "user", content: says });
      const { words, ...answer } = await asked(talk.way, talk.messages, talk.session, {
        system: SYSTEM,
      }).catch((error) => ({ error: plain(String(error)) }));
      say("first_word", { way: talk.way.name, characters, line: id, ...answer });
      if (answer.error) {
        failed = true;
        talk.silent = true;
        continue;
      }
      talk.heard.push(answer);
      longestInput = Math.max(longestInput, answer.input ?? 0);
      talk.messages.push({ role: "assistant", content: words || "嗯。" });
    }
  for (const { way, heard } of talks) {
    const warm = heard.slice(1);
    say("first_word_middle", {
      way: way.name,
      characters,
      sentMs: middle(warm.flatMap(({ sentMs }) => sentMs ?? [])),
      headersMs: middle(warm.map(({ headersMs }) => headersMs)),
      firstTextMs: middle(warm.flatMap(({ firstTextMs }) => firstTextMs ?? [])),
      doneMs: middle(warm.map(({ doneMs }) => doneMs)),
      output: middle(warm.flatMap(({ output }) => output ?? [])),
    });
  }
}

const listed = existsSync(candidatesPath)
  ? JSON.parse(readFileSync(candidatesPath, "utf8")).models
  : [];
const inUse = model.slice(0, model.lastIndexOf("/"));
const affordable = listed.filter(
  ({ provider, contextWindow, cost }) =>
    provider === inUse &&
    contextWindow > longestInput + ANSWER_MAX_TOKENS &&
    (cost.input * longestInput) / 1_000_000 <= MOST_USD_TO_READ,
);
say("first_word_models", { listed: listed.length, asked: affordable.map((one) => one.model) });
const [gateway] = ways;
for (const { provider, model: name, thinkingLevels } of failed ? [] : affordable) {
  const level = thinkingLevels.includes("low") ? "low" : (thinkingLevels[0] ?? null);
  const effort = level === "off" ? "none" : level;
  const messages = earlierTalk(dataset, longest);
  const session = randomUUID();
  const heard = [];
  let refused = null;
  for (const { says } of dataset.lines.slice(0, LINES_PER_MODEL)) {
    messages.push({ role: "user", content: says });
    const { words, ...answer } = await asked(
      { ...gateway, model: `${provider}/${name}` },
      messages,
      session,
      { effort, system: SYSTEM },
    ).catch((error) => ({ error: plain(String(error)) }));
    if (answer.error) {
      refused = { status: answer.status ?? null, error: answer.error };
      break;
    }
    heard.push(answer);
    messages.push({ role: "assistant", content: words || "嗯。" });
  }
  const warm = heard.slice(1);
  say("first_word_model", {
    model: name,
    effort,
    firstTextMs: middle(warm.flatMap(({ firstTextMs }) => firstTextMs ?? [])),
    each: warm.map(({ firstTextMs }) => firstTextMs),
    coldMs: heard[0]?.firstTextMs ?? null,
    input: heard[0]?.input ?? null,
    cached: warm.map(({ cached }) => cached),
    output: warm.map(({ output }) => output),
    ...(refused ? { refused } : {}),
  });
  if (refused?.status === TOO_MANY) break;
}
process.exitCode = failed ? 70 : 0;
