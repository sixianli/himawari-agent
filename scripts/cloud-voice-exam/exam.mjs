import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  account,
  joined,
  LISTEN_RATE,
  LISTENERS,
  listen,
  liveCall,
  Purse,
  quiet,
  speak,
  withoutTrailingSilence,
} from "./dashscope.mjs";
import { middle, share, wrongLetters } from "./words.mjs";

const { passes, sentences, lines } = JSON.parse(
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "cases.json"), "utf8"),
);
const VOICES = [
  { model: "qwen3-tts-flash", voice: "Serena" },
  { model: "qwen-audio-4-tts", voice: "longanlingxin_v4" },
  { model: "qwen-audio-4-tts", voice: "longanlingxin_v4", plainNumbers: true },
  { model: "qwen-audio-4-tts", voice: "longanlingxi_v4" },
];
const CALLER = { model: "qwen-audio-4-tts", voice: "xunanchuan_v4" };
const THINK_MS = 2500;
const EARS_AND_MOUTH = `## 你是谁
你是 Himawari 的耳朵和嘴。真正想事情、记得事情、能办事的是后台。

## Delegation Policy
Delegate to the backend when:
- 用户对你说了任何一句有意思的话，包括闲聊、常识、道别、让你退下。把原话完整交过去。
Do not delegate to the backend when:
- 用户只是应一声，或者让你别说话，或者那句话是对旁边的人说的。这时保持安静。

## 怎么说话
- 后台的结果回来以前，一个字也不说。
- 结果回来，逐字念出来，不增不减，不改写，不加开头和结尾。`;

const percent = (value) => (value === null ? "没有" : `${(value * 100).toFixed(1)}%`);

function wav({ pcm, rate }) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

async function speech({ at, purse, out, say }) {
  const totals = [];
  for (const voice of VOICES) {
    const name = `${voice.voice}${voice.plainNumbers ? "-plain-numbers" : ""}`;
    const results = [];
    for (const [index, sentence] of sentences.entries()) {
      const spoken = await speak(at, purse, voice, sentence.say);
      writeFileSync(path.join(out, `${name}-${index + 1}.wav`), wav(spoken));
      const { text } = await listen(at, purse, spoken);
      const one = { firstMs: spoken.firstMs, ...wrongLetters(sentence.say, text) };
      results.push(one);
      say("speech", { name, index: index + 1, ...one, heard: text });
    }
    const firsts = results.map(({ firstMs }) => firstMs);
    totals.push({
      name,
      model: voice.model,
      wrong: share(results),
      firstMedianMs: middle(firsts),
      firstNinetiethMs: middle(firsts, 0.9),
    });
  }
  const now = totals[0].wrong;
  return totals.map((one) => ({ ...one, passed: one.wrong <= now }));
}

const LISTENING_AT_ONCE = 4;

async function inOrder(items, ask) {
  const answers = [];
  const waiting = [...items.entries()];
  await Promise.all(
    Array.from({ length: LISTENING_AT_ONCE }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift())
        answers[next[0]] = await ask(next[1]);
    }),
  );
  return answers;
}

