import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  type DeviceChatFileChunk,
  PAIRED_DEVICE_ERROR_CODES,
  PairedDeviceError,
} from "@himawari-agent/platform-node";

export interface ShelvedUpload {
  readonly ownerId: string;
  readonly deviceId: string;
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function fileDigest(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export class UploadShelf<State extends ShelvedUpload> {
  readonly #directory: string;
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(directory: string) {
    this.#directory = directory;
  }

  paths(uploadId: string) {
    return {
      state: path.join(this.#directory, `${uploadId}.json`),
      part: path.join(this.#directory, `${uploadId}.part`),
    };
  }

  serial<T>(uploadId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(uploadId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    this.#queues.set(uploadId, next);
    void next
      .catch(() => undefined)
      .finally(() => {
        if (this.#queues.get(uploadId) === next) this.#queues.delete(uploadId);
      });
    return next;
  }

  async read(uploadId: string): Promise<State | null> {
    try {
      return JSON.parse(await readFile(this.paths(uploadId).state, "utf8")) as State;
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
  }

  async write(uploadId: string, state: State): Promise<void> {
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    const { state: file } = this.paths(uploadId);
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    await rename(temporary, file);
  }

  async owned(
    uploadId: string,
    input: { readonly scope: { readonly ownerId: string }; readonly deviceId: string },
  ): Promise<State> {
    const state = await this.read(uploadId);
    if (!state || state.ownerId !== input.scope.ownerId || state.deviceId !== input.deviceId)
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_UPLOAD_UNKNOWN, 404);
    return state;
  }

  async received(uploadId: string): Promise<number> {
    try {
      return (await stat(this.paths(uploadId).part)).size;
    } catch (error) {
      if (missing(error)) return 0;
      throw error;
    }
  }

  chunk(input: DeviceChatFileChunk, finished: (state: State) => boolean) {
    return this.serial(input.uploadId, async () => {
      const state = await this.owned(input.uploadId, input);
      if (finished(state)) return { received: state.bytes };
      const received = await this.received(input.uploadId);
      if (input.offset !== received)
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_UPLOAD_OFFSET, 409, {
          received,
        });
      if (received + input.data.byteLength > state.bytes)
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_TOO_LARGE, 413, {
          limit: state.bytes,
          key: "files.begin.bytes",
        });
      await appendFile(this.paths(input.uploadId).part, input.data, { mode: 0o600 });
      return { received: received + input.data.byteLength };
    });
  }

  async whole(uploadId: string, state: State): Promise<string> {
    const { part } = this.paths(uploadId);
    const received = await this.received(uploadId);
    if (received !== state.bytes)
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_UPLOAD_INCOMPLETE, 409, {
        received,
      });
    if ((await fileDigest(part)) !== state.sha256) {
      await rm(part, { force: true });
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_DIGEST_MISMATCH, 422, {
        received: 0,
      });
    }
    return part;
  }

  async remove(uploadId: string): Promise<void> {
    const { state, part } = this.paths(uploadId);
    await rm(part, { force: true });
    await rm(state, { force: true });
  }

  async sweep(untouchedSinceMs: number): Promise<void> {
    const names = await readdir(this.#directory).catch((error: unknown) => {
      if (missing(error)) return [];
      throw error;
    });
    for (const name of names) {
      const file = path.join(this.#directory, name);
      const touched = await stat(file).catch((error: unknown) => {
        if (missing(error)) return undefined;
        throw error;
      });
      if (touched && touched.mtimeMs < untouchedSinceMs) await rm(file, { force: true });
    }
  }
}
