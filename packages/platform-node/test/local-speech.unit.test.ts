import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { decodedRecording } from "../src/speech/aac-decoder.js";
import { LocalSpeech, type SpeechModelSource } from "../src/speech/local-speech.js";
import { SpeechEar, type SpeechEarLimits } from "../src/speech/speech-ear.js";
import {
  resampled,
  SPEECH_SAMPLE_RATE,
  speechStretches,
  stackedFeatures,
} from "../src/speech/speech-features.js";

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../test/fixtures/speech",
);
const MODEL_FILES = ["model.int8.onnx", "tokens.txt"];
const LOW = 300;
const HIGH = 3_000;
const roots: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) server.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const recordingFile = () => readFile(path.join(FIXTURE, "low-then-high.m4a"));
const signal = () => new AbortController().signal;

async function modelServer(changed: { readonly corrupt?: string } = {}) {
  const requested: string[] = [];
  const server = createServer(async (request, response) => {
    const name = path.basename(request.url ?? "");
    requested.push(name);
    const bytes = await readFile(path.join(FIXTURE, name));
    if (name === changed.corrupt) bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;
    response.end(bytes);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("NO_PORT");
  const files: Record<string, { sha256: string; bytes: number }> = {};
  for (const name of MODEL_FILES) {
    const bytes = await readFile(path.join(FIXTURE, name));
    files[name] = {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
    };
  }
  const source: SpeechModelSource = {
    name: "tones",
    baseUrl: `http://127.0.0.1:${address.port}`,
    files,
  };
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-speech-"));
  roots.push(stateRoot);
  return { requested, source, stateRoot, directory: path.join(stateRoot, "models", "tones") };
}

function tone(hertz: number, seconds: number, rate: number): Float32Array {
  return Float32Array.from(
    { length: seconds * rate },
    (_, index) => 0.5 * Math.sin((2 * Math.PI * hertz * index) / rate),
  );
}

function strongestBin(samples: Float32Array): number {
  const { values } = stackedFeatures(samples, {
    stack: 1,
    shift: 1,
    shiftBy: new Float32Array(80),
    scaleBy: new Float32Array(80).fill(1),
  });
  const frame = values.subarray(80 * 20, 80 * 21);
  return frame.indexOf(Math.max(...frame));
}

async function slowToLoad(limits: SpeechEarLimits) {
  const { source, stateRoot, directory } = await modelServer();
  const speech = new LocalSpeech({ stateRoot, source });
  await speech.transcribe({ bytes: await recordingFile(), signal: signal() });
  const ear = new SpeechEar({
    directory,
    threads: 1,
    humanVoice: null,
    prepare: async () => undefined,
    limits,
    host: pathToFileURL(path.join(FIXTURE, "slow-to-load-ear-host.mjs")),
  });
  const samples = tone(LOW, 1, SPEECH_SAMPLE_RATE);
  const sound = new Uint8Array(Int16Array.from(samples, (sample) => sample * 32_767).buffer);
  return { ear, sound };
}

describe("[ADR-0388] a voice message becomes text on this machine", () => {
  it("fetches the model once, reads the recording and writes down what it hears in order", async () => {
    const { requested, source, stateRoot } = await modelServer();
    const speech = new LocalSpeech({ stateRoot, source });
    const bytes = await recordingFile();
    expect(await speech.transcribe({ bytes, signal: signal() })).toBe("低 高");
    expect(await speech.transcribe({ bytes, signal: signal() })).toBe("低 高");
    const restarted = new LocalSpeech({ stateRoot, source });
    expect(await restarted.transcribe({ bytes, signal: signal() })).toBe("低 高");
    expect(requested).toEqual(MODEL_FILES);
  });

  it("keeps the model ready while a call lasts and writes down each piece of microphone sound", async () => {
    const { source, stateRoot } = await modelServer();
    const ear = new LocalSpeech({ stateRoot, source }).listen();
    const said = (hertz: number) =>
      new Uint8Array(
        Int16Array.from(tone(hertz, 1, SPEECH_SAMPLE_RATE), (sample) => sample * 32_767).buffer,
      );
    const [low, high] = [await ear.writeDown(said(LOW)), await ear.writeDown(said(HIGH))];
    expect([low.split(" ")[0], high.split(" ")[0]]).toEqual(["低", "高"]);
    ear.close();
    await expect(ear.writeDown(said(LOW))).rejects.toThrow("SPEECH_EAR_CLOSED");
  });

  it("loading the model does not use up the time for writing, however busy the machine is", async () => {
    const { ear, sound } = await slowToLoad({ loadMs: 30_000, writeMs: 1_000 });
    expect((await ear.writeDown(sound)).split(" ")[0]).toBe("低");
    ear.close();
  });

  it("REVERSE: a model that never finishes loading is given up on, and the reason says loading", async () => {
    const { ear, sound } = await slowToLoad({ loadMs: 300, writeMs: 30_000 });
    await expect(ear.writeDown(sound)).rejects.toThrow("SPEECH_EAR_LOADS_TOO_SLOWLY");
    ear.close();
  });

  it("REVERSE: a model that cannot be read says so instead of leaving the call waiting", async () => {
    const { source, stateRoot } = await modelServer();
    const files = { "tokens.txt": source.files["tokens.txt"] } as SpeechModelSource["files"];
    const ear = new LocalSpeech({ stateRoot, source: { ...source, files } }).listen();
    await expect(ear.writeDown(new Uint8Array(32_000))).rejects.toThrow("SPEECH_FAILED");
    ear.close();
  });

  it("REVERSE: a file that is not such a recording gives nothing instead of an error", async () => {
    const { source, stateRoot } = await modelServer();
    const speech = new LocalSpeech({ stateRoot, source });
    const bytes = await recordingFile();
    for (const wrong of [new Uint8Array(), Buffer.from("not audio"), bytes.subarray(0, 900)])
      expect(await speech.transcribe({ bytes: wrong, signal: signal() })).toBeNull();
  });

  it("REVERSE: a model that is not byte for byte the known one is not kept or used", async () => {
    const { source, stateRoot, directory } = await modelServer({ corrupt: "model.int8.onnx" });
    const speech = new LocalSpeech({ stateRoot, source });
    await expect(
      speech.transcribe({ bytes: await recordingFile(), signal: signal() }),
    ).rejects.toThrow("SPEECH_MODEL_DIGEST_MISMATCH");
    expect(await readdir(directory)).toEqual([]);
  });

  it("replaces a damaged copy on disk", async () => {
    const { requested, source, stateRoot, directory } = await modelServer();
    await mkdir(directory, { recursive: true });
    await copyFile(path.join(FIXTURE, "tokens.txt"), path.join(directory, "tokens.txt"));
    await writeFile(path.join(directory, "model.int8.onnx"), "half a download");
    const speech = new LocalSpeech({ stateRoot, source });
    expect(await speech.transcribe({ bytes: await recordingFile(), signal: signal() })).toBe(
      "低 高",
    );
    expect(requested).toEqual(["model.int8.onnx"]);
  });

  it("stops when the caller stops", async () => {
    const { source, stateRoot } = await modelServer();
    const speech = new LocalSpeech({ stateRoot, source });
    await speech.transcribe({ bytes: await recordingFile(), signal: signal() });
    const stop = new AbortController();
    const running = speech.transcribe({ bytes: await recordingFile(), signal: stop.signal });
    setTimeout(() => stop.abort(), 20);
    await expect(running).rejects.toThrow("SPEECH_HOST_EXITED");
  });
});

describe("what the speech model is given", () => {
  it("decodes the recording at its own rate and length", async () => {
    const recording = await decodedRecording(await recordingFile());
    expect(recording?.rate).toBe(44_100);
    expect((recording?.samples.length ?? 0) / 44_100).toBeCloseTo(3.7, 1);
  });

  it("keeps a tone at the same pitch after changing the rate, and drops what no longer fits", () => {
    const direct = strongestBin(tone(1_000, 1, SPEECH_SAMPLE_RATE));
    expect(strongestBin(resampled(tone(1_000, 1, 44_100), 44_100))).toBe(direct);
    const tooHigh = resampled(tone(12_000, 1, 44_100), 44_100).subarray(1_000, -1_000);
    expect(Math.max(...tooHigh.map(Math.abs))).toBeLessThan(0.005);
  });

  it("cuts a long recording in the quiet part and loses nothing", () => {
    const samples = new Float32Array(40 * SPEECH_SAMPLE_RATE).fill(0.3);
    samples.fill(0, 20 * SPEECH_SAMPLE_RATE, 21 * SPEECH_SAMPLE_RATE);
    const stretches = speechStretches(samples, 15, 25);
    const first = (stretches[0]?.length ?? 0) / SPEECH_SAMPLE_RATE;
    expect(first).toBeGreaterThan(20);
    expect(first).toBeLessThan(21);
    expect(stretches.reduce((total, { length }) => total + length, 0)).toBe(samples.length);
  });
});
