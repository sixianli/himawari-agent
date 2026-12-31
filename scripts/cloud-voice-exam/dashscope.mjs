import { randomUUID } from "node:crypto";
import WebSocket from "ws";

const ANSWER_MS = 20_000;
export const LISTEN_RATE = 16_000;
const FRAME_MS = 20;
export const SPEAK_RATE = 24_000;
export const PRICES = Object.freeze({
  "qwen3-tts-flash": { usdPerTenThousandCharacters: 0.1 },
  "qwen-audio-4-tts": { usdPerTenThousandCharacters: 0.2 },
  "qwen-audio-4-asr-streaming": { usdPerSecond: 0.00005 },
  "qwen-audio-4-live": { usdPerSecond: 0.00065 },
});

export function account(secret) {
  const parts = secret.split(/\s+/u).filter((part) => part !== "");
  const key = parts.find((part) => part.startsWith("sk-"));
  const place = parts.find((part) => part.includes(".maas.aliyuncs.com"));
  if (!key || !place)
    throw new Error("DASHSCOPE needs two parts: the API Host and the key that starts with sk-");
  const host = new URL(place.includes("://") ? place : `https://${place}`).host;
  return { key, http: `https://${host}`, socket: `wss://${host}` };
}

export function billed(text) {
  return [...text].reduce((sum, letter) => sum + (/\p{Script=Han}/u.test(letter) ? 2 : 1), 0);
}

export class Purse {
  spentUsd = 0;
  #mostUsd;
  constructor(mostUsd) {
    this.#mostUsd = mostUsd;
  }
  take(model, amount) {
    const price = PRICES[model];
    this.spentUsd +=
      price.usdPerSecond === undefined
        ? (amount / 10_000) * price.usdPerTenThousandCharacters
        : amount * price.usdPerSecond;
    if (this.spentUsd > this.#mostUsd)
      throw new Error(`BUDGET_REACHED ${this.spentUsd.toFixed(3)} of ${this.#mostUsd} USD`);
  }
}

function spokenRequest(voice, text, rate) {
  if (voice.model === "qwen3-tts-flash")
    return {
      path: "/api/v1/services/aigc/multimodal-generation/generation",
      body: { model: voice.model, input: { text, voice: voice.voice, language_type: "Chinese" } },
    };
  return {
    path: "/api/v1/services/audio/tts/SpeechSynthesizer",
    body: {
      model: voice.model,
      input: {
        text,
        voice: voice.voice,
        format: "pcm",
        sample_rate: rate,
        language_hints: ["zh"],
        ...(voice.plainNumbers ? { enable_llm_tn: false } : {}),
      },
    },
  };
}

export async function speak(at, purse, voice, text, rate = SPEAK_RATE) {
  purse.take(voice.model, billed(text));
  const { path, body } = spokenRequest(voice, text, rate);
  const started = performance.now();
  const response = await fetch(`${at.http}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${at.key}`,
      "content-type": "application/json",
      "x-dashscope-sse": "enable",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ANSWER_MS),
  });
  if (!response.ok) throw new Error(`${voice.model} ${response.status} ${await response.text()}`);
  const decoder = new TextDecoder();
  const sound = [];
  let waiting = "";
  let firstMs = null;
  const read = (line) => {
    if (!line.startsWith("data:")) return;
    const event = JSON.parse(line.slice("data:".length));
    if (event.code) throw new Error(`${voice.model} ${event.code} ${event.message ?? ""}`);
    const data = event.output?.audio?.data;
    if (!data) return;
    firstMs ??= Math.round(performance.now() - started);
    sound.push(Buffer.from(data, "base64"));
  };
  for await (const chunk of response.body) {
    waiting += decoder.decode(chunk, { stream: true });
    const lines = waiting.split("\n");
    waiting = lines.pop() ?? "";
    for (const line of lines) read(line.trim());
  }
  read(waiting.trim());
  if (firstMs === null) throw new Error(`${voice.model} gave no sound`);
  return {
    pcm: Buffer.concat(sound),
    rate,
    firstMs,
    wholeMs: Math.round(performance.now() - started),
  };
}

