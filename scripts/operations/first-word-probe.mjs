import { randomUUID } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const [configPath, secretDirectory, databasePath, datasetPath, planAddress, candidatesPath] =
  process.argv.slice(2);
const EFFORT = "medium";
const ANSWER_MAX_TOKENS = 2_048;
const ANSWER_MS = 60_000;
const MOST_USD_TO_READ = 0.03;
const LINES_PER_MODEL = 4;
const TOO_MANY = 429;
const SYSTEM = "你在和用户通电话。用一两句口语回答。";

let bodySent = () => {};
subscribe("undici:request:bodySent", () => bodySent());

const say = (name, fields) => console.log(`OPS_MODEL ${name} ${JSON.stringify(fields)}`);
const plain = (text) => text.replace(/[^\x20-\x7e]/gu, "?").slice(0, 300);
const middle = (values) =>
  [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)] ?? null;
const refuse = (code, reason) => {
  console.error(`OPS_REFUSED ${code}: ${reason}`);
  process.exit(70);
};

const config = JSON.parse(readFileSync(configPath, "utf8"));
const dataset = JSON.parse(readFileSync(datasetPath, "utf8"));
const planKey = readFileSync(0, "utf8").trim();
const primary = (config.modelDescriptors ?? []).find(
  ({ role, provider }) => role === "primary" && provider === "magpie",
);
const secret = (config.secretReferences ?? []).find(({ ref }) => ref === primary?.secretRef);
if (!primary || !secret)
  refuse("FIRST_WORD_CONNECTION_MISSING", "the configuration names no gateway or no key reference");
const gatewayKey = readFileSync(
  `${secretDirectory}/${secret.ref}.${secret.version}`,
  "utf8",
).trim();
const chosen =
  new DatabaseSync(databasePath, { readOnly: true })
    .prepare("SELECT model_ref FROM owner_preferences LIMIT 1")
    .get()?.model_ref ?? "";
const model = chosen.startsWith("magpie:") ? chosen.slice("magpie:".length) : primary.model;

function earlierTalk(characters) {
  const messages = [];
  for (let day = 1, written = 0; written < characters; day += 1) {
    const pair = dataset.earlier[day % dataset.earlier.length];
    const filled = (text) =>
      text
        .replaceAll("{n}", String(day))
        .replaceAll("{place}", dataset.places[day % dataset.places.length])
        .replaceAll("{thing}", dataset.things[day % dataset.things.length]);
    const asks = filled(pair.asks);
    const answers = filled(pair.answers);
    messages.push({ role: "user", content: asks }, { role: "assistant", content: answers });
    written += asks.length + answers.length;
  }
  return messages;
}

async function asked(way, messages, session, effort = EFFORT) {
  const body = JSON.stringify({
    model: way.model,
    messages: [{ role: "system", content: SYSTEM }, ...messages],
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: ANSWER_MAX_TOKENS,
    ...(effort === null ? {} : { reasoning_effort: effort }),
  });
  const started = performance.now();
  const passed = () => Math.round(performance.now() - started);
  let sentMs = null;
  bodySent = () => {
    sentMs ??= passed();
  };
  const response = await fetch(`${way.address.replace(/\/+$/u, "")}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${way.key}`,
      "content-type": "application/json",
      [way.sessionHeader]: session,
    },
    body,
    signal: AbortSignal.timeout(ANSWER_MS),
  });
  const headersMs = passed();
  if (!response.ok)
    return { status: response.status, headersMs, error: plain(await response.text()) };
  const decoder = new TextDecoder();
  let waiting = "";
  let firstBytesMs = null;
  let firstTextMs = null;
  let words = "";
  let usage = {};
  for await (const chunk of response.body) {
    firstBytesMs ??= passed();
    waiting += decoder.decode(chunk, { stream: true });
    const lines = waiting.split("\n");
    waiting = lines.pop() ?? "";
    for (const line of lines) {
      const data = line.startsWith("data:") ? line.slice("data:".length).trim() : "";
      if (!data || data === "[DONE]") continue;
      const event = JSON.parse(data);
      usage = event.usage ?? usage;
      const text = event.choices?.[0]?.delta?.content;
      if (!text) continue;
      firstTextMs ??= passed();
      words += text;
    }
  }
  return {
    words,
    status: response.status,
    kilobytes: Math.round(Buffer.byteLength(body) / 1_024),
    sentMs,
    headersMs,
    firstBytesMs,
    firstTextMs,
    doneMs: passed(),
    input: usage.prompt_tokens ?? null,
    cached: usage.prompt_tokens_details?.cached_tokens ?? null,
    output: usage.completion_tokens ?? null,
  };
}

const ways = [
  {
    name: "gateway",
    address: primary.baseUrl,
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
    messages: earlierTalk(characters),
    session: randomUUID(),
    heard: [],
    silent: false,
  }));
  for (const { id, says } of dataset.lines)
    for (const talk of talks.filter(({ silent }) => !silent)) {
      talk.messages.push({ role: "user", content: says });
      const { words, ...answer } = await asked(talk.way, talk.messages, talk.session).catch(
        (error) => ({ error: plain(String(error)) }),
      );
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
  const messages = earlierTalk(longest);
  const session = randomUUID();
  const heard = [];
  let refused = null;
  for (const { says } of dataset.lines.slice(0, LINES_PER_MODEL)) {
    messages.push({ role: "user", content: says });
    const { words, ...answer } = await asked(
      { ...gateway, model: `${provider}/${name}` },
      messages,
      session,
      effort,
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
