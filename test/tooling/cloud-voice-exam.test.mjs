import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import {
  account,
  billed,
  LISTEN_RATE,
  listen,
  liveCall,
  Purse,
  quiet,
  speak,
  withoutTrailingSilence,
} from "../../scripts/cloud-voice-exam/dashscope.mjs";
import { sit } from "../../scripts/cloud-voice-exam/exam.mjs";
import { middle, share, wrongLetters } from "../../scripts/cloud-voice-exam/words.mjs";

const closing = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

async function service({ onRequest, onSocket }) {
  const server = createServer((request, response) => {
    const parts = [];
    request.on("data", (part) => parts.push(part));
    request.on("end", () =>
      onRequest(request, JSON.parse(Buffer.concat(parts).toString("utf8")), response),
    );
  });
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket, request) => onSocket(socket, request));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(async () => {
    for (const socket of sockets.clients) socket.terminate();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address();
  return { key: "key", http: `http://127.0.0.1:${port}`, socket: `ws://127.0.0.1:${port}` };
}

const tell = (socket, type, rest = {}) => socket.send(JSON.stringify({ type, ...rest }));
const sound = Buffer.alloc(960, 1).toString("base64");

function recogniser(text) {
  return (socket) =>
    socket.on("message", (data, binary) => {
      if (binary) return;
      const { header } = JSON.parse(String(data));
      const answer = (event, payload = {}) =>
        socket.send(JSON.stringify({ header: { event }, payload }));
      if (header.action === "run-task") answer("task-started");
      if (header.action !== "finish-task") return;
      answer("result-generated", {
        output: { sentence: { sentence_id: 1, text: "半", sentence_end: false } },
      });
      answer("result-generated", {
        output: { sentence: { sentence_id: 1, text, sentence_end: true } },
      });
      answer("task-finished");
    });
}

function front({ handsOver, speaksFirst = "" }) {
  const got = [];
  return {
    got,
    onSocket(socket) {
      let heardSound = 0;
      socket.on("message", (data) => {
        const event = JSON.parse(String(data));
        if (event.type !== "session.input_audio.append") got.push(event);
        if (event.type === "session.update") tell(socket, "session.updated", { session: {} });
        if (event.type === "session.input_audio.append") heardSound += 1;
        if (event.type === "session.input_audio.append" && heardSound === 20) {
          if (speaksFirst) {
            tell(socket, "session.output_transcript.delta", { delta: speaksFirst });
            tell(socket, "session.output_audio.delta", { delta: sound });
          }
          if (handsOver)
            tell(socket, "session.delegation.created", { delegation_id: "one", summary: "带伞吗" });
        }
        if (event.type === "session.commentary.append") {
          tell(socket, "session.output_transcript.delta", { delta: event.content });
          tell(socket, "session.output_audio.delta", { delta: sound });
        }
        if (event.type === "session.close") socket.close();
      });
    },
  };
}

const call = (at, purse, answer = "要带。") =>
  liveCall(at, purse, {
    voice: "zhixia",
    instructions: "交给后台",
    before: [{ said: "你好", reply: "你好。" }],
    said: quiet(200),
    answer,
    thinkMs: 50,
    waitMs: 3500,
  });

describe("the exam for the cloud's ears and mouths", () => {
  it("reads the host and the key from one secret, in any order", () => {
    const at = account("sk-invented\nllm-place.ap-southeast-1.maas.aliyuncs.com");
    expect(at).toEqual({
      key: "sk-invented",
      http: "https://llm-place.ap-southeast-1.maas.aliyuncs.com",
      socket: "wss://llm-place.ap-southeast-1.maas.aliyuncs.com",
    });
    expect(
      account("https://llm-place.ap-southeast-1.maas.aliyuncs.com/api/v1 sk-invented"),
    ).toEqual(at);
    expect(() => account("sk-invented")).toThrow("API Host");
  });

  it("counts what the price list counts, and stops at the most it may spend", () => {
    expect(billed("好a好123")).toBe(8);
    const purse = new Purse(0.3);
    purse.take("qwen-audio-4-tts", 10_000);
    expect(purse.spentUsd).toBeCloseTo(0.2);
    expect(() => purse.take("qwen-audio-4-live", 200)).toThrow("BUDGET_REACHED");
  });

  it("times from the last sound of the speech, not from the silence behind it", () => {
    const pcm = Buffer.alloc(12);
    pcm.writeInt16LE(9000, 4);
    pcm.writeInt16LE(20, 8);
    expect(withoutTrailingSilence({ pcm, rate: LISTEN_RATE }).pcm.length).toBe(6);
  });

  it("does not call a number wrong because it was written in digits, but does count a wrong word", () => {
    expect(wrongLetters("苹果一共二十四个", "苹果一共24个。").wrong).toBe(0);
    expect(wrongLetters("下午两点半", "下午2:30").wrong).toBe(0);
    expect(wrongLetters("一万零五十", "10050").wrong).toBe(0);
    expect(wrongLetters("早上七点浇花", "早上七点交花")).toEqual({ wrong: 1, of: 6 });
    expect(
      share([
        { wrong: 1, of: 6 },
        { wrong: 0, of: 4 },
      ]),
    ).toBeCloseTo(0.1);
    expect(middle([5, 1, 9], 0.9)).toBe(9);
  });

  it("asks each voice at its own address and times the first sound", async () => {
    const asked = [];
    const at = await service({
      onRequest(request, body, response) {
        asked.push({ url: request.url, body, key: request.headers.authorization });
        response.write(
          `data:${JSON.stringify({ output: { type: "sentence-begin", audio: { data: "" } } })}\n\n`,
        );
        response.end(`data:${JSON.stringify({ output: { audio: { data: sound } } })}\n\n`);
      },
      onSocket() {},
    });
    const purse = new Purse(1);
    const spoken = await speak(
      at,
      purse,
      { model: "qwen-audio-4-tts", voice: "a", plainNumbers: true },
      "你好",
    );
    await speak(at, purse, { model: "qwen3-tts-flash", voice: "Serena" }, "你好");
    expect(spoken.pcm.length).toBe(960);
    expect(spoken.firstMs).toBeGreaterThanOrEqual(0);
    expect(asked.map(({ url }) => url)).toEqual([
      "/api/v1/services/audio/tts/SpeechSynthesizer",
      "/api/v1/services/aigc/multimodal-generation/generation",
    ]);
    expect(asked[0].body.input).toMatchObject({ format: "pcm", enable_llm_tn: false });
    expect(asked[0].key).toBe("Bearer key");
  });

  it("keeps only finished sentences and times them from the end of the speech", async () => {
    const at = await service({ onRequest() {}, onSocket: recogniser("出门带伞") });
    const heard = await listen(at, new Purse(1), quiet(100));
    expect(heard.text).toBe("出门带伞");
    expect(heard.wordsMs).toBeGreaterThan(500);
  });

  it("gives the answer only after the sentence is handed over, and times both halves", async () => {
    const { onSocket, got } = front({ handsOver: true });
    const at = await service({ onRequest() {}, onSocket });
    const seen = await call(at, new Purse(1));
    expect(got[0].session).toMatchObject({
      delegation: { type: "client" },
      instructions: "交给后台",
    });
    expect(got[0].session.input).toHaveLength(2);
    expect(got.find(({ type }) => type === "session.commentary.append")).toMatchObject({
      delegation_id: "one",
      content: "要带。",
    });
    expect(seen).toMatchObject({ wordsBefore: "", wordsAfter: "要带。" });
    expect(seen.handedOver).toEqual([{ what: "created", summary: "带伞吗" }]);
    expect(Math.abs(seen.handedOverMs)).toBeLessThan(1000);
    expect(seen.answerSoundMs).toBeGreaterThanOrEqual(0);
  });

  it("shows when the front answers by itself instead of handing over", async () => {
    const { onSocket, got } = front({ handsOver: false, speaksFirst: "应该不用吧" });
    const at = await service({ onRequest() {}, onSocket });
    const seen = await call(at, new Purse(1));
    expect(seen).toMatchObject({ handedOver: [], wordsBefore: "应该不用吧", answerSoundMs: null });
    expect(got.some(({ type }) => type === "session.commentary.append")).toBe(false);
  });

  it("compares the same recordings, and only passes the cloud when it is clearly better", async () => {
    const clips = mkdtempSync(path.join(tmpdir(), "cloud-voice-exam-"));
    closing.push(() => rmSync(clips, { recursive: true }));
    const out = path.join(clips, "out");
    mkdirSync(out);
    writeFileSync(path.join(clips, "1.pcm"), Buffer.alloc(640));
    const examine = async (heard) => {
      writeFileSync(
        path.join(clips, "heard.jsonl"),
        `${JSON.stringify({ file: "1.pcm", kind: "speech", said: "出门带伞", heard })}\n`,
      );
      const at = await service({ onRequest() {}, onSocket: recogniser("出门带伞") });
      const { totals } = await sit("listening", { at, mostUsd: 1, out, clips, log() {} });
      return totals.at(-1);
    };
    expect(await examine("出门带散")).toMatchObject({ apple: 0.25, cloud: 0 });
    expect(JSON.parse(readFileSync(path.join(out, "listening.json"), "utf8")).every).toHaveLength(
      1,
    );
    expect(LISTEN_RATE).toBe(16_000);
  });

  it("asks for the way of listening it was told to use, and refuses one it does not know", async () => {
    const clips = mkdtempSync(path.join(tmpdir(), "cloud-voice-exam-"));
    closing.push(() => rmSync(clips, { recursive: true }));
    writeFileSync(path.join(clips, "1.pcm"), Buffer.alloc(640));
    writeFileSync(
      path.join(clips, "heard.jsonl"),
      `${JSON.stringify({ file: "1.pcm", kind: "shortWord", said: "停", heard: "停" })}\n`,
    );
    const asked = [];
    const at = await service({
      onRequest() {},
      onSocket(socket) {
        socket.on("message", (data, binary) => {
          if (!binary) asked.push(JSON.parse(String(data)));
        });
        recogniser("停")(socket);
      },
    });
    const examine = (listener) =>
      sit("listening", {
        at,
        mostUsd: 1,
        out: path.join(clips, "out"),
        clips,
        listener,
        log() {},
      });
    await examine("room-keen");
    expect(asked[0].payload.parameters).toMatchObject({
      vad_model: "far_field_meeting_16k",
      speech_noise_threshold: -0.5,
    });
    await expect(examine("elsewhere")).rejects.toThrow("unknown listener elsewhere");
  });
});
