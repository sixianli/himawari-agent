import { createHash } from "node:crypto";
import type {
  ActionLedgerEntry,
  ActionLedgerStorePort,
  ActionUndoResult,
  HostDirectoryGrant,
  HostReadOnlyPort,
  IdGeneratorPort,
  PayloadProtectorPort,
  PayloadRef,
  PayloadStorePort,
  ThreadArtifact,
  ThreadArtifactScope,
  ThreadArtifactSource,
  ThreadArtifactStorePort,
} from "@himawari-agent/application";
import {
  DRAFT_RUN_END_CALL,
  type ProductionComputerFiles,
  type ProductionComputerFileWriter,
  type ProductionDraftSettled,
} from "./production-computer-tools.js";
import {
  classifyThreadArtifact,
  ProductionThreadArtifacts,
  skipsThreadArtifact,
} from "./production-thread-artifacts.js";

export const FILE_CHANGE_CAPABILITY_REF = "workspace.file.change";

type FileChangeKind = "created" | "modified" | "deleted";

const WORDING: Readonly<Record<FileChangeKind, { zh: string; en: string; ja: string }>> = {
  created: { zh: "新建了", en: "Created", ja: "作成：" },
  modified: { zh: "改了", en: "Changed", ja: "変更：" },
  deleted: { zh: "删了", en: "Deleted", ja: "削除：" },
};

export const FILE_CHANGE_CONFLICT_NOTE =
  "下面这些文件在这一轮改的同时被别的轮改过，这一轮的改动没有收进真文件，真文件保持别的轮改完的样子。需要的话先重新读最新内容再改：";

export function fileChangeEntryId(runId: string, toolCallId: string, path: string): string {
  return `file-change:${createHash("sha256")
    .update(JSON.stringify([runId, toolCallId, path]))
    .digest("hex")
    .slice(0, 40)}`;
}

function fileStep(path: string): string {
  return `file:${createHash("sha256").update(path).digest("hex").slice(0, 32)}`;
}

function detail(kind: FileChangeKind, path: string) {
  const wording = WORDING[kind];
  return { zh: `${wording.zh} ${path}`, en: `${wording.en} ${path}`, ja: `${wording.ja}${path}` };
}

export function conflictNote(settled: ProductionDraftSettled): string | null {
  const conflicts = settled.changes.filter((change) => change.conflict);
  if (conflicts.length === 0) return null;
  return `${FILE_CHANGE_CONFLICT_NOTE}${conflicts.map((change) => change.path).join("、")}`;
}

export interface FileChangeRunContext {
  readonly threadId: string;
  readonly grant: HostDirectoryGrant;
  readonly source: ThreadArtifactSource;
  readonly saveCopy: FileChangeRecording["saveCopy"];
}

export interface FileChangeRecording {
  readonly threadId: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly source: ThreadArtifactSource;
  readonly grant: HostDirectoryGrant;
  readonly settled: ProductionDraftSettled;
  readonly reader: Pick<HostReadOnlyPort, "readFile" | "inspectEntry">;
  readonly saveCopy: (
    key: string,
    bytes: Uint8Array,
    mediaType: string,
  ) => Promise<{ readonly ref: string }>;
}

export class ProductionFileChanges {
  readonly #scope: ThreadArtifactScope;
  readonly #store: ThreadArtifactStorePort;
  readonly #ledger: Pick<ActionLedgerStorePort, "record" | "settle">;
  readonly #ids: IdGeneratorPort;
  readonly #now: () => string;
  readonly #runs = new Map<string, FileChangeRunContext>();
  readonly #warn: (event: Record<string, unknown>) => void;

  constructor(options: {
    readonly scope: ThreadArtifactScope;
    readonly store: ThreadArtifactStorePort;
    readonly ledger: Pick<ActionLedgerStorePort, "record" | "settle">;
    readonly warn?: (event: Record<string, unknown>) => void;
    readonly ids: IdGeneratorPort;
    readonly now: () => string;
  }) {
    this.#scope = options.scope;
    this.#store = options.store;
    this.#ledger = options.ledger;
    this.#ids = options.ids;
    this.#now = options.now;
    this.#warn =
      options.warn ?? ((event: Record<string, unknown>) => console.error(JSON.stringify(event)));
  }

