import { randomUUID } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as rest } from "node:timers/promises";

const [configPath, secretDirectory, databasePath, datasetPath, planAddress, restFor] =
  process.argv.slice(2);
const EFFORT = "medium";
const ANSWER_MAX_TOKENS = 2_048;
const ANSWER_MS = 60_000;
const CONNECT_ROUNDS = 5;
const RESTED_ROUNDS = 3;
const LESS_THINKING = [EFFORT, "low", "minimal", "none"];
const THINKING_ROUNDS = 3;
const REST_MS = Number(restFor || 60_000);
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
    reasoning_effort: effort,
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

async function connectedMs(address) {
  const { hostname, port, protocol } = new URL(address);
  const started = performance.now();
  const socket = connect({
    host: hostname,
    port: Number(port) || (protocol === "http:" ? 80 : 443),
    timeout: ANSWER_MS,
  });
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
    socket.once("timeout", () => reject(new Error("the connection timed out")));
  }).finally(() => socket.destroy());
  return Math.round((performance.now() - started) * 10) / 10;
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
const connections = [];
for (let round = 0; round < CONNECT_ROUNDS; round += 1)
  connections.push(await connectedMs(planAddress).catch(() => null));
say("first_word_connect", { connectMs: connections });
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
  const [throughGateway] = talks;
  if (characters !== longest || throughGateway.silent) continue;
  const waits = Array.from({ length: RESTED_ROUNDS }, () => [0, REST_MS]).flat();
  const rested = new Map([
    [0, []],
    [REST_MS, []],
  ]);
  for (const [turn, restedMs] of waits.entries()) {
    const { id, says } = dataset.lines[turn % dataset.lines.length];
    throughGateway.messages.push({ role: "user", content: says });
    await rest(restedMs);
    const { words, ...answer } = await asked(
      throughGateway.way,
      throughGateway.messages,
      throughGateway.session,
    ).catch((error) => ({ error: plain(String(error)) }));
    say("first_word_rested", { restedMs, characters, line: id, ...answer });
    if (answer.error) {
      failed = true;
      break;
    }
    rested.get(restedMs).push(answer);
    throughGateway.messages.push({ role: "assistant", content: words || "嗯。" });
  }
  for (const [restedMs, heard] of rested)
    say("first_word_rested_middle", {
      restedMs,
      headersMs: middle(heard.map(({ headersMs }) => headersMs)),
      firstTextMs: middle(heard.flatMap(({ firstTextMs }) => firstTextMs ?? [])),
    });
  const thought = new Map(LESS_THINKING.map((effort) => [effort, []]));
  for (let turn = 0; turn < THINKING_ROUNDS * LESS_THINKING.length; turn += 1) {
    const effort = LESS_THINKING[turn % LESS_THINKING.length];
    const { id, says } = dataset.lines[turn % dataset.lines.length];
    const { words: _, ...answer } = await asked(
      throughGateway.way,
      [...throughGateway.messages, { role: "user", content: says }],
      throughGateway.session,
      effort,
    ).catch((error) => ({ error: plain(String(error)) }));
    say("first_word_thinking", { effort, characters, line: id, ...answer });
    if (!answer.error) thought.get(effort).push(answer);
  }
  for (const [effort, heard] of thought)
    say("first_word_thinking_middle", {
      effort,
      answered: heard.length,
      firstTextMs: middle(heard.flatMap(({ firstTextMs }) => firstTextMs ?? [])),
      doneMs: middle(heard.map(({ doneMs }) => doneMs)),
      output: middle(heard.flatMap(({ output }) => output ?? [])),
    });
}
process.exitCode = failed ? 70 : 0;
