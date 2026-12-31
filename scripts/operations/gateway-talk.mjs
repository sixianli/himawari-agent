import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export const ANSWER_MAX_TOKENS = 2_048;
const ANSWER_MS = 60_000;

export const say = (name, fields) => console.log(`OPS_MODEL ${name} ${JSON.stringify(fields)}`);
export const plain = (text) => text.replace(/[^\x20-\x7e]/gu, "?").slice(0, 300);
export const middle = (values) =>
  [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)] ?? null;
export const refuse = (code, reason) => {
  console.error(`OPS_REFUSED ${code}: ${reason}`);
  process.exit(70);
};

export function chatConnection(config, secretDirectory, databasePath, missingCode) {
  const primary = (config.modelDescriptors ?? []).find(
    ({ role, provider }) => role === "primary" && provider === "magpie",
  );
  const secret = (config.secretReferences ?? []).find(({ ref }) => ref === primary?.secretRef);
  if (!primary || !secret)
    refuse(missingCode, "the configuration names no gateway or no key reference");
  const gatewayKey = readFileSync(
    `${secretDirectory}/${secret.ref}.${secret.version}`,
    "utf8",
  ).trim();
  const chosen =
    new DatabaseSync(databasePath, { readOnly: true })
      .prepare("SELECT model_ref FROM owner_preferences LIMIT 1")
      .get()?.model_ref ?? "";
  const model = chosen.startsWith("magpie:") ? chosen.slice("magpie:".length) : primary.model;
  return { baseUrl: primary.baseUrl, gatewayKey, model };
}

export function earlierTalk(dataset, characters) {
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

export async function asked({ baseUrl, gatewayKey, system }, name, effort, messages, session) {
  const body = JSON.stringify({
    model: name,
    messages: [{ role: "system", content: system }, ...messages],
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: ANSWER_MAX_TOKENS,
    ...(effort === null ? {} : { reasoning_effort: effort }),
  });
  const started = performance.now();
  const passed = () => Math.round(performance.now() - started);
  const response = await fetch(`${baseUrl.replace(/\/+$/u, "")}/chat/completions`, {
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
