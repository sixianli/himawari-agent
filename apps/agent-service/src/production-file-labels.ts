import type {
  ClockPort,
  FileLabelStorePort,
  PayloadProtectorPort,
  PayloadStorePort,
  UnlabeledFile,
} from "@himawari-agent/application";
import {
  type RecordedClassification,
  sameClassification,
  storedClassification,
} from "@himawari-agent/application/runtime-port";
import type { FileRole, ThreadArtifactKind } from "@himawari-agent/application/thread-artifacts";
import { FILE_LABELS, TRUSTED_PROMPT_TEXTS } from "@himawari-agent/prompt-catalog";
import {
  type EgressPlaceholderKind,
  placeholderTable,
  restorePlaceholders,
} from "@himawari-agent/sensitive-capture";
import { fileOwnTitle, oneLineTitle } from "./file-own-title.js";
import type {
  MemoryBackgroundWork,
  MemoryWorkBacklog,
  MemoryWorkRequest,
  MemoryWorkScope,
} from "./production-memory-background.js";

const QUERY_LIMIT = 200;
const FILES_PER_CALL = 20;
const ASKED_CHARACTERS = 2_000;
const OPENING_CHARACTERS = 600;
const READ_BYTES_MAXIMUM = 2 * 1024 * 1024;
const TEXT_KINDS: ReadonlySet<ThreadArtifactKind> = new Set(["document", "code", "web", "data"]);

export const FILE_LABEL_OUTPUT_TOKENS_PER_FILE = 80;

export interface FileLabelCall {
  readonly threadId: string;
  readonly runId: string;
  readonly files: number;
}

export interface ProductionFileLabelsOptions {
  readonly labels: FileLabelStorePort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly assertActive: () => Promise<void>;
  readonly externalTag: () => Promise<(kind: EgressPlaceholderKind, value: string) => string>;
  readonly generate: (
    request: MemoryWorkRequest,
    prompt: string,
    call: FileLabelCall,
  ) => Promise<string>;
}

interface LookedAt {
  readonly file: UnlabeledFile;
  readonly ownTitle: string | null;
  readonly opening: string | null;
}

export interface ParsedFileLabel {
  readonly title: string | null;
  readonly role: FileRole;
}

export function fileLabelsPrompt(asked: string | null, files: readonly LookedAt[]): string {
  return `${FILE_LABELS.text}\n${JSON.stringify({
    asked: asked === null ? null : asked.slice(0, ASKED_CHARACTERS),
    files: files.map(({ file: { artifact }, ownTitle, opening }) => ({
      id: artifact.id,
      name: artifact.path.split("/").at(-1) || artifact.path,
      by: artifact.source === "upload" ? "owner" : "himawari",
      kind: artifact.kind,
      title: ownTitle,
      opening,
    })),
  })}`;
}

export function parseFileLabels(
  output: string,
  ids: readonly string[],
): ReadonlyMap<string, ParsedFileLabel> {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("FILE_LABELS_RESPONSE_INVALID");
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.slice(start, end + 1));
  } catch {
    throw new Error("FILE_LABELS_RESPONSE_INVALID");
  }
  const entries =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { files?: unknown }).files
      : undefined;
  if (!Array.isArray(entries)) throw new Error("FILE_LABELS_RESPONSE_INVALID");
  const wanted = new Set(ids);
  const labels = new Map<string, ParsedFileLabel>();
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, title, role } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !wanted.has(id) || labels.has(id)) continue;
    if (role !== "result" && role !== "working") continue;
    labels.set(id, { title: typeof title === "string" ? oneLineTitle(title) : null, role });
  }
  if (labels.size === 0) throw new Error("FILE_LABELS_RESPONSE_INVALID");
  return labels;
}

export class ProductionFileLabels implements MemoryBackgroundWork<"file-labels"> {
  readonly name = "file-labels" as const;
  readonly #options: ProductionFileLabelsOptions;
  #stopping = false;

  constructor(options: ProductionFileLabelsOptions) {
    this.#options = options;
  }

  stop(): void {
    this.#stopping = true;
  }

  async backlog(scope: MemoryWorkScope): Promise<MemoryWorkBacklog> {
    const waiting = await this.#options.labels.unlabeled({ ...scope, limit: QUERY_LIMIT });
    return {
      kind: "queue",
      count: waiting.length,
      oldestAt: waiting.at(-1)?.artifact.createdAt ?? null,
      more: waiting.length === QUERY_LIMIT,
    };
  }

