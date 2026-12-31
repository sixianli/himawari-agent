import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ANSWER_MAX_TOKENS,
  asked,
  chatConnection,
  earlierTalk,
  middle,
  plain,
  refuse,
  say,
} from "./gateway-talk.mjs";

const [configPath, secretDirectory, databasePath, datasetPath, candidatesPath] =
  process.argv.slice(2);
const MOST_USD_TO_READ = 0.04;
const SYSTEM = "你在和用户通电话。用一两句口语回答。";

const config = JSON.parse(readFileSync(configPath, "utf8"));
const dataset = JSON.parse(readFileSync(datasetPath, "utf8"));
const { model, ...gateway } = chatConnection(
  config,
  secretDirectory,
  databasePath,
  "FIRST_WORD_CONNECTION_MISSING",
);
const connection = { ...gateway, system: SYSTEM };
const inUse = model.slice(0, model.lastIndexOf("/"));
const history = earlierTalk(dataset, Math.max(...dataset.historyCharacters));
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
      connection,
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