  remember(runId: string, context: FileChangeRunContext): void {
    this.#runs.set(runId, context);
  }

  async closeRun(runId: string, files: ProductionComputerFiles): Promise<number> {
    const context = this.#runs.get(runId);
    this.#runs.delete(runId);
    const settled = await files.close({ ownerId: this.#scope.ownerId, runId });
    if (settled.changes.length === 0) return 0;
    if (!context) {
      this.#warn({
        event: "computer.draft_unrecorded_changes",
        runId,
        changes: settled.changes.length,
        at: this.#now(),
      });
      return 0;
    }
    return this.record({
      ...context,
      runId,
      toolCallId: DRAFT_RUN_END_CALL,
      settled,
      reader: files.reader(
        this.#scope.ownerId,
        new Date(Date.parse(this.#now()) + 60_000).toISOString(),
      ),
    });
  }

  async record(input: FileChangeRecording): Promise<number> {
    const scope = this.#scope;
    const kept = input.settled.changes.filter(
      (change) => !change.conflict && !skipsThreadArtifact(change.path),
    );
    const before = new Map<string, ThreadArtifact | null>();
    for (const change of kept)
      before.set(
        change.path,
        await this.#store.latest({ ...scope, threadId: input.threadId, path: change.path }),
      );
    const written = kept.filter((change) => change.kind !== "deleted");
    if (written.length > 0)
      await new ProductionThreadArtifacts({
        store: this.#store,
        files: input.reader,
        ids: this.#ids,
        now: this.#now,
      }).record({
        ...scope,
        threadId: input.threadId,
        runId: input.runId,
        toolCallId: input.toolCallId,
        source: input.source,
        grant: input.grant,
        candidates: written.map((change) => ({
          path: change.path,
          sizeBytes: change.sizeBytes,
          sha256: change.sha256After,
        })),
        overlapped: false,
        saveCopy: input.saveCopy,
      });
    const removed = kept.filter(
      (change) => change.kind === "deleted" && before.get(change.path)?.deletedAt === null,
    );
    if (removed.length > 0)
      await this.#store.markDeleted({
        ...scope,
        threadId: input.threadId,
        paths: removed.map((change) => change.path),
        deletedAt: this.#now(),
        runId: input.runId,
        toolCallId: input.toolCallId,
      });
    let recorded = 0;
    for (const change of kept) {
      const previous = before.get(change.path) ?? null;
      let kind: FileChangeKind;
      let undoable: boolean;
      if (change.kind === "deleted") {
        if (previous?.deletedAt !== null || previous === null) continue;
        kind = "deleted";
        undoable = previous.copyRef !== null && previous.sha256 === change.sha256Before;
      } else {
        const latest = await this.#store.latest({
          ...scope,
          threadId: input.threadId,
          path: change.path,
        });
        if (!latest || latest.runId !== input.runId || latest.toolCallId !== input.toolCallId)
          continue;
        const known = previous !== null && previous.deletedAt === null;
        if (change.kind === "modified" && !known) {
          kind = "modified";
          undoable = false;
        } else {
          kind = known ? "modified" : "created";
          undoable =
            !known || (previous.copyRef !== null && previous.sha256 === change.sha256Before);
        }
      }
      await this.#writeEntry(input, change.path, kind, undoable);
      recorded++;
    }
    return recorded;
  }

  async #writeEntry(
    input: FileChangeRecording,
    path: string,
    kind: FileChangeKind,
    undoable: boolean,
  ) {
    const at = this.#now();
    const step = fileStep(path);
    await this.#ledger.record({
      ...this.#scope,
      id: fileChangeEntryId(input.runId, input.toolCallId, path),
      runId: input.runId,
      toolCallId: input.toolCallId,
      step,
      threadId: input.threadId,
      tool: input.source,
      capabilityRef: FILE_CHANGE_CAPABILITY_REF,
      detail: detail(kind, path),
      title: null,
      preview: path,
      undo: undoable ? "program" : "none",
      createdAt: at,
      state: "started",
      basis: "policy",
      basisRef: null,
      holdUntil: null,
    });
    await this.#ledger.settle({
      ...this.#scope,
      runId: input.runId,
      toolCallId: input.toolCallId,
      step,
      state: "done",
      errorCode: null,
      at,
    });
  }
}