function connect(at, path) {
  const socket = new WebSocket(`${at.socket}${path}`, {
    headers: { authorization: `Bearer ${at.key}` },
    handshakeTimeout: ANSWER_MS,
  });
  const opened = new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return { socket, opened };
}

function paced({ pcm, rate }, send) {
  const frame = (rate / 1000) * FRAME_MS * 2;
  const began = performance.now();
  let sent = 0;
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      const due = Math.floor((performance.now() - began) / FRAME_MS) + 1;
      while (sent < due && sent * frame < pcm.length) {
        send(pcm.subarray(sent * frame, (sent + 1) * frame));
        sent += 1;
      }
      if (sent * frame >= pcm.length) {
        clearInterval(timer);
        resolve();
      }
    }, FRAME_MS / 2);
  });
}

export const quiet = (ms, rate = LISTEN_RATE) => ({
  pcm: Buffer.alloc(Math.round((rate * ms) / 1000) * 2),
  rate,
});
const HEARD = 330;
export function withoutTrailingSilence({ pcm, rate }) {
  let end = pcm.length - (pcm.length % 2);
  while (end >= 2 && Math.abs(pcm.readInt16LE(end - 2)) < HEARD) end -= 2;
  return { pcm: pcm.subarray(0, end), rate };
}
export const joined = (...sounds) => ({
  pcm: Buffer.concat(sounds.map(({ pcm }) => pcm)),
  rate: sounds[0].rate,
});

export const LISTENERS = Object.freeze({
  headset: { vad_model: "near_meeting_16k" },
  room: { vad_model: "far_field_meeting_16k" },
  "headset-keen": { vad_model: "near_meeting_16k", speech_noise_threshold: -0.5 },
  "room-keen": { vad_model: "far_field_meeting_16k", speech_noise_threshold: -0.5 },
});

export async function listen(at, purse, sound, listener = LISTENERS.headset) {
  const model = "qwen-audio-4-asr-streaming";
  const id = randomUUID();
  purse.take(model, sound.pcm.length / 2 / sound.rate);
  const { socket, opened } = connect(at, "/api-ws/v1/inference");
  const sentences = new Map();
  let saidAt = null;
  let wordsMs = null;
  const done = new Promise((resolve, reject) => {
    socket.on("close", () => reject(new Error(`${model} closed early`)));
    socket.on("message", (data) => {
      const { header, payload } = JSON.parse(String(data));
      if (header.event === "task-failed")
        reject(new Error(`${model} ${header.error_code} ${header.error_message}`));
      if (header.event === "task-finished") resolve();
      const sentence = payload?.output?.sentence;
      if (header.event !== "result-generated" || !sentence?.sentence_end) return;
      sentences.set(sentence.sentence_id, sentence.text);
      if (saidAt !== null) wordsMs = Math.round(performance.now() - saidAt);
    });
  });
  const started = new Promise((resolve) => {
    socket.on("message", (data) => {
      if (JSON.parse(String(data)).header.event === "task-started") resolve();
    });
  });
  done.catch(() => {});
  try {
    await opened;
    const tell = (action, payload) =>
      socket.send(
        JSON.stringify({ header: { action, task_id: id, streaming: "duplex" }, payload }),
      );
    tell("run-task", {
      task_group: "audio",
      task: "asr",
      function: "recognition",
      model,
      parameters: {
        format: "pcm",
        sample_rate: sound.rate,
        ...listener,
        max_sentence_silence: 400,
        language_hints: ["zh"],
      },
      input: {},
    });
    await Promise.race([started, done]);
    await paced(sound, (frame) => socket.send(frame));
    saidAt = performance.now();
    await paced(quiet(900, sound.rate), (frame) => socket.send(frame));
    tell("finish-task", { input: {} });
    await done;
  } finally {
    socket.close();
  }
  return { text: [...sentences.values()].join(""), wordsMs };
}

