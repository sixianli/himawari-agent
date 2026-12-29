import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { setPriority } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HUMAN_VOICE_FILE } from "./human-voice.js";
import { SpeechError } from "./speech-error.js";
import { SPEECH_MODEL_FILE, SPEECH_TOKENS_FILE } from "./sense-voice-model.js";
import { SpeechEar } from "./speech-ear.js";
import type { SpeechReply, SpeechRequest } from "./speech-host.js";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface SpeechModelFile {
  readonly sha256: string;
  readonly bytes: number;
  readonly url?: string;
}

export interface SpeechModelSource {
  readonly name: string;
  readonly baseUrl: string;
  readonly files: Readonly<Record<string, SpeechModelFile>>;
}

export const SENSE_VOICE_SOURCE: SpeechModelSource = Object.freeze({
  name: "sense-voice-small-int8-2024-07-17",
  baseUrl:
    "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07",
  files: {
    [SPEECH_MODEL_FILE]: {
      sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
      bytes: 239_233_841,
    },
    [SPEECH_TOKENS_FILE]: {
      sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
      bytes: 315_894,
    },
    [HUMAN_VOICE_FILE]: {
      sha256: "90b026c95f054d59d7bf79387b0ed93c8950f35a4d8b741cd78d4bb23a7d2776",
      bytes: 639_383,
      url: "https://huggingface.co/onnx-community/silero-vad/resolve/e71cae966052b992a7eca6b17738916ce0eca4ec/onnx/model_int8.onnx",
    },
  },
});

export const SPEECH_THREADS = 2;
export const SPEECH_HOST_PRIORITY = 10;
const DOWNLOAD_MS = 600_000;
const TRANSCRIBE_MS = 300_000;

export interface LocalSpeechOptions {
  readonly stateRoot: string;
  readonly source?: SpeechModelSource;
  readonly fetch?: Fetch;
}

async function matches(file: string, sha256: string): Promise<boolean> {
  const found = await lstat(file).catch(() => null);
  if (!found?.isFile()) return false;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex") === sha256;
}

export class LocalSpeech {
  readonly #source: SpeechModelSource;
  readonly #directory: string;
  readonly #fetch: Fetch;
  #prepared: Promise<void> | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: LocalSpeechOptions) {
    this.#source = options.source ?? SENSE_VOICE_SOURCE;
    this.#directory = path.join(options.stateRoot, "models", this.#source.name);
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
  }

  #prepare(): Promise<void> {
    this.#prepared ??= this.#install().catch((error: unknown) => {
      this.#prepared = undefined;
      throw error;
    });
    return this.#prepared;
  }

  transcribe(input: {
    readonly bytes: Uint8Array;
    readonly signal: AbortSignal;
  }): Promise<string | null> {
    const next = this.#queue.then(async () => {
      input.signal.throwIfAborted();
      await this.#prepare();
      return this.#run(input.bytes, input.signal);
    });
    this.#queue = next.catch(() => undefined);
    return next;
  }

  listen(): SpeechEar {
    return new SpeechEar({
      directory: this.#directory,
      threads: SPEECH_THREADS,
      humanVoice:
        HUMAN_VOICE_FILE in this.#source.files
          ? path.join(this.#directory, HUMAN_VOICE_FILE)
          : null,
      prepare: () => this.#prepare(),
    });
  }

  async #install(): Promise<void> {
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    for (const [name, expected] of Object.entries(this.#source.files)) {
      const file = path.join(this.#directory, name);
      if (await matches(file, expected.sha256)) continue;
      const partial = `${file}.${randomUUID()}.partial`;
      try {
        await this.#download(expected.url ?? `${this.#source.baseUrl}/${name}`, partial, expected);
        await rename(partial, file);
      } finally {
        await rm(partial, { force: true });
      }
    }
  }

  async #download(
    url: string,
    target: string,
    expected: { readonly sha256: string; readonly bytes: number },
  ): Promise<void> {
    const response = await this.#fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!response.ok || !response.body) throw new SpeechError("SPEECH_MODEL_DOWNLOAD_REFUSED");
    const hash = createHash("sha256");
    const handle = await open(target, "wx", 0o600);
    let received = 0;
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        received += chunk.byteLength;
        if (received > expected.bytes) throw new SpeechError("SPEECH_MODEL_DIGEST_MISMATCH");
        hash.update(chunk);
        await handle.writeFile(chunk);
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (hash.digest("hex") !== expected.sha256)
      throw new SpeechError("SPEECH_MODEL_DIGEST_MISMATCH");
  }

  #run(file: Uint8Array, signal: AbortSignal): Promise<string | null> {
    return new Promise((resolve, reject) => {
      const extension = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
      const child = fork(fileURLToPath(new URL(`./speech-host${extension}`, import.meta.url)), [], {
        env: {},
        execArgv: [],
        serialization: "advanced",
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      const limit = AbortSignal.any([signal, AbortSignal.timeout(TRANSCRIBE_MS)]);
      const stop = () => child.kill("SIGKILL");
      limit.addEventListener("abort", stop, { once: true });
      let reply: SpeechReply | undefined;
      child.once("message", (message: SpeechReply) => {
        reply = message;
      });
      child.once("error", () => {
        stop();
        reject(new SpeechError("SPEECH_HOST_EXITED"));
      });
      child.once("close", () => {
        limit.removeEventListener("abort", stop);
        if (reply?.ok) resolve(reply.text);
        else reject(new SpeechError(reply?.code ?? "SPEECH_HOST_EXITED"));
      });
      try {
        if (child.pid !== undefined) setPriority(child.pid, SPEECH_HOST_PRIORITY);
      } catch {}
      child.send({
        directory: this.#directory,
        threads: SPEECH_THREADS,
        file,
      } satisfies SpeechRequest);
    });
  }
}
