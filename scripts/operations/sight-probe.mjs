import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { asked, chatConnection, earlierTalk, middle, plain, refuse, say } from "./gateway-talk.mjs";

const [configPath, secretDirectory, databasePath, wordsPath, fixtures, candidatesPath] =
  process.argv.slice(2);
const SHOWN = ["read-12", "think-16", "unclear-01"];
const NOT_SHOWN = "read-12";
const TIMES = 3;

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const photos = path.join(fixtures, "live-view-eval/photos");
const config = read(configPath);
const { cases } = read(path.join(fixtures, "live-view-eval/dataset.json"));
const talk = read(path.join(fixtures, "call-first-word-eval/dataset.json"));
const { CHAT_CALL_RULES, CHAT_CALL_SIGHT_RULES, CHAT_LIVE_PICTURE } = await import(
  pathToFileURL(wordsPath).href
);
const view = config.voiceCall?.view;
if (!view) refuse("SIGHT_PROBE_OFF", "the running configuration has no voiceCall.view");
const { model, ...gateway } = chatConnection(
  config,
  secretDirectory,
  databasePath,
  "SIGHT_PROBE_CONNECTION_MISSING",
);
const answering = read(candidatesPath).models.find(
  (one) => `${one.provider}/${one.model}` === model,
);
if (!answering)
  refuse("SIGHT_PROBE_CHOSEN_UNLISTED", "the service's list lacks the model that answers the chat");
const effort = answering.mainThinkingLevel ?? answering.thinkingLevels[0] ?? null;
say("sight_probe", { model, effort, view });

const named = (id) => cases.find((one) => one.id === id);
const photoBytes = (photo) => readFileSync(path.join(photos, photo));
const spoken = (question, photo) =>
  photo === null
    ? { role: "user", content: question }
    : {
        role: "user",
        content: [
          { type: "text", text: `${question}\n\n${CHAT_LIVE_PICTURE.text}` },
          {
            type: "image_url",
            image_url: {
              url: `data:image/jpeg;base64,${photoBytes(photo).toString("base64")}`,
            },
          },
        ],
      };
const rules = (photo) =>
  photo === null
    ? CHAT_CALL_RULES.text
    : `${CHAT_CALL_RULES.text}\n\n${CHAT_CALL_SIGHT_RULES.text}`;
let failed = false;
async function ask(name, fields, messages, session, system) {
  const { words, ...answer } = await asked(
    { ...gateway, system },
    model,
    effort,
    messages,
    session,
  ).catch((error) => ({
    error: plain(String(error)),
  }));
  failed ||= !words;
  say(name, { ...fields, ...answer, ...(name === "sight_answer" ? { words } : {}) });
  return answer.firstTextMs ?? null;
}

for (const { id, photo } of [
  ...SHOWN.map((id) => ({ id, photo: named(id).photo })),
  { id: NOT_SHOWN, photo: null },
])
  await ask(
    "sight_answer",
    { id, shown: photo !== null },
    [spoken(named(id).asked, photo)],
    randomUUID(),
    rules(photo),
  );

const earlier = earlierTalk(talk, Math.max(...talk.historyCharacters));
const system = rules(named(SHOWN[0]).photo);
const session = randomUUID();
await ask("sight_warm", {}, [...earlier, spoken(talk.lines[0].says, null)], session, system);
for (const shown of [true, false]) {
  const heard = [];
  for (let time = 0; time < TIMES; time += 1) {
    const { asked: question, photo } = named(SHOWN[0]);
    heard.push(
      await ask(
        "sight_speed",
        { shown },
        [...earlier, spoken(question, shown ? photo : null)],
        session,
        system,
      ),
    );
  }
  say("sight_speed_middle", { shown, firstTextMs: middle(heard.filter((ms) => ms !== null)) });
}
process.exitCode = failed ? 70 : 0;
