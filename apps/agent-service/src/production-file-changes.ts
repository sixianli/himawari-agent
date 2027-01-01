import { createHash } from "node:crypto";
import path from "node:path";
import {
  type ActionLedgerEntry,
  type ActionLedgerStorePort,
  type ActionUndoPlan,
  type ActionUndoResult,
  type DataClassification,
  type HeldFileChange,
  type HostDirectoryGrant,
  type HostReadOnlyPort,
  type IdGeneratorPort,
  type PayloadProtectorPort,
  type PayloadRef,
  type PayloadStorePort,
  THREAD_ARTIFACT_LIST_LIMIT,
  type ThreadArtifact,
  type ThreadArtifactScope,
  type ThreadArtifactSource,
  type ThreadArtifactStorePort,
} from "@himawari-agent/application";
import {
  COMPUTER_HOME,
  COMPUTER_WORKSPACE,
  UNSAVED_COPIES_DIRECTORY,
} from "@himawari-agent/runtime-sandbox/computers";
import { isUndoEntryId } from "./action-undo-id.js";
import {
  DRAFT_RUN_END_CALL,
  type ProductionComputerFiles,
  type ProductionComputerFileWriter,
  type ProductionDraftHold,
  type ProductionDraftNews,
  type ProductionDraftSettled,
} from "./production-computer-tools.js";
import type { ProductionFileChangeNotes } from "./production-file-change-notes.js";
import {
  classifyThreadArtifact,
  ProductionThreadArtifacts,
  skipsThreadArtifact,
  THREAD_ARTIFACT_COPY_LIMIT_BYTES,
} from "./production-thread-artifacts.js";

export const FILE_CHANGE_CAPABILITY_REF = "workspace.file.change";
export const FILE_APPLY_CAPABILITY_REF = "workspace.file.apply";

type FileChangeKind = "created" | "modified" | "deleted";

const WORDING: Readonly<Record<FileChangeKind, { zh: string; en: string; ja: string }>> = {
  created: { zh: "新建了", en: "Created", ja: "作成：" },
  modified: { zh: "改了", en: "Changed", ja: "変更：" },
  deleted: { zh: "删了", en: "Deleted", ja: "削除：" },
};

const UNSAVED_COPIES = path.posix.join(
  COMPUTER_HOME,
  UNSAVED_COPIES_DIRECTORY,
  path.posix.relative(COMPUTER_HOME, COMPUTER_WORKSPACE),
);

export const FILE_CHANGE_CONFLICT_NOTE =
  "没有存进去：下面这些文件，在这次改动之前已经被别的任务或用户改过，为了不盖掉，这次的改动没有存。";
export const FILE_CHANGE_RETRY_NOTE = `这里的文件已经换成最新那份；这次改的那份放在 ${UNSAVED_COPIES} 下同样的路径里，可以对照。先重新读最新内容，在它上面再改一次；最后仍没改成，就在回答里明说。`;
export const FILE_CHANGE_WAIT_NOTE =
  "还有命令在跑，所以这里的文件还没换成最新那份。等命令结束，重新读一次最新内容再改；最后仍没改成，就在回答里明说。";
export const FILE_NEWS_NOTE =
  "别的任务或用户刚存过下面这些文件，这里已经换成最新那份；之前读到的内容不算数了，要改先重新读：";
export const FILE_NEWS_WAIT_NOTE =
  "别的任务或用户刚存过下面这些文件。还有命令在跑，所以这里看到的可能还是旧的，等命令结束再读、再改：";

export function newsNote({ latest, waiting }: ProductionDraftNews): string | null {
  const lines = [
    ...(latest.length > 0 ? [`${FILE_NEWS_NOTE}${latest.join("、")}`] : []),
    ...(waiting.length > 0 ? [`${FILE_NEWS_WAIT_NOTE}${waiting.join("、")}`] : []),
  ];
  return lines.length === 0 ? null : lines.join("\n\n");
}

export function fileChangeEntryId(runId: string, toolCallId: string, path: string): string {
  return `file-change:${createHash("sha256")
    .update(JSON.stringify([runId, toolCallId, path]))
    .digest("hex")
    .slice(0, 40)}`;
}

