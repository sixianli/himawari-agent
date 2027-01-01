import { readFileSync } from "node:fs";

const [configPath, secretDirectory] = process.argv.slice(2);
const SPEECH_PATH = "/api/v1/services/aigc/multimodal-generation/generation";
const NEWCOMERS_PATH = "/api/v1/services/audio/tts/SpeechSynthesizer";
const NEWCOMERS = [
  { model: "qwen-audio-4-tts", voice: "longanlingxin_v4" },
  { model: "qwen-audio-4-tts", voice: "longanlingxin_v4", enable_llm_tn: false },
];
const SAMPLE_RATE = 24_000;
const ANSWER_MS = 20_000;
const SENTENCES = [
  "好，我在听。",
  "明天上午多云，下午可能会下小雨，出门记得带伞。",
  "我查到三家，最近的那家走路八分钟，晚上九点关门。",
  "这件事我先放着，等你有空了再一起看。",
  "会议改到了星期四下午两点半，地点没有变。",
  "苹果一共二十四个，每人分三个，刚好够八个人。",
  "你说的那本书，图书馆还有两本可以借。",
  "行，那我每天早上七点提醒你浇花。",
  "这个词在日语里读作さくら，意思是樱花。",
  "没问题，回头见。",
];
const say = (name, fields) => console.log(`OPS_SPEECH ${name} ${JSON.stringify(fields)}`);
const among = (values, share) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)] ?? null;
};
const plain = (text) => text.replace(/[^\x20-\x7e]/gu, "?").slice(0, 300);

const config = JSON.parse(readFileSync(configPath, "utf8"));
const { speech, modelDescriptors = [], secretReferences = [] } = config;
if (!speech) {
  console.error("OPS_REFUSED CLOUD_VOICE_NOT_CONFIGURED: the configuration has no speech section");
  process.exit(70);
}
const gateway = modelDescriptors.find(({ ref }) => ref === speech.magpieModelRef);
const secretRef = speech.secretRef ?? gateway?.secretRef;
const secret = secretReferences.find(({ ref }) => ref === secretRef);
const address = speech.baseUrl ?? gateway?.baseUrl;
if (!secret || !address) {
  console.error("OPS_REFUSED CLOUD_VOICE_CONNECTION_MISSING: no address or no key reference");
  process.exit(70);
}
const key = readFileSync(`${secretDirectory}/${secret.ref}.${secret.version}`, "utf8").trim();
const at = (place) =>
  speech.baseUrl
    ? `${address.replace(/\/+$/u, "")}${place}`
    : new URL(`/v1/magpie/native/${speech.provider}${place}`, address).href;
const serving = {
  url: at(SPEECH_PATH),
  request: (text) => ({
    model: speech.model,
    input: { text, voice: speech.voice, language_type: speech.languageType },
  }),
};
const newcomer = ({ model, ...voice }) => ({
  url: at(NEWCOMERS_PATH),
  request: (text) => ({
    model,
    input: { text, format: "pcm", sample_rate: SAMPLE_RATE, language_hints: ["zh"], ...voice },
  }),
});

async function spoken({ url, request }, text) {
  const started = performance.now();
  const passed = () => Math.round(performance.now() - started);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      accept: "text/event-stream",
      "x-dashscope-sse": "enable",
    },
    body: JSON.stringify(request(text)),
    signal: AbortSignal.timeout(ANSWER_MS),
  });
  if (!response.ok)
    return { status: response.status, ms: passed(), error: plain(await response.text()) };
  const decoder = new TextDecoder();
  const sound = [];
  let waiting = "";
  let firstMs = null;
  let refused;
  for await (const chunk of response.body) {
    waiting += decoder.decode(chunk, { stream: true });
    const lines = waiting.split("\n");
    waiting = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const event = JSON.parse(line.slice("data:".length));
      if (event.code) refused = plain(`${event.code} ${event.message ?? ""}`);
      const data = event.output?.audio?.data;
      if (!data) continue;
      firstMs ??= passed();
      sound.push(Buffer.from(data, "base64"));
    }
  }
  const bytes = Buffer.concat(sound);
  let loudest = 0;
  for (let index = 0; index + 1 < bytes.length; index += 2)
    loudest = Math.max(loudest, Math.abs(bytes.readInt16LE(index)));
  return {
    status: response.status,
    firstMs,
    ms: passed(),
    seconds: Number((bytes.length / 2 / SAMPLE_RATE).toFixed(2)),
    pieces: sound.length,
    header: bytes.subarray(0, 4).toString("latin1") === "RIFF",
    loudest: Number((loudest / 32_768).toFixed(2)),
    ...(refused ? { error: refused } : {}),
  };
}

async function everySentence(voice, told) {
  say("cloud_voice", told);
  const heard = [];
  let refused = false;
  for (const text of SENTENCES) {
    const one = await spoken(voice, text).catch((error) => ({ error: plain(String(error)) }));
    say("cloud_sentence", { letters: [...text].length, ...one });
    refused = one.status >= 400;
    if (one.error) break;
    heard.push(one);
  }
  const firsts = heard.flatMap(({ firstMs }) => firstMs ?? []);
  say("cloud_first_sound", {
    sentences: heard.length,
    medianMs: among(firsts, 0.5),
    ninetiethMs: among(firsts, 0.9),
  });
  return refused || (heard.length === SENTENCES.length && firsts.length === heard.length);
}

const measured = await everySentence(serving, {
  model: speech.model,
  voice: speech.voice,
  provider: speech.provider,
});
for (const voice of NEWCOMERS) await everySentence(newcomer(voice), voice);
process.exitCode = measured ? 0 : 70;