export class ProductionFileChangeUndo {
  readonly #scope: ThreadArtifactScope;
  readonly #store: ThreadArtifactStorePort;
  readonly #payloads: Pick<PayloadStorePort, "get">;
  readonly #protector: Pick<PayloadProtectorPort, "unprotect">;
  readonly #writer: (deadlineAt: string) => ProductionComputerFileWriter;
  readonly #ids: IdGeneratorPort;
  readonly #now: () => string;
  readonly #deadlineMs: number;

  constructor(options: {
    readonly scope: ThreadArtifactScope;
    readonly store: ThreadArtifactStorePort;
    readonly payloads: Pick<PayloadStorePort, "get">;
    readonly protector: Pick<PayloadProtectorPort, "unprotect">;
    readonly writer: (deadlineAt: string) => ProductionComputerFileWriter;
    readonly ids: IdGeneratorPort;
    readonly now: () => string;
    readonly deadlineMs: number;
  }) {
    this.#scope = options.scope;
    this.#store = options.store;
    this.#payloads = options.payloads;
    this.#protector = options.protector;
    this.#writer = options.writer;
    this.#ids = options.ids;
    this.#now = options.now;
    this.#deadlineMs = options.deadlineMs;
  }

  async undo(entry: ActionLedgerEntry, undoId: string): Promise<ActionUndoResult> {
    const path = entry.preview;
    if (path === null) return "gone";
    const versions = [
      ...(await this.#store.versions({ ...this.#scope, threadId: entry.threadId, path })),
    ].sort((left, right) => left.version - right.version);
    const writer = this.#writer(new Date(Date.parse(this.#now()) + this.#deadlineMs).toISOString());
    const made = versions.find(
      (version) => version.runId === entry.runId && version.toolCallId === entry.toolCallId,
    );
    const newest = versions.at(-1);
    if (made) {
      if (newest?.id !== made.id || made.deletedAt !== null) return "changed";
      if ((await writer.sha256(path)) !== made.sha256) return "changed";
      const prior = [...versions].reverse().find((version) => version.version < made.version);
      if (!prior || prior.deletedAt !== null) {
        await writer.remove(path);
        await this.#store.markDeleted({
          ...this.#scope,
          threadId: entry.threadId,
          paths: [path],
          deletedAt: this.#now(),
          runId: entry.runId,
          toolCallId: undoId,
        });
        return "undone";
      }
      return this.#restore(entry, undoId, prior, writer);
    }
    if (
      !newest ||
      newest.deletedRunId !== entry.runId ||
      newest.deletedToolCallId !== entry.toolCallId
    )
      return "changed";
    if ((await writer.sha256(path)) !== null) return "changed";
    return this.#restore(entry, undoId, newest, writer);
  }

  async #restore(
    entry: ActionLedgerEntry,
    undoId: string,
    version: ThreadArtifact,
    writer: ProductionComputerFileWriter,
  ): Promise<ActionUndoResult> {
    if (version.copyRef === null) return "gone";
    const payload = await this.#payloads.get(version.copyRef as PayloadRef);
    if (!payload) return "gone";
    const bytes = await this.#protector.unprotect({ ...this.#scope, payload });
    await writer.write(version.path, bytes);
    const { kind, mediaType } = classifyThreadArtifact(version.path);
    await this.#store.register({
      ...this.#scope,
      artifact: {
        id: this.#ids.next("thread-artifact"),
        threadId: entry.threadId,
        runId: entry.runId,
        toolCallId: undoId,
        source: "undo",
        path: version.path,
        kind,
        mediaType,
        sizeBytes: bytes.byteLength,
        sha256: version.sha256,
        copyRef: version.copyRef,
        overlapped: false,
        createdAt: this.#now(),
      },
    });
    return "undone";
  }
}