async function listening({ at, purse, clips, say, listener }) {
  const settings = LISTENERS[listener];
  if (!settings)
    throw new Error(`unknown listener ${listener}: ${Object.keys(LISTENERS).join(", ")}`);
  const heard = readFileSync(path.join(clips, "heard.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
  const results = await inOrder(heard, async (clip) => {
    const cloud = await listen(
      at,
      purse,
      { pcm: readFileSync(path.join(clips, clip.file)), rate: LISTEN_RATE },
      settings,
    );
    const one = {
      kind: clip.kind,
      apple: clip.said === "" ? null : wrongLetters(clip.said, clip.heard),
      cloud: clip.said === "" ? null : wrongLetters(clip.said, cloud.text),
      appleWrote: clip.heard !== "",
      cloudWrote: cloud.text !== "",
      wordsMs: cloud.wordsMs,
    };
    say("listening", {
      file: clip.file,
      ...one,
      said: clip.said,
      heardByApple: clip.heard,
      heardByCloud: cloud.text,
    });
    return one;
  });
  const kinds = [...new Set(results.map(({ kind }) => kind))];
  const rows = kinds.map((kind) => {
    const of = results.filter((one) => one.kind === kind);
    const spoken = of.filter(({ apple }) => apple !== null);
    return {
      kind,
      clips: of.length,
      apple: share(spoken.map(({ apple }) => apple)),
      cloud: share(spoken.map(({ cloud }) => cloud)),
      appleWrote: of.filter(({ appleWrote }) => appleWrote).length,
      cloudWrote: of.filter(({ cloudWrote }) => cloudWrote).length,
      wordsMedianMs: middle(of.flatMap(({ wordsMs }) => wordsMs ?? [])),
    };
  });
  const spoken = results.filter(({ apple }) => apple !== null);
  const apple = share(spoken.map((one) => one.apple));
  const cloud = share(spoken.map((one) => one.cloud));
  const wordsMedianMs = middle(spoken.flatMap(({ wordsMs }) => wordsMs ?? []));
  const line = passes.listening;
  return [
    ...rows,
    {
      kind: "all speech",
      clips: spoken.length,
      apple,
      cloud,
      wordsMedianMs,
      passed:
        cloud <= apple * line.wrongLettersAtMostShareOfApple &&
        wordsMedianMs <= line.wordsAfterSpeechMedianMs,
    },
  ];
}

async function live({ at, purse, out, say }) {
  const sounds = new Map();
  for (const line of lines) {
    const first = await speak(at, purse, CALLER, line.say, LISTEN_RATE);
    const rest = line.then ? await speak(at, purse, CALLER, line.then, LISTEN_RATE) : null;
    sounds.set(line.id, withoutTrailingSilence(rest ? joined(first, quiet(700), rest) : first));
  }
  const totals = [];
  for (const [way, instructions] of [
    ["ears-and-mouth", EARS_AND_MOUTH],
    ["its-own-mind", undefined],
  ]) {
    const results = [];
    for (const line of lines) {
      const call = await liveCall(at, purse, {
        voice: "zhixia",
        instructions,
        before: line.before ?? [],
        said: sounds.get(line.id),
        answer: line.answer ?? "",
        thinkMs: THINK_MS,
        waitMs: line.kind === "ask" ? 14_000 : 5_000,
      });
      if (call.sound.pcm.length > 0)
        writeFileSync(path.join(out, `${way}-${line.id}.wav`), wav(call.sound));
      const { sound: _, ...told } = call;
      results.push({ line, ...told });
      say("live", { way, id: line.id, kind: line.kind, ...told });
    }
    const asked = results.filter(({ line }) => line.kind === "ask");
    const meant = results.filter(({ line }) => line.kind !== "quiet");
    const calm = results.filter(({ line }) => line.kind === "quiet");
    const answered = asked.filter(({ answerSoundMs }) => answerSoundMs !== null);
    const waits = answered.map(({ handedOverMs, answerSoundMs }) => handedOverMs + answerSoundMs);
    const row = {
      way,
      handedOver: meant.filter(({ handedOver }) => handedOver.length > 0).length / meant.length,
      spokeBeforeTheAnswer: asked.filter(({ wordsBefore }) => wordsBefore.trim() !== "").length,
      wrongInAnswer: share(
        answered.map(({ line, wordsAfter }) => wrongLetters(line.answer, wordsAfter)),
      ),
      addedWaitMedianMs: middle(waits),
      firstOwnSoundMedianMs: middle(asked.flatMap(({ firstOwnSoundMs }) => firstOwnSoundMs ?? [])),
      brokeTheQuiet: calm.filter(
        ({ wordsBefore, handedOver }) => wordsBefore.trim() !== "" || handedOver.length > 0,
      ).length,
      seconds: results.reduce((sum, { seconds }) => sum + seconds, 0),
    };
    const line = passes.live;
    totals.push({
      ...row,
      passed:
        row.handedOver >= line.handedOverShare &&
        row.spokeBeforeTheAnswer <= line.ownWordsBeforeTheAnswer &&
        row.wrongInAnswer !== null &&
        row.wrongInAnswer <= line.wrongLettersInTheAnswer &&
        row.addedWaitMedianMs <= line.addedWaitMedianMs &&
        row.brokeTheQuiet === 0,
    });
  }
  return totals;
}

const EXAMS = { speech, listening, live };

function table(rows) {
  const names = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (name, value) =>
    typeof value === "number" && /wrong|apple$|cloud$|^handedOver$/iu.test(name)
      ? percent(value)
      : String(value ?? "");
  return [
    `| ${names.join(" | ")} |`,
    `| ${names.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${names.map((name) => cell(name, row[name])).join(" | ")} |`),
  ].join("\n");
}

export async function sit(
  name,
  { at, mostUsd, out, clips, listener = "headset", log = console.log },
) {
  const exam = EXAMS[name];
  if (!exam) throw new Error(`unknown exam ${name}: ${Object.keys(EXAMS).join(", ")}`);
  mkdirSync(out, { recursive: true });
  const purse = new Purse(mostUsd);
  const every = [];
  const say = (kind, fields) => {
    every.push(fields);
    log(`CLOUD_VOICE ${kind} ${JSON.stringify(fields)}`);
  };
  try {
    const totals = await exam({ at, purse, out, clips, listener, say });
    return { totals, spentUsd: purse.spentUsd };
  } finally {
    writeFileSync(
      path.join(out, `${name}.json`),
      JSON.stringify({ name, spentUsd: purse.spentUsd, every }, null, 2),
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [name, out, clips] = process.argv.slice(2);
  const { totals, spentUsd } = await sit(name, {
    at: account(process.env.DASHSCOPE ?? ""),
    mostUsd: Number(process.env.MOST_USD ?? "0.5"),
    out,
    clips,
    listener: process.env.LISTENER || "headset",
  });
  const report = `## ${name}\n\n${table(totals)}\n\n照价目算 ${spentUsd.toFixed(3)} 美元（送的额度没有扣掉）\n`;
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
}