export async function liveCall(
  at,
  purse,
  { voice, instructions, before, said, answer, thinkMs, waitMs },
) {
  const model = "qwen-audio-4-live";
  const { socket, opened } = connect(at, `/api-ws/v1/live?model=${model}`);
  const seen = {
    handedOver: [],
    wordsBefore: "",
    wordsAfter: "",
    heard: "",
    firstOwnSoundMs: null,
    handedOverMs: null,
    answerSoundMs: null,
    sound: [],
  };
  let saidAt = null;
  let answeredAt = null;
  let handedOverAt = null;
  let ownSoundAt = null;
  let lastSound = null;
  const since = (moment) => Math.round(performance.now() - moment);
  const tell = (type, rest = {}) =>
    socket.send(JSON.stringify({ type, event_id: randomUUID(), ...rest }));
  let ready;
  let closed;
  const failed = new Promise((_, reject) => {
    ready = new Promise((resolve) => {
      closed = new Promise((close) => {
        socket.on("close", close);
        socket.on("message", (data) => {
          const event = JSON.parse(String(data));
          if (event.type === "error")
            reject(new Error(`${model} ${JSON.stringify(event.error ?? event)}`));
          else if (event.type === "session.updated") resolve();
          else if (event.type === "session.input_transcript.delta") seen.heard += event.delta;
          else if (event.type === "session.output_transcript.delta") {
            if (answeredAt === null) seen.wordsBefore += event.delta;
            else seen.wordsAfter += event.delta;
          } else if (event.type === "session.output_audio.delta") {
            lastSound = performance.now();
            seen.sound.push(Buffer.from(event.delta, "base64"));
            if (answeredAt !== null) seen.answerSoundMs ??= since(answeredAt);
            else ownSoundAt ??= lastSound;
          } else if (event.type.startsWith("session.delegation.")) {
            seen.handedOver.push({
              what: event.type.split(".").at(-1),
              summary: event.summary ?? "",
            });
            handedOverAt ??= performance.now();
            if (!answer) return;
            setTimeout(() => {
              answeredAt ??= performance.now();
              if (socket.readyState === WebSocket.OPEN)
                tell("session.commentary.append", {
                  delegation_id: event.delegation_id,
                  content: answer,
                });
            }, thinkMs);
          }
        });
      });
    });
  });
  failed.catch(() => {});
  const began = performance.now();
  try {
    await opened;
    const input = before.flatMap(({ said: earlier, reply }) => [
      { type: "message", role: "user", content: [{ type: "input_text", text: earlier }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: reply }] },
    ]);
    tell("session.update", {
      session: {
        modalities: ["text", "audio"],
        voice,
        delegation: { type: "client" },
        ...(instructions === undefined ? {} : { instructions }),
        ...(input.length === 0 ? {} : { input }),
      },
    });
    await Promise.race([ready, failed]);
    const hear = (sound) =>
      Promise.race([
        paced(sound, (frame) =>
          tell("session.input_audio.append", { audio: frame.toString("base64") }),
        ),
        failed,
      ]);
    await hear(joined(quiet(300), said));
    saidAt = performance.now();
    const settled = () => lastSound !== null && since(lastSound) > 2000;
    const answered = () => !answer || seen.handedOver.length === 0 || seen.answerSoundMs !== null;
    while (since(saidAt) < waitMs && !(settled() && answered())) await hear(quiet(200));
    tell("session.close");
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 5000))]);
  } finally {
    socket.terminate();
    const seconds = (performance.now() - began) / 1000;
    seen.seconds = Math.round(seconds);
    purse.take(model, seconds);
  }
  const afterTheSpeech = (moment) => (moment === null ? null : Math.round(moment - saidAt));
  seen.handedOverMs = afterTheSpeech(handedOverAt);
  seen.firstOwnSoundMs = afterTheSpeech(ownSoundAt);
  return { ...seen, sound: { pcm: Buffer.concat(seen.sound), rate: SPEAK_RATE } };
}
