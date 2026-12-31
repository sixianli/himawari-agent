import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const [configPath, secretDirectory, databasePath, datasetPath, candidatesPath] =
  process.argv.slice(2);
const ANSWER_MAX_TOKENS = 2_048;
const ANSWER_MS = 60_000;
const MOST_USD_TO_READ = 0.04;
const SYSTEM = "你在和用户通电话。用一两句口语回答。";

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

async function asked(name, effort, messages, session) {
  const body = JSON.stringify({
    model: name,
    messages: [{ role: "system", content: SYSTEM }, ...messages],
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: ANSWER_MAX_TOKENS,
    ...(effort === null ? {} : { reasoning_effort: effort }),
  });
  const started = performance.now();
  const passed = () => Math.round(performance.now() - started);
  const response = await fetch(`${primary.baseUrl.replace(/\/+$/u, "")}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${gatewayKey}`,
      "content-type": "application/json",
      "x-magpie-session": session,
    },
    body,
    signal: AbortSignal.timeout(ANSWER_MS),
  });
  if (!response.ok) return { status: response.status, error: plain(await response.text()) };
  const decoder = new TextDecoder();
  let waiting = "";
  let firstTextMs = null;
  let words = "";
  let usage = {};
  for await (const chunk of response.body) {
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
    firstTextMs,
    doneMs: passed(),
    input: usage.prompt_tokens ?? null,
    cached: usage.prompt_tokens_details?.cached_tokens ?? null,
    output: usage.completion_tokens ?? null,
  };
}

const inUse = model.slice(0, model.lastIndexOf("/"));
const history = earlierTalk(Math.max(...dataset.historyCharacters));
const mostTokens = history.reduce((sum, { content }) => sum + content.length, 0);
const listed = JSON.parse(readFileSync(candidatesPath, "utf8")).models;
const isChosen = (one) => `${one.provider}/${one.model}` === model;
const compared = listed
  .filter(
    (one) =>
      isChosen(one) ||
      (one.provider === inUse &&
        one.contextWindow > mostTokens + ANSWER_MAX_TOKENS &&
        (one.cost.input * mostTokens) / 1_000_000 <= MOST_USD_TO_READ),
  )
  .sort((left, right) => Number(isChosen(right)) - Number(isChosen(left)));
if (!compared.some(isChosen))
  refuse("FIRST_WORD_CHOSEN_UNLISTED", "the service's list lacks the model that answers the chat");
say("first_word_models", { listed: listed.length, asked: compared.map((one) => one.model) });

const talks = compared.map((one) => {
  const quickest = one.thinkingLevels.includes("low") ? "low" : (one.thinkingLevels[0] ?? null);
  const level = isChosen(one) ? (one.mainThinkingLevel ?? quickest) : quickest;
  return {
    name: one.model,
    chosen: isChosen(one),
    effort: level === "off" ? "none" : level,
    messages: [...history],
    session: randomUUID(),
    heard: [],
    refused: null,
  };
});
const [answering] = talks;
for (const { says } of dataset.lines)
  for (const talk of talks) {
    if (talk.refused || answering.refused) continue;
    talk.messages.push({ role: "user", content: says });
    const { words, ...answer } = await asked(
      `${inUse}/${talk.name}`,
      talk.effort,
      talk.messages,
      talk.session,
    ).catch((error) => ({ error: plain(String(error)) }));
    if (answer.error) {
      talk.refused = { status: answer.status ?? null, error: answer.error };
      continue;
    }
    talk.heard.push(answer);
    talk.messages.push({ role: "assistant", content: words || "嗯。" });
  }
for (const { name, chosen: answers, effort, heard, refused } of talks) {
  const [cold, ...warm] = heard;
  say("first_word_model", {
    model: name,
    ...(answers ? { answering: true } : {}),
    effort,
    firstTextMs: middle(warm.flatMap(({ firstTextMs }) => firstTextMs ?? [])),
    each: warm.map(({ firstTextMs }) => firstTextMs),
    coldMs: cold?.firstTextMs ?? null,
    doneMs: middle(warm.map(({ doneMs }) => doneMs)),
    input: cold?.input ?? null,
    cached: warm.map(({ cached }) => cached),
    output: warm.map(({ output }) => output),
    ...(refused ? { refused } : {}),
  });
}
process.exitCode = answering.refused ? 70 : 0;
