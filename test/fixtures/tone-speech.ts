import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSpeech } from "@himawari-agent/platform-node";
import { decodedRecording } from "../../packages/platform-node/src/speech/aac-decoder.ts";
import { HUMAN_VOICE_FILE } from "../../packages/platform-node/src/speech/human-voice.ts";
import { resampled } from "../../packages/platform-node/src/speech/speech-features.ts";

const FIXTURE = path.resolve(import.meta.dirname, "speech");
const LOUDEST = 32_767;

export async function toneSpeech(options: { readonly onlyHumanVoice?: boolean } = {}): Promise<{
  readonly speech: LocalSpeech;
  close(): Promise<void>;
}> {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-tone-speech-"));
  const directory = path.join(stateRoot, "models", "tones");
  await mkdir(directory, { recursive: true });
  const files: Record<string, { sha256: string; bytes: number }> = {};
  for (const name of [
    "model.int8.onnx",
    "tokens.txt",
    ...(options.onlyHumanVoice ? [HUMAN_VOICE_FILE] : []),
  ]) {
    const bytes = await readFile(path.join(FIXTURE, name));
    await copyFile(path.join(FIXTURE, name), path.join(directory, name));
    files[name] = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
  }
  return {
    speech: new LocalSpeech({
      stateRoot,
      source: { name: "tones", baseUrl: "http://127.0.0.1:9", files },
    }),
    close: () => rm(stateRoot, { recursive: true, force: true }),
  };
}

export async function lowThenHighFromTheMicrophone(): Promise<Buffer> {
  const recording = await decodedRecording(await readFile(path.join(FIXTURE, "low-then-high.m4a")));
  if (!recording) throw new Error("FIXTURE_RECORDING_UNREADABLE");
  const samples = resampled(recording.samples, recording.rate);
  const sound = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => {
    sound.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * LOUDEST), index * 2);
  });
  return sound;
}

const WAV_HEADER_BYTES = 44;

export async function humanVoiceFromTheMicrophone(): Promise<Buffer> {
  return (await readFile(path.join(FIXTURE, "human-voice.wav"))).subarray(WAV_HEADER_BYTES);
}

export function windFromTheMicrophone(seconds: number): Buffer {
  const count = seconds * 16_000;
  const sound = Buffer.alloc(count * 2);
  let seed = 1;
  let slow = 0;
  for (let index = 0; index < count; index += 1) {
    seed = (seed * 48_271) % 2_147_483_647;
    slow = slow * 0.96 + (seed / 2_147_483_647 - 0.5) * 0.04;
    const gust = Math.max(0, Math.sin((index / 16_000) * Math.PI)) ** 2;
    sound.writeInt16LE(Math.round(slow * gust * 4 * LOUDEST), index * 2);
  }
  return sound;
}
