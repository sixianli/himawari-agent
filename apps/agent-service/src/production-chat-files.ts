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
import type {
  AgentId,
  GatewayAuthenticationContext,
  HostDirectoryGrant,
  OwnerId,
  PayloadProtectorPort,
  PayloadStorePort,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import { ATTACHMENT_CONTENT_TYPE } from "@himawari-agent/application";
import {
  type DeviceChatFile,
  type DeviceChatFileBegin,
  type DeviceChatFileChunk,
  type DeviceChatFileComplete,
  type DeviceChatFiles,
  PAIRED_DEVICE_ERROR_CODES,
  PairedDeviceError,
} from "@himawari-agent/platform-node";
import {
  ATTACHED_FILE_CARD,
  ATTACHED_FILE_MORE_HEADINGS,
  ATTACHED_FILE_NO_HEADINGS,
  ATTACHED_FILE_NOT_PLACED,
  ATTACHED_FILE_REASON_BINARY,
  ATTACHED_FILE_REASON_CONVERT_FAILED,
  ATTACHED_FILE_REASON_NEEDS_PASSWORD,
  ATTACHED_FILE_REASON_OLD_OFFICE,
  ATTACHED_FILE_TEXT_COPY,
  ATTACHED_FILE_UNREADABLE,
  ATTACHED_FILE_WHOLE,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { idleCompactionTokens } from "@himawari-agent/runtime-pi";
import { putPayloadOnce } from "./payload-once.js";
import type {
  ProductionComputerPlacedFile,
  ProductionComputerTools,
} from "./production-computer-tools.js";
import {
  classifyThreadArtifact,
  THREAD_ARTIFACT_COPY_LIMIT_BYTES,
} from "./production-thread-artifacts.js";

export const CHAT_FILE_INLINE_SHARE_OF_COMPACTION = 20;

export function chatFileInlineTokens(contextWindow: number | undefined): number {
  const trigger = contextWindow === undefined ? undefined : idleCompactionTokens(contextWindow);
  return trigger === undefined ? 0 : Math.floor(trigger / CHAT_FILE_INLINE_SHARE_OF_COMPACTION);
}

const TAG_KINDS = new Set(["text", "pdf", "word", "excel", "powerpoint"]);
const PLACE_DEADLINE_MS = 10 * 60 * 1000;
const UNSAFE_NAME_CHARACTERS = /[\p{Cc}/\\"<>]/gu;

function keptFileId(input: {
  readonly ownerId: string;
  readonly source: string;
  readonly key: string;
}): string {
  return createHash("sha256")
    .update(`${input.ownerId}\u0000${input.source}\u0000${input.key}`)
    .digest("hex")
    .slice(0, 40);
}

function deviceUploadId(input: {
  readonly scope: { readonly ownerId: string };
  readonly deviceId: string;
  readonly requestId: string;
}): string {
  return createHash("sha256")
    .update(`${input.scope.ownerId}\u0000${input.deviceId}\u0000${input.requestId}`)
    .digest("hex")
    .slice(0, 40);
}

interface UploadState {
  readonly ownerId: string;
  readonly deviceId: string;
  readonly threadId: string;
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly image?: true;
  readonly done?: DeviceChatFile;
  readonly placedPaths?: readonly string[];
}

export interface StoredChatFile {
  readonly uploadId: string;
  readonly ref: string;
  readonly threadId: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface ProductionChatFilesOptions {
  readonly directory: string;
  readonly threadExists: (ownerId: string, threadId: string) => Promise<boolean>;
  readonly computer?: Pick<ProductionComputerTools, "placeFile" | "removePlacedFiles">;
  readonly grant: () => Promise<HostDirectoryGrant | null>;
  readonly inlineTokens: () => number;
  readonly originalBytes: number;
  readonly protectCard: (input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly idempotencyKey: string;
    readonly content: string;
  }) => Promise<string>;
  readonly protectOwnCard: (input: {
    readonly ownerId: string;
    readonly key: string;
    readonly content: string;
  }) => Promise<string>;
  readonly protectImage: (input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly idempotencyKey: string;
    readonly content: string;
  }) => Promise<string>;
  readonly saveOriginal: (input: {
    readonly ownerId: string;
    readonly key: string;
    readonly bytes: Uint8Array;
    readonly mediaType: string;
  }) => Promise<string>;
  readonly now: () => Date;
  readonly warn?: (event: Record<string, unknown>) => void;
}

const IMAGE_SIGNATURES: readonly {
  readonly mediaType: string;
  readonly matches: (bytes: Buffer) => boolean;
}[] = [
  {
    mediaType: "image/jpeg",
    matches: (bytes) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  },
  {
    mediaType: "image/png",
    matches: (bytes) => bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")),
  },
  {
    mediaType: "image/gif",
    matches: (bytes) => /^GIF8[79]a/u.test(bytes.toString("latin1", 0, 6)),
  },
  {
    mediaType: "image/webp",
    matches: (bytes) => /^RIFF.{4}WEBP$/su.test(bytes.toString("latin1", 0, 12)),
  },
];

function chatImageMediaType(bytes: Buffer): string | undefined {
  return IMAGE_SIGNATURES.find((signature) => signature.matches(bytes))?.mediaType;
}

export function chatFileName(name: string): string {
  const cleaned = name.normalize("NFC").replace(UNSAFE_NAME_CHARACTERS, "_").trim();
  const visible = cleaned.replace(/^\.+/u, "");
  return visible.length > 0 ? visible : "file";
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} 字节`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function modelPath(grant: HostDirectoryGrant, relative: string): string {
  return path.posix.join(grant.displayPath, relative);
}

function textCopy(grant: HostDirectoryGrant, placed: ProductionComputerPlacedFile): string {
  return placed.textPath
    ? renderPrompt(ATTACHED_FILE_TEXT_COPY, { path: modelPath(grant, placed.textPath) })
    : "";
}

function unreadableReason(placed: ProductionComputerPlacedFile): string {
  if (placed.unreadable === "binary") return ATTACHED_FILE_REASON_BINARY.text;
  if (placed.unreadable === "needs_password") return ATTACHED_FILE_REASON_NEEDS_PASSWORD.text;
  if (placed.unreadable === "old_office_format") return ATTACHED_FILE_REASON_OLD_OFFICE.text;
  return renderPrompt(ATTACHED_FILE_REASON_CONVERT_FAILED, {
    detail: placed.detail ?? placed.unreadable ?? "unknown",
  });
}

export function renderChatFileCard(input: {
  readonly grant: HostDirectoryGrant;
  readonly bytes: number;
  readonly placed: ProductionComputerPlacedFile;
}): string {
  const { grant, bytes, placed } = input;
  const where = modelPath(grant, placed.path);
  const size = formatFileSize(bytes);
  if (placed.unreadable || placed.lines === undefined)
    return renderPrompt(ATTACHED_FILE_UNREADABLE, {
      path: where,
      size,
      reason: unreadableReason(placed),
    });
  if (placed.text !== undefined)
    return renderPrompt(ATTACHED_FILE_WHOLE, {
      path: where,
      textCopy: textCopy(grant, placed),
      text: placed.text,
    });
  const headings = (placed.outline ?? []).map(([line, title]) => `${line}：${title}`);
  if (placed.omittedHeadings)
    headings.push(
      renderPrompt(ATTACHED_FILE_MORE_HEADINGS, { count: String(placed.omittedHeadings) }),
    );
  return renderPrompt(ATTACHED_FILE_CARD, {
    path: where,
    textCopy: textCopy(grant, placed),
    size,
    lines: String(placed.lines),
    tokens: String(placed.tokens ?? 0),
    head: placed.head ?? "",
    outline: headings.length ? headings.join("\n") : ATTACHED_FILE_NO_HEADINGS.text,
  });
}

const CARD_PLACES =
  /^[^：\n]*你的电脑里：([^\n]+?)(?:，转出的文字版在 ([^\n]+?)（行号按文字版算）)?(?:。全文如下：|。大小 |，大小 )/u;

export function placedPathsOfCard(card: string, threadId: string): readonly string[] {
  const match = CARD_PLACES.exec(card);
  const folder = `/${path.posix.join("uploads", threadId)}/`;
  return (match?.slice(1) ?? []).flatMap((place) => {
    const at = place?.indexOf(folder) ?? -1;
    return place === undefined || at < 0 ? [] : [place.slice(at + 1)];
  });
}

function tagKind(placed: ProductionComputerPlacedFile | null): string {
  return placed && TAG_KINDS.has(placed.kind) ? placed.kind : "file";
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

async function fileDigest(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export class ProductionChatFiles implements DeviceChatFiles {
  readonly #options: ProductionChatFilesOptions;
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(options: ProductionChatFilesOptions) {
    this.#options = options;
  }

  #paths(uploadId: string) {
    return {
      state: path.join(this.#options.directory, `${uploadId}.json`),
      part: path.join(this.#options.directory, `${uploadId}.part`),
    };
  }

  #serial<T>(uploadId: string, work: () => Promise<T>): Promise<T> {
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

  async #read(uploadId: string): Promise<UploadState | null> {
    try {
      return JSON.parse(await readFile(this.#paths(uploadId).state, "utf8")) as UploadState;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async #write(uploadId: string, state: UploadState): Promise<void> {
    const { state: file } = this.#paths(uploadId);
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    await rename(temporary, file);
  }

  async #owned(
    uploadId: string,
    input: { readonly scope: { readonly ownerId: string }; readonly deviceId: string },
  ): Promise<UploadState> {
    const state = await this.#read(uploadId);
    if (!state || state.ownerId !== input.scope.ownerId || state.deviceId !== input.deviceId)
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_UPLOAD_UNKNOWN, 404);
    return state;
  }

  async begin(input: DeviceChatFileBegin) {
    const uploadId = deviceUploadId(input);
    return this.#serial(uploadId, async () => {
      if (!(await this.#options.threadExists(input.scope.ownerId, input.threadId)))
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_THREAD_UNKNOWN, 404);
      await mkdir(this.#options.directory, { recursive: true, mode: 0o700 });
      const wanted: UploadState = {
        ownerId: input.scope.ownerId,
        deviceId: input.deviceId,
        threadId: input.threadId,
        name: chatFileName(input.name),
        bytes: input.bytes,
        sha256: input.sha256,
        ...(input.image ? { image: true as const } : {}),
      };
      const existing = await this.#read(uploadId);
      if (
        existing &&
        (existing.ownerId !== wanted.ownerId ||
          existing.deviceId !== wanted.deviceId ||
          existing.threadId !== wanted.threadId ||
          existing.name !== wanted.name ||
          existing.bytes !== wanted.bytes ||
          existing.sha256 !== wanted.sha256 ||
          existing.image !== wanted.image)
      )
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_UPLOAD_CONFLICT, 409);
      if (!existing) await this.#write(uploadId, wanted);
      const received = existing?.done ? existing.bytes : await fileSize(this.#paths(uploadId).part);
      return { uploadId, received };
    });
  }

  async chunk(input: DeviceChatFileChunk) {
    return this.#serial(input.uploadId, async () => {
      const state = await this.#owned(input.uploadId, input);
      if (state.done) return { received: state.bytes };
      const { part } = this.#paths(input.uploadId);
      const received = await fileSize(part);
      if (input.offset !== received)
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_UPLOAD_OFFSET, 409, {
          received,
        });
      if (received + input.data.byteLength > state.bytes)
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_TOO_LARGE, 413, {
          limit: state.bytes,
          key: "files.begin.bytes",
        });
      await appendFile(part, input.data, { mode: 0o600 });
      return { received: received + input.data.byteLength };
    });
  }

  async complete(input: DeviceChatFileComplete): Promise<DeviceChatFile> {
    return this.#serial(input.uploadId, async () => {
      const state = await this.#owned(input.uploadId, input);
      if (state.done) return state.done;
      const { part } = this.#paths(input.uploadId);
      const received = await fileSize(part);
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
      if (state.image) return this.#completeImage(input, state, part);
      return this.#finish(input.uploadId, state, part, (content) =>
        this.#options.protectCard({
          authentication: input.authentication,
          idempotencyKey: `device-file:${input.uploadId}`,
          content,
        }),
      );
    });
  }

  async stored(refs: readonly string[]): Promise<readonly StoredChatFile[]> {
    const wanted = new Set(refs);
    const found: StoredChatFile[] = [];
    for (const [uploadId, state] of await this.#states())
      if (state.done && wanted.has(state.done.ref))
        found.push({
          uploadId,
          ref: state.done.ref,
          threadId: state.threadId,
          bytes: state.bytes,
          sha256: state.sha256,
        });
    return found;
  }

  async forget(refs: readonly string[]): Promise<void> {
    for (const { uploadId } of await this.stored(refs))
      await this.#serial(uploadId, async () => {
        const { state, part } = this.#paths(uploadId);
        await rm(part, { force: true });
        await rm(state, { force: true });
      });
  }

  async #states(): Promise<readonly (readonly [string, UploadState])[]> {
    const names = await readdir(this.#options.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [] as string[];
      throw error;
    });
    const states: (readonly [string, UploadState])[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const uploadId = name.slice(0, -".json".length);
      const state = await this.#read(uploadId);
      if (state) states.push([uploadId, state]);
    }
    return states;
  }

  async kept(input: {
    readonly scope: { readonly ownerId: string };
    readonly deviceId: string;
    readonly requestId: string;
  }): Promise<DeviceChatFile | null> {
    return (await this.#read(deviceUploadId(input)))?.done ?? null;
  }

  async keep(input: {
    readonly ownerId: string;
    readonly source: string;
    readonly key: string;
    readonly threadId: string;
    readonly name: string;
    readonly bytes: Uint8Array;
  }): Promise<DeviceChatFile> {
    const uploadId = keptFileId(input);
    return this.#serial(uploadId, async () => {
      const existing = await this.#read(uploadId);
      if (existing?.done) return existing.done;
      await mkdir(this.#options.directory, { recursive: true, mode: 0o700 });
      const state: UploadState = {
        ownerId: input.ownerId,
        deviceId: input.source,
        threadId: input.threadId,
        name: chatFileName(input.name),
        bytes: input.bytes.byteLength,
        sha256: createHash("sha256").update(input.bytes).digest("hex"),
      };
      const { part } = this.#paths(uploadId);
      await writeFile(part, input.bytes, { mode: 0o600 });
      await this.#write(uploadId, state);
      return this.#finish(uploadId, state, part, (content) =>
        this.#options.protectOwnCard({ ownerId: input.ownerId, key: uploadId, content }),
      );
    });
  }

  async discard(input: {
    readonly ownerId: string;
    readonly source: string;
    readonly key: string;
  }): Promise<readonly string[]> {
    const uploadId = keptFileId(input);
    return this.#serial(uploadId, async () => {
      const state = await this.#read(uploadId);
      if (!state) return [];
      const { part, state: record } = this.#paths(uploadId);
      const paths = state.placedPaths ?? [];
      if (paths.length > 0)
        await this.#options.computer?.removePlacedFiles?.({
          ownerId: input.ownerId,
          paths,
          deadlineAt: new Date(this.#options.now().getTime() + PLACE_DEADLINE_MS).toISOString(),
        });
      await rm(part, { force: true });
      await rm(record, { force: true });
      return state.done
        ? [state.done.ref, ...(state.done.original === null ? [] : [state.done.original])]
        : [];
    });
  }

  async #finish(
    uploadId: string,
    state: UploadState,
    part: string,
    protectCard: (content: string) => Promise<string>,
  ): Promise<DeviceChatFile> {
    const original =
      state.bytes <= this.#options.originalBytes
        ? await this.#options.saveOriginal({
            ownerId: state.ownerId,
            key: uploadId,
            bytes: await readFile(part),
            mediaType: classifyThreadArtifact(state.name).mediaType,
          })
        : null;
    const { card, placed } = await this.#place(uploadId, state, part);
    const done: DeviceChatFile = {
      ref: await protectCard(card),
      original,
      name: state.name,
      bytes: state.bytes,
      kind: tagKind(placed),
      placed: placed !== null,
    };
    await this.#write(uploadId, {
      ...state,
      done,
      ...(placed
        ? { placedPaths: [placed.path, ...(placed.textPath === null ? [] : [placed.textPath])] }
        : {}),
    });
    await rm(part, { force: true });
    return done;
  }

  async #completeImage(
    input: DeviceChatFileComplete,
    state: UploadState,
    part: string,
  ): Promise<DeviceChatFile> {
    const bytes = await readFile(part);
    const mediaType = chatImageMediaType(bytes);
    if (!mediaType) {
      await rm(part, { force: true });
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_IMAGE_UNREADABLE, 415);
    }
    const ref = await this.#options.protectImage({
      authentication: input.authentication,
      idempotencyKey: `device-image:${input.uploadId}`,
      content: `data:${mediaType};base64,${bytes.toString("base64")}`,
    });
    const done: DeviceChatFile = {
      ref,
      original: null,
      name: state.name,
      bytes: state.bytes,
      kind: "image",
      placed: false,
    };
    await this.#write(input.uploadId, { ...state, done });
    await rm(part, { force: true });
    return done;
  }

  async #place(
    uploadId: string,
    state: UploadState,
    part: string,
  ): Promise<{ readonly card: string; readonly placed: ProductionComputerPlacedFile | null }> {
    const size = formatFileSize(state.bytes);
    const notPlaced = (reason: string) => ({
      card: renderPrompt(ATTACHED_FILE_NOT_PLACED, { size, reason }),
      placed: null,
    });
    const computer = this.#options.computer?.placeFile ? this.#options.computer : null;
    if (!computer?.placeFile) return notPlaced("COMPUTER_NOT_CONFIGURED");
    const grant = await this.#options.grant();
    if (!grant) return notPlaced("WORKSPACE_GRANT_UNAVAILABLE");
    try {
      const placed = await computer.placeFile({
        ownerId: state.ownerId,
        grant,
        uploadId,
        directory: path.posix.join("uploads", state.threadId),
        name: state.name,
        source: part,
        inlineTokens: this.#options.inlineTokens(),
        deadlineAt: new Date(this.#options.now().getTime() + PLACE_DEADLINE_MS).toISOString(),
      });
      return { card: renderChatFileCard({ grant, bytes: state.bytes, placed }), placed };
    } catch (error) {
      const code =
        typeof (error as { code?: unknown }).code === "string"
          ? (error as { code: string }).code
          : "COMPUTER_UNAVAILABLE";
      (this.#options.warn ?? ((event) => console.error(JSON.stringify(event))))({
        event: "chat.file.place_failed",
        uploadId,
        code,
        at: this.#options.now().toISOString(),
      });
      return notPlaced(code);
    }
  }
}

export function productionChatFiles(input: {
  readonly stateRoot: string;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threads: Pick<ThreadRepositoryPort, "read">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly admission: {
    protect(request: {
      readonly authentication: GatewayAuthenticationContext;
      readonly idempotencyKey: string;
      readonly content: string;
      readonly dataClassification: "private";
      readonly contentType: "text/x-himawari-attachment" | "text/x-himawari-image";
    }): Promise<{ readonly payloadRef: string }>;
  };
  readonly computer?: Pick<ProductionComputerTools, "placeFile" | "removePlacedFiles">;
  readonly grant: () => Promise<HostDirectoryGrant | null>;
  readonly contextWindow: number | undefined;
  readonly now: () => Date;
}): ProductionChatFiles {
  const { ownerId, agentId } = input;
  return new ProductionChatFiles({
    directory: path.join(input.stateRoot, "data", "chat-uploads"),
    threadExists: async (owner, threadId) =>
      owner === ownerId &&
      (await input.threads.read(
        ownerId,
        agentId,
        threadId as Parameters<ThreadRepositoryPort["read"]>[2],
      )) !== undefined,
    ...(input.computer ? { computer: input.computer } : {}),
    grant: input.grant,
    inlineTokens: () => chatFileInlineTokens(input.contextWindow),
    originalBytes: THREAD_ARTIFACT_COPY_LIMIT_BYTES,
    protectCard: async (request) =>
      (
        await input.admission.protect({
          ...request,
          dataClassification: "private",
          contentType: "text/x-himawari-attachment",
        })
      ).payloadRef,
    protectImage: async (request) =>
      (
        await input.admission.protect({
          ...request,
          dataClassification: "private",
          contentType: "text/x-himawari-image",
        })
      ).payloadRef,
    protectOwnCard: async (request) => {
      const ref = `payload:chat-file-card:${request.key}`;
      await putPayloadOnce(input.payloads, ref, () =>
        input.protector.protect({
          ownerId,
          agentId,
          ref,
          dataClassification: "private",
          contentType: ATTACHMENT_CONTENT_TYPE,
          plaintext: new TextEncoder().encode(request.content),
          createdAt: input.now().toISOString(),
        }),
      );
      return ref;
    },
    saveOriginal: async (request) => {
      const ref = `payload:chat-file:${createHash("sha256")
        .update(`${request.ownerId}\u0000${request.key}`)
        .digest("hex")}`;
      if (await input.payloads.get(ref as never)) return ref;
      await input.payloads.put(
        await input.protector.protect({
          ownerId,
          agentId,
          ref,
          dataClassification: "private",
          contentType: request.mediaType,
          plaintext: request.bytes,
          createdAt: input.now().toISOString(),
        }),
      );
      return ref;
    },
    now: input.now,
  });
}