export function heldChangeId(runId: string, toolCallId: string, path: string): string {
  return `held-file:${createHash("sha256")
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

export const FILE_CHANGE_HELD_NOTE =
  "下面这些改动动到了用户已有的文件，要用户同意才生效，已经发给用户确认；现在真文件还是原样，先别当它已经改好或删掉：";

export function heldNote(settled: ProductionDraftSettled): string | null {
  const held = settled.changes.filter((change) => change.pending && !change.conflict);
  if (held.length === 0) return null;
  return `${FILE_CHANGE_HELD_NOTE}${held.map((change) => change.path).join("、")}`;
}

export interface FileChangeApprovalRequest {
  readonly runId: string;
  readonly toolCallId: string;
  readonly step: string;
  readonly path: string;
  readonly kind: "modified" | "deleted";
  readonly outsideRun: boolean;
  readonly askUntil: string;
  readonly dataClassification: DataClassification;
  readonly changedSince?: true;
}

export type FileChangeAsker = (request: FileChangeApprovalRequest) => Promise<string | null>;

export type HeldFileAnswer = "approved" | "denied" | "expired";

export function conflictNote(settled: ProductionDraftSettled): string | null {
  const conflicts = settled.changes.filter((change) => change.conflict);
  if (conflicts.length === 0) return null;
  const beyond = settled.unsavedBeyond ?? 0;
  const listed = `${conflicts.map((change) => change.path).join("、")}${
    beyond > 0 ? ` 等 ${conflicts.length + beyond} 个` : ""
  }`;
  const next = settled.unsavedWaits ? FILE_CHANGE_WAIT_NOTE : FILE_CHANGE_RETRY_NOTE;
  return `${FILE_CHANGE_CONFLICT_NOTE}${next}文件：${listed}`;
}

export interface FileChangeRunContext {
  readonly threadId: string;
  readonly dataClassification?: DataClassification;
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
  readonly files?: Pick<ProductionComputerFiles, "readChange" | "drop">;
}

export class ProductionFileChanges {
  readonly #scope: ThreadArtifactScope;
  readonly #store: ThreadArtifactStorePort;
  readonly #ledger: Pick<ActionLedgerStorePort, "record" | "settle" | "putAway">;
  readonly #ids: IdGeneratorPort;
  readonly #now: () => string;
  readonly #runs = new Map<string, FileChangeRunContext>();
  readonly #live = new Map<string, ReadonlyMap<string, ThreadArtifact>>();
  readonly #warn: (event: Record<string, unknown>) => void;
  readonly #ask: FileChangeAsker | undefined;
  readonly #outsideRun: (runId: string) => Promise<boolean>;
  readonly #notes: Pick<ProductionFileChangeNotes, "tell" | "tellUnsaved"> | undefined;

  constructor(options: {
    readonly scope: ThreadArtifactScope;
    readonly store: ThreadArtifactStorePort;
    readonly ledger: Pick<ActionLedgerStorePort, "record" | "settle" | "putAway">;
    readonly warn?: (event: Record<string, unknown>) => void;
    readonly ids: IdGeneratorPort;
    readonly now: () => string;
    readonly ask?: FileChangeAsker;
    readonly outsideRun?: (runId: string) => Promise<boolean>;
    readonly notes?: Pick<ProductionFileChangeNotes, "tell" | "tellUnsaved">;
  }) {
    this.#notes = options.notes;
    this.#scope = options.scope;
    this.#store = options.store;
    this.#ledger = options.ledger;
    this.#ids = options.ids;
    this.#now = options.now;
    this.#ask = options.ask;
    this.#outsideRun = options.outsideRun ?? (async () => false);
    this.#warn =
      options.warn ?? ((event: Record<string, unknown>) => console.error(JSON.stringify(event)));
  }

  async holdFor(runId: string): Promise<ProductionDraftHold | undefined> {
    if (!this.#ask) return undefined;
    const live = new Map<string, ThreadArtifact>();
    let before: string | null = null;
    do {
      const page = await this.#store.list({
        ...this.#scope,
        threadId: null,
        kind: null,
        latestOnly: true,
        search: null,
        before,
        limit: THREAD_ARTIFACT_LIST_LIMIT,
      });
      for (const artifact of page.items)
        if (artifact.deletedAt === null && !live.has(artifact.path))
          live.set(artifact.path, artifact);
      before = page.nextCursor;
    } while (before !== null);
    this.#live.set(runId, live);
    const paths = [...live.keys()];
    const own = new Set(
      (await this.#store.madeInSameMatter({ ...this.#scope, runId })).map(({ path }) => path),
    );
    return {
      remove: paths.filter((path) => !own.has(path)),
      modify: (await this.#outsideRun(runId)) ? paths : [],
    };
  }

  remember(runId: string, context: FileChangeRunContext): void {
    this.#runs.set(runId, context);
  }

  async closeRun(runId: string, files: ProductionComputerFiles): Promise<number> {
    const context = this.#runs.get(runId);
    try {
      const hold = await this.holdFor(runId);
      const settled = await files.close({
        ownerId: this.#scope.ownerId,
        runId,
        ...(hold ? { hold } : {}),
      });
      const unsaved = settled.changes
        .filter(
          (change) =>
            change.conflict && !change.path.startsWith("~/") && !skipsThreadArtifact(change.path),
        )
        .map((change) => change.path);
      if (!context) {
        if (settled.changes.length > 0)
          this.#warn({
            event: "computer.draft_unrecorded_changes",
            runId,
            changes: settled.changes.length,
            unsaved: unsaved.length,
            at: this.#now(),
          });
        return 0;
      }
      const recorded =
        settled.changes.length === 0
          ? 0
          : await this.record({
              ...context,
              runId,
              toolCallId: DRAFT_RUN_END_CALL,
              settled,
              reader: files.reader(
                this.#scope.ownerId,
                new Date(Date.parse(this.#now()) + 60_000).toISOString(),
              ),
              files,
            });
      await this.#notes?.tell(runId, context.threadId);
      if (unsaved.length > 0) await this.#notes?.tellUnsaved(runId, context.threadId, unsaved);
      return recorded;
    } finally {
      this.#runs.delete(runId);
      this.#live.delete(runId);
    }
  }

  async record(input: FileChangeRecording): Promise<number> {
    const scope = this.#scope;
    for (const change of input.settled.changes)
      if (change.pending && !change.conflict) await this.#propose(input, change);
    const kept = input.settled.changes.filter(
      (change) => !change.conflict && !change.pending && !skipsThreadArtifact(change.path),
    );
    const putAway = await this.#putAwayOwn(
      input,
      kept.flatMap((change) => (change.kind === "deleted" ? [change.path] : [])),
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
          beganFile: change.kind === "created",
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
        if (previous?.deletedAt !== null || previous === null || putAway.has(change.path)) continue;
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
      if (input.source === "web") continue;
      await this.#writeEntry(input, change.path, kind, undoable);
      recorded++;
    }
    return recorded;
  }

  async #putAwayOwn(
    input: Pick<FileChangeRecording, "runId" | "toolCallId">,
    removed: readonly string[],
  ): Promise<ReadonlySet<string>> {
    if (removed.length === 0) return new Set();
    const gone = new Set(removed);
    const own = (await this.#store.madeInSameMatter({ ...this.#scope, runId: input.runId })).filter(
      ({ path }) => gone.has(path),
    );
    if (own.length === 0) return new Set();
    const at = this.#now();
    await this.#ledger.putAway({
      ...this.#scope,
      ids: own.flatMap(({ path, writes }) =>
        writes.map(({ runId, toolCallId }) => fileChangeEntryId(runId, toolCallId, path)),
      ),
      at,
    });
    const paths = own.map(({ path }) => path);
    await this.#store.markDeleted({
      ...this.#scope,
      paths,
      deletedAt: at,
      runId: input.runId,
      toolCallId: input.toolCallId,
    });
    return new Set(paths);
  }

  async #propose(
    input: FileChangeRecording,
    change: ProductionDraftSettled["changes"][number],
  ): Promise<void> {
    const kind = change.kind === "deleted" ? "deleted" : "modified";
    const askUntil = input.settled.pendingUntil;
    const before = this.#live.get(input.runId)?.get(change.path) ?? null;
    const id = heldChangeId(input.runId, input.toolCallId, change.path);
    const drop = async (reason: string) => {
      this.#warn({
        event: "computer.draft_held_dropped",
        runId: input.runId,
        reason,
        at: this.#now(),
      });
      await input.files?.drop({
        ownerId: this.#scope.ownerId,
        runId: input.runId,
        path: change.path,
      });
    };
    if (!this.#ask || askUntil === null) return drop("no_approval");
    let proposedCopyRef: string | null = null;
    if (kind === "modified" && input.files) {
      const bytes = await input.files.readChange({
        ownerId: this.#scope.ownerId,
        runId: input.runId,
        path: change.path,
        maxBytes: THREAD_ARTIFACT_COPY_LIMIT_BYTES,
      });
      if (bytes)
        proposedCopyRef = (
          await input.saveCopy(
            `held-copy:${id}`,
            bytes,
            classifyThreadArtifact(change.path).mediaType,
          )
        ).ref;
    }
    const approvalId = await this.#ask({
      runId: input.runId,
      toolCallId: input.toolCallId,
      step: fileStep(change.path),
      path: change.path,
      kind,
      outsideRun: await this.#outsideRun(input.runId),
      askUntil,
      dataClassification: this.#runs.get(input.runId)?.dataClassification ?? "private",
    });
    if (approvalId === null) return drop("approval_refused");
    await this.#store.hold({
      ...this.#scope,
      change: {
        id,
        threadId: input.threadId,
        runId: input.runId,
        toolCallId: input.toolCallId,
        approvalId,
        path: change.path,
        kind,
        beforeArtifactId: before?.id ?? null,
        sha256Before: change.sha256Before,
        sha256After: kind === "modified" ? change.sha256After : null,
        sizeBytes: kind === "modified" ? change.sizeBytes : null,
        proposedCopyRef,
        createdAt: this.#now(),
        expiresAt: askUntil,
      },
    });
  }

  async answered(
    approvalId: string,
    answer: HeldFileAnswer,
    files: Pick<ProductionComputerFiles, "apply" | "drop">,
  ): Promise<HeldFileChange["state"] | null> {
    const held = await this.#store.held({ ...this.#scope, approvalId });
    if (!held || held.state !== "pending") return held?.state ?? null;
    const where = { ownerId: this.#scope.ownerId, runId: held.runId, path: held.path };
    const settle = async (state: Exclude<HeldFileChange["state"], "pending">) =>
      (await this.#store.settleHeld({ ...this.#scope, id: held.id, state, settledAt: this.#now() }))
        ?.state ?? state;
    if (answer !== "approved") {
      await files.drop(where);
      return settle(answer === "denied" ? "dropped" : "expired");
    }
    const applied = await files.apply(where);
    if (applied.outcome === "gone") return settle("expired");
    if (applied.outcome === "changed") {
      const state = await settle("changed");
      const reasked =
        applied.sha256Current === null ? null : await this.#askAgain(held, applied.sha256Current);
      if (reasked === null) await files.drop(where);
      return state;
    }
    const before = held.beforeArtifactId
      ? await this.#store.get({ ...this.#scope, id: held.beforeArtifactId })
      : null;
    const threadId = before?.threadId ?? held.threadId;
    const at = this.#now();
    if (held.kind === "deleted")
      await this.#store.markDeleted({
        ...this.#scope,
        paths: [held.path],
        deletedAt: at,
        runId: held.runId,
        toolCallId: held.toolCallId,
      });
    else {
      const { kind, mediaType } = classifyThreadArtifact(held.path);
      await this.#store.register({
        ...this.#scope,
        artifact: {
          id: this.#ids.next("thread-artifact"),
          threadId,
          runId: held.runId,
          toolCallId: held.toolCallId,
          source: before?.source === "upload" ? "edit" : (before?.source ?? "edit"),
          path: held.path,
          kind,
          mediaType,
          sizeBytes: held.sizeBytes ?? 0,
          sha256: held.sha256After,
          copyRef: held.proposedCopyRef,
          overlapped: false,
          createdAt: at,
        },
      });
    }
    const undoable =
      before !== null &&
      before.copyRef !== null &&
      before.sha256 === held.sha256Before &&
      (held.kind === "deleted" || held.proposedCopyRef !== null);
    await this.#writeEntry(
      {
        threadId: held.threadId,
        runId: held.runId,
        toolCallId: held.toolCallId,
        source: before?.source ?? "edit",
      },
      held.path,
      held.kind,
      undoable,
      { basis: "approved", basisRef: approvalId },
    );
    return settle("applied");
  }

  async #askAgain(held: HeldFileChange, sha256Current: string): Promise<string | null> {
    if (!this.#ask) return null;
    const now = await this.#store.latest({
      ...this.#scope,
      threadId: held.threadId,
      path: held.path,
    });
    const approvalId = await this.#ask({
      runId: held.runId,
      toolCallId: held.toolCallId,
      step: `${fileStep(held.path)}:${sha256Current.slice(0, 16)}`,
      path: held.path,
      kind: held.kind,
      outsideRun: await this.#outsideRun(held.runId),
      askUntil: held.expiresAt,
      dataClassification: this.#runs.get(held.runId)?.dataClassification ?? "private",
      changedSince: true,
    });
    if (approvalId === null) return null;
    await this.#store.hold({
      ...this.#scope,
      change: {
        ...held,
        id: heldChangeId(held.runId, held.toolCallId, `${held.path}\u0000${sha256Current}`),
        approvalId,
        beforeArtifactId: now?.id ?? null,
        sha256Before: sha256Current,
        createdAt: this.#now(),
      },
    });
    return approvalId;
  }

  async #writeEntry(
    input: Pick<FileChangeRecording, "threadId" | "runId" | "toolCallId" | "source">,
    path: string,
    kind: FileChangeKind,
    undoable: boolean,
    basis: { readonly basis: "policy" | "approved"; readonly basisRef: string | null } = {
      basis: "policy",
      basisRef: null,
    },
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
      basis: basis.basis,
      basisRef: basis.basisRef,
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

interface EffectiveChange {
  readonly runId: string | null;
  readonly toolCallId: string | null;
  readonly version: ThreadArtifact | null;
}

function effectiveChanges(history: readonly ThreadArtifact[]): readonly EffectiveChange[] {
  const versions = [...history].sort((left, right) => left.version - right.version);
  const changes: EffectiveChange[] = [];
  for (const [index, version] of versions.entries()) {
    if (version.source === "undo") changes.pop();
    else changes.push({ runId: version.runId, toolCallId: version.toolCallId, version });
    const next = versions[index + 1];
    const deletedHere =
      version.deletedAt !== null &&
      (next?.deletedAt !== version.deletedAt ||
        next.deletedRunId !== version.deletedRunId ||
        next.deletedToolCallId !== version.deletedToolCallId);
    if (!deletedHere) continue;
    if (isUndoEntryId(version.deletedToolCallId)) changes.pop();
    else
      changes.push({
        runId: version.deletedRunId,
        toolCallId: version.deletedToolCallId,
        version: null,
      });
  }
  return changes;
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

  async planUndo(entry: ActionLedgerEntry): Promise<ActionUndoPlan> {
    const path = entry.preview;
    if (path === null) return "gone";
    const states = effectiveChanges(
      await this.#store.versions({ ...this.#scope, threadId: entry.threadId, path }),
    );
    const latest = states.at(-1);
    if (latest?.runId !== entry.runId || latest.toolCallId !== entry.toolCallId) return "changed";
    const prior = states.at(-2)?.version ?? null;
    if (prior ? prior.copyRef === null : !latest.version) return "gone";
    const expected = latest.version?.sha256 ?? null;
    const writer = this.#writer(new Date(Date.parse(this.#now()) + this.#deadlineMs).toISOString());
    const target = prior?.sha256 ?? null;
    const verify = async () => {
      const actual = await writer.sha256(path);
      return actual === expected || actual === target ? null : "changed";
    };
    return {
      verify,
      apply: async (undoId) => {
        const blocked = await verify();
        if (blocked) return blocked;
        if (prior) return this.#restore(entry, undoId, prior, writer);
        await writer.remove(path);
        await this.#store.markDeleted({
          ...this.#scope,
          paths: [path],
          deletedAt: this.#now(),
          runId: entry.runId,
          toolCallId: undoId,
        });
        return "undone";
      },
    };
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
