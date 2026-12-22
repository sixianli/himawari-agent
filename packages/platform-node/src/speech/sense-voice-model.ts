import { open, readFile } from "node:fs/promises";
import path from "node:path";
import {
  FEATURE_BINS,
  resampled,
  SPEECH_SAMPLE_RATE,
  speechStretches,
  stackedFeatures,
} from "./speech-features.ts";

export const SPEECH_MODEL_FILE = "model.int8.onnx";
export const SPEECH_TOKENS_FILE = "tokens.txt";

const METADATA_FIELD = 14;
const LONGEST_VARINT = 10;
const SHORTEST_STRETCH_SECONDS = 2;
const LONGEST_STRETCH_SECONDS = 8;
const SHORTEST_SPEECH_SECONDS = 0.1;
const MARK = /^<\|.*\|>$/u;
const WORD_START = "▁";

class ProtobufReader {
  readonly #bytes: Buffer;
  at = 0;

  constructor(bytes: Buffer) {
    this.#bytes = bytes;
  }

  number(): number {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = this.#bytes.readUInt8(this.at++);
      value += (byte & 127) * scale;
      if (byte < 128) return value;
      scale *= 128;
    }
  }

  text(): string {
    const size = this.number();
    this.at += size;
    return this.#bytes.toString("utf8", this.at - size, this.at);
  }
}

export async function onnxMetadata(file: string): Promise<ReadonlyMap<string, string>> {
  const handle = await open(file);
  try {
    const { size } = await handle.stat();
    const metadata = new Map<string, string>();
    let at = 0;
    while (at < size) {
      const head = Buffer.alloc(Math.min(size - at, 2 * LONGEST_VARINT));
      await handle.read(head, 0, head.length, at);
      const reader = new ProtobufReader(head);
      const key = reader.number();
      const value = reader.number();
      at += reader.at;
      if ((key & 7) === 0) continue;
      if ((key & 7) !== 2) throw new Error("SPEECH_MODEL_UNREADABLE");
      if (key >> 3 === METADATA_FIELD) {
        const entry = Buffer.alloc(value);
        await handle.read(entry, 0, value, at);
        const pair = new ProtobufReader(entry);
        pair.number();
        const name = pair.text();
        pair.number();
        metadata.set(name, pair.text());
      }
      at += value;
    }
    return metadata;
  } finally {
    await handle.close();
  }
}

function setting(metadata: ReadonlyMap<string, string>, name: string): string {
  const value = metadata.get(name);
  if (value === undefined) throw new Error("SPEECH_MODEL_SETTING_MISSING");
  return value;
}

export interface SpeechModel {
  transcribe(samples: Float32Array, rate: number): Promise<string>;
}

export async function loadSenseVoiceModel(
  directory: string,
  threads: number,
): Promise<SpeechModel> {
  const file = path.join(directory, SPEECH_MODEL_FILE);
  const [ort, metadata, tokenLines] = await Promise.all([
    import("onnxruntime-node"),
    onnxMetadata(file),
    readFile(path.join(directory, SPEECH_TOKENS_FILE), "utf8"),
  ]);
  const number = (name: string) => Number(setting(metadata, name));
  const numbers = (name: string) =>
    Float32Array.from(setting(metadata, name).split(","), (value) => Number(value));
  const features = {
    stack: number("lfr_window_size"),
    shift: number("lfr_window_shift"),
    shiftBy: numbers("neg_mean"),
    scaleBy: numbers("inv_stddev"),
  };
  if (features.shiftBy.length !== features.stack * FEATURE_BINS)
    throw new Error("SPEECH_MODEL_SETTING_MISMATCH");
  const language = number("lang_auto");
  const writtenForm = number("with_itn");
  const tokens = tokenLines
    .trimEnd()
    .split("\n")
    .map((line) => line.slice(0, line.lastIndexOf(" ")));
  const session = await ort.InferenceSession.create(file, {
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    executionMode: "sequential",
  });
  const single = (value: number) => new ort.Tensor("int32", Int32Array.of(value), [1]);
  const recognized = async (samples: Float32Array): Promise<string> => {
    const { values, rows, width } = stackedFeatures(samples, features);
    if (rows === 0) return "";
    const { logits } = await session.run({
      x: new ort.Tensor("float32", values, [1, rows, width]),
      x_length: single(rows),
      language: single(language),
      text_norm: single(writtenForm),
    });
    const vocabulary = logits?.dims.at(-1) ?? 0;
    if (!logits || !(logits.data instanceof Float32Array) || vocabulary !== tokens.length)
      throw new Error("SPEECH_MODEL_OUTPUT_INVALID");
    const said: string[] = [];
    let previous = 0;
    for (let start = 0; start < logits.data.length; start += vocabulary) {
      const scores = logits.data.subarray(start, start + vocabulary);
      let best = 0;
      for (let token = 1; token < vocabulary; token += 1)
        if ((scores[token] ?? 0) > (scores[best] ?? 0)) best = token;
      const token = tokens[best] ?? "";
      if (best !== 0 && best !== previous && !MARK.test(token)) said.push(token);
      previous = best;
    }
    return said.join("").replaceAll(WORD_START, " ").trim();
  };
  return {
    async transcribe(recording, rate) {
      const samples = resampled(recording, rate);
      const said: string[] = [];
      for (const stretch of speechStretches(
        samples,
        SHORTEST_STRETCH_SECONDS,
        LONGEST_STRETCH_SECONDS,
      ))
        if (stretch.length >= SHORTEST_SPEECH_SECONDS * SPEECH_SAMPLE_RATE)
          said.push(await recognized(stretch));
      return said.filter((text) => text.length > 0).join(" ");
    },
  };
}