  async run(request: MemoryWorkRequest): Promise<void> {
    const scope = { ownerId: request.ownerId, agentId: request.agentId };
    while (!this.#stopping) {
      const waiting = await this.#options.labels.unlabeled({ ...scope, limit: QUERY_LIMIT });
      const first = waiting[0];
      if (!first) return;
      const sameRound = waiting
        .filter(({ artifact }) => artifact.runId === first.artifact.runId)
        .slice(0, FILES_PER_CALL);
      await this.#label(request, sameRound);
    }
  }

  async #label(request: MemoryWorkRequest, files: readonly UnlabeledFile[]): Promise<void> {
    const looked = await Promise.all(files.map((file) => this.#look(request, file)));
    const ownPictures = looked.filter(
      ({ file: { artifact } }) => artifact.source === "upload" && artifact.kind === "image",
    );
    for (const { file } of ownPictures)
      await this.#record(request, file, { title: null, role: "result" });
    const asking = looked.filter((item) => !ownPictures.includes(item));
    const first = asking[0];
    if (!first) return;
    const classification: RecordedClassification = first.file.askedClassification ?? "private";
    const asked = await this.#asked(request, first.file);
    const prompt = fileLabelsPrompt(asked, asking);
    await this.#options.assertActive();
    const tag = await this.#options.externalTag();
    const generated = await this.#options.generate(
      { ...request, dataClassification: storedClassification(classification) },
      prompt,
      {
        threadId: first.file.artifact.threadId,
        runId: first.file.artifact.runId,
        files: asking.length,
      },
    );
    const table = placeholderTable(prompt, tag, {
      trusted: TRUSTED_PROMPT_TEXTS,
      jsonEmbedded: true,
    });
    const labels = parseFileLabels(
      generated,
      asking.map(({ file }) => file.artifact.id),
    );
    await this.#options.assertActive();
    for (const { file, ownTitle } of asking) {
      const label = labels.get(file.artifact.id);
      if (!label) continue;
      const named = label.title === null ? null : restorePlaceholders(label.title, table);
      await this.#record(request, file, {
        title: ownTitle ?? named,
        role: file.artifact.source === "upload" ? "result" : label.role,
      });
    }
  }

  async #record(scope: MemoryWorkScope, file: UnlabeledFile, label: ParsedFileLabel) {
    const { ownerId, agentId } = scope;
    const now = this.#options.clock.now();
    const titleRef = label.title === null ? null : `file-title:${file.artifact.id}`;
    if (titleRef !== null && !(await this.#options.payloads.get(titleRef as never)))
      await this.#options.payloads.put(
        await this.#options.protector.protect({
          ownerId,
          agentId,
          ref: titleRef,
          contentType: "text/plain",
          dataClassification: storedClassification(file.askedClassification ?? "private"),
          plaintext: new TextEncoder().encode(label.title ?? ""),
          createdAt: now,
        }),
      );
    await this.#options.labels.record({
      ownerId,
      agentId,
      label: { artifactId: file.artifact.id, titleRef, role: label.role },
      now,
    });
  }

  async #look(scope: MemoryWorkScope, file: UnlabeledFile): Promise<LookedAt> {
    const { artifact } = file;
    const unread = { file, ownTitle: null, opening: null };
    if (
      artifact.copyRef === null ||
      !TEXT_KINDS.has(artifact.kind) ||
      artifact.sizeBytes > READ_BYTES_MAXIMUM
    )
      return unread;
    const text = await this.#text(scope, artifact.copyRef).catch(() => null);
    if (text === null || text.includes("\0")) return unread;
    return {
      file,
      ownTitle: fileOwnTitle(artifact, text),
      opening: [...text.slice(0, OPENING_CHARACTERS * 2)].slice(0, OPENING_CHARACTERS).join(""),
    };
  }

  async #asked(scope: MemoryWorkScope, file: UnlabeledFile): Promise<string | null> {
    if (file.askedRef === null || file.askedClassification === null) return null;
    const payload = await this.#options.payloads.get(file.askedRef as never);
    if (
      !payload ||
      payload.contentType !== "text/plain" ||
      !sameClassification(payload.dataClassification, file.askedClassification)
    )
      return null;
    const { ownerId, agentId } = scope;
    return new TextDecoder().decode(
      await this.#options.protector.unprotect({ ownerId, agentId, payload }),
    );
  }

  async #text(scope: MemoryWorkScope, ref: string): Promise<string | null> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) return null;
    const { ownerId, agentId } = scope;
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await this.#options.protector.unprotect({ ownerId, agentId, payload }),
    );
  }
}
