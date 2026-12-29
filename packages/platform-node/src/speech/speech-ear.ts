import { type ChildProcess, fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { VoiceEar } from "@himawari-agent/application";
import type { SpeechEarReply, SpeechEarRequest, SpeechEarSound } from "./speech-ear-host.js";
import { SpeechError } from "./speech-error.js";

const WRITE_MS = 10_000;

export interface SpeechEarOptions {
  readonly directory: string;
  readonly threads: number;
  readonly humanVoice: string | null;
  readonly prepare: () => Promise<void>;
}

interface Asked {
  readonly resolve: (text: string) => void;
  readonly reject: (error: unknown) => void;
  readonly limit: NodeJS.Timeout;
}

export class SpeechEar implements VoiceEar {
  readonly #options: SpeechEarOptions;
  readonly #asked = new Map<number, Asked>();
  #child: ChildProcess | null = null;
  #count = 0;
  #closed = false;

  constructor(options: SpeechEarOptions) {
    this.#options = options;
  }

  async writeDown(sound: Uint8Array): Promise<string> {
    await this.#options.prepare();
    if (this.#closed) throw new SpeechError("SPEECH_EAR_CLOSED");
    this.#child ??= this.#start();
    const child = this.#child;
    this.#count += 1;
    const id = this.#count;
    return new Promise((resolve, reject) => {
      const limit = setTimeout(() => this.#gone(child, "SPEECH_EAR_TOO_SLOW"), WRITE_MS);
      this.#asked.set(id, { resolve, reject, limit });
      child.send({ id, sound } satisfies SpeechEarSound, (error) => {
        if (error) this.#gone(child, "SPEECH_HOST_EXITED");
      });
    });
  }

  close(): void {
    this.#closed = true;
    if (this.#child) this.#gone(this.#child, "SPEECH_EAR_CLOSED");
  }

  #start(): ChildProcess {
    const extension = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
    const child = fork(
      fileURLToPath(new URL(`./speech-ear-host${extension}`, import.meta.url)),
      [],
      {
        env: {},
        execArgv: [],
        serialization: "advanced",
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    child.on("message", (reply: SpeechEarReply) => this.#answered(reply));
    child.once("error", () => this.#gone(child, "SPEECH_HOST_EXITED"));
    child.once("close", () => this.#gone(child, "SPEECH_HOST_EXITED"));
    const { directory, threads, humanVoice } = this.#options;
    child.send({ directory, threads, humanVoice } satisfies SpeechEarRequest, () => undefined);
    return child;
  }

  #answered(reply: SpeechEarReply): void {
    const asked = this.#asked.get(reply.id);
    if (!asked) return;
    this.#asked.delete(reply.id);
    clearTimeout(asked.limit);
    if (reply.ok) asked.resolve(reply.text);
    else asked.reject(new SpeechError(reply.code));
  }

  #gone(child: ChildProcess, code: string): void {
    if (this.#child !== child) return;
    this.#child = null;
    child.kill("SIGKILL");
    for (const { reject, limit } of this.#asked.values()) {
      clearTimeout(limit);
      reject(new SpeechError(code));
    }
    this.#asked.clear();
  }
}
