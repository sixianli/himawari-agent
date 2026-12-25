import { createHash } from "node:crypto";
import type {
  ApprovalDisplayInput,
  ClockPort,
  JsonObject,
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadStorePort,
  RuntimeToolInvocation,
  RuntimeToolSettledResult,
  SubthreadRecord,
  SubthreadStorePort,
  ThreadCommandService,
  ToolActionRow,
  TrialEnding,
  TrialFile,
  TrialGivenFile,
  TrialRecord,
  TrialStorePort,
  UnfinishedTrial,
} from "@himawari-agent/application";
import {
  renderPrompt,
  SUBTHREAD_BRIEF,
  TRIAL_ACTION_RECORDED,
  TRIAL_NOTICE,
} from "@himawari-agent/prompt-catalog";
import { trialDraft } from "@himawari-agent/runtime-sandbox/computers";
import { putPayloadOnce } from "./payload-once.js";
import type { ProductionTrialFiles } from "./production-computer-tools.js";
import {
  INBOX_VERBATIM_CHARACTERS,
  type InboxSourceRegistry,
  type ProductionInbox,
} from "./production-inbox.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import { THREAD_ARTIFACT_COPY_LIMIT_BYTES } from "./production-thread-artifacts.js";
import {
  decodeSkillFiles,
  encodeSkillFiles,
  readSkillText,
  type SkillFile,
  skillDigest,
  skillText,
} from "./skill-package.js";

type Create = Parameters<ThreadCommandService["create"]>[0];

export const TRIAL_EVENT_KIND = "trial";
export const TRIAL_THREAD_PREFIX = "thread:trial:";
const BENCH_THREAD_PREFIX = "thread:trial-bench:";
const TRIAL_PRIORITY = 8;
const SWEEP_MS = 5_000;
const SWEEP_AFTER_FAILURE_MS = 60_000;
const REMEMBERED_RUNS = 200;
const TITLE_CHARACTERS = 20;
const MATTER_CHARACTERS = 60;
const EXPIRE_BATCH = 50;
const PREPARE_ATTEMPTS = 3;
const PATH_CHARACTERS = 4096;

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function trialThreadsOf(kind: string, key: string) {
  const id = digest([kind, key]);
  return {
    id,
    threadId: `${TRIAL_THREAD_PREFIX}${id}`,
    benchId: `${BENCH_THREAD_PREFIX}${id}`,
  } as const;
}

const inWorkspace = (path: string) =>
  path.length <= PATH_CHARACTERS &&
  !path.includes("\0") &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

export interface TrialBrief {
  readonly objective: string;
  readonly background: string;
  readonly doneWhen: string;
  readonly avoid: string;
  readonly deliver: string;
  readonly ownerWords: string;
}

export interface StartTrialInput {
  readonly key: string;
  readonly kind: string;
  readonly subject: { readonly ref: string; readonly version: string };
  readonly title: string;
  readonly brief: TrialBrief | { readonly text: string };
  readonly budgetMicros: number;
  readonly skill?: { readonly name: string; readonly files: readonly SkillFile[] | null };
  readonly files?: readonly { readonly path: string; readonly bytes: Uint8Array | null }[];
}

export interface TrialSkill {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly files: readonly SkillFile[];
  readonly digest: string;
}

export interface SkillInTrial {
  readonly name: string | null;
  readonly skill: TrialSkill | null;
}

export interface TrialRun {
  readonly threadId: string;
  readonly draft: string;
}

export interface TrialPlannedAction {
  readonly runId: string;
  readonly toolCallId: string;
  readonly step: string;
  readonly tool: string;
  readonly summary: string;
  readonly title: string | null;
  readonly preview: string | null;
  readonly arguments: JsonObject;
  readonly recordedAt: string;
}

export interface TrialReport {
  readonly trial: string;
  readonly runIds: readonly string[];
  readonly kind: string;
  readonly subject: { readonly ref: string; readonly version: string };
  readonly skill: {
    readonly name: string;
    readonly given: boolean;
    readonly read: boolean;
  } | null;
  readonly startedAt: string;
  readonly settledAt: string | null;
  readonly ending: TrialEnding | null;
  readonly returned: JsonObject | null;
  readonly spentMicros: number;
  readonly externalOrigins: readonly string[];
  readonly actions: readonly TrialPlannedAction[];
  readonly files: readonly {
    readonly path: string;
    readonly kind: TrialFile["kind"];
    readonly sizeBytes: number;
    readonly sha256: string | null;
    readonly saved: boolean;
  }[];
  readonly filesTruncated: boolean;
}

export class TrialError extends Error {
  readonly code: "TRIAL_INPUT_INVALID" | "TRIAL_NOT_FOUND" | "TRIAL_RECORD_MISSING";
  constructor(code: TrialError["code"]) {
    super(code);
    this.name = "TrialError";
    this.code = code;
  }
}

export interface ProductionTrialsOptions {
  readonly ownerId: OwnerRuleScope["ownerId"];
  readonly agentId: OwnerRuleScope["agentId"];
  readonly store: TrialStorePort;
  readonly subthreads: Pick<ProductionSubthreads, "stopTree">;
  readonly subthreadStore: Pick<
    SubthreadStorePort,
    "open" | "noteActivity" | "read" | "branchSpentMicros"
  >;
  readonly commands: Pick<ThreadCommandService, "create">;
  readonly threadOf: (runId: string) => Promise<string | null | undefined>;
  readonly externalOrigins: (threadId: string) => Promise<readonly string[]>;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly files?: ProductionTrialFiles;
  readonly sweepMs?: number;
  readonly onFailure?: (step: "prepare" | "submit" | "settle" | "sweep", error: unknown) => void;
}

type Listener = (threadId: string) => void;

export class ProductionTrials {
  readonly #options: ProductionTrialsOptions;
  readonly #runs = new Map<string, TrialRun | null>();
  readonly #listeners = new Map<string, Set<Listener>>();
  readonly #prepareFailures = new Map<string, number>();
  #inbox: Pick<ProductionInbox, "submit"> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #sweeping: Promise<void> | undefined;
  #again = false;
  #stopped = false;

  constructor(options: ProductionTrialsOptions) {
    this.#options = options;
  }

  get #scope() {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId };
  }

  attach(inbox: Pick<ProductionInbox, "submit">): void {
    this.#inbox = inbox;
  }

  registerSource(registry: InboxSourceRegistry): void {
    registry.register({
      kind: TRIAL_EVENT_KIND,
      describe: "一次试跑",
      externalContent: false,
      fromOwner: false,
      priority: TRIAL_PRIORITY,
      verbatim: true,
    });
  }

  onSettled(kind: string, listener: Listener): () => void {
    const listeners = this.#listeners.get(kind) ?? new Set<Listener>();
    listeners.add(listener);
    this.#listeners.set(kind, listeners);
    return () => listeners.delete(listener);
  }

  async start(input: StartTrialInput): Promise<string> {
    if (!Number.isSafeInteger(input.budgetMicros) || input.budgetMicros < 1)
      throw new TrialError("TRIAL_INPUT_INVALID");
    const wanted =
      "text" in input.brief
        ? input.brief.text.trim()
        : renderPrompt(SUBTHREAD_BRIEF, { ...input.brief });
    const brief = `${wanted}\n\n${TRIAL_NOTICE.text}`;
    if (wanted === "" || [...brief].length > INBOX_VERBATIM_CHARACTERS)
      throw new TrialError("TRIAL_INPUT_INVALID");
    if (input.skill?.files) {
      const { name, description } = readSkillText(skillText(input.skill.files));
      if (name !== input.skill.name || description === "")
        throw new TrialError("TRIAL_INPUT_INVALID");
    }
    const given = input.files ?? [];
    if (
      new Set(given.map(({ path }) => path)).size !== given.length ||
      !given.every(({ path }) => inWorkspace(path)) ||
      given.reduce((total, { bytes }) => total + (bytes?.byteLength ?? 0), 0) >
        THREAD_ARTIFACT_COPY_LIMIT_BYTES
    )
      throw new TrialError("TRIAL_INPUT_INVALID");
    const { id, threadId, benchId } = trialThreadsOf(input.kind, input.key);
    const now = this.#options.clock.now();
    const known = await this.#options.store.read({ ...this.#scope, threadId });
    if (known) return threadId;
    const briefRef = `trial-brief:${id}`;
    await this.#put(briefRef, brief);
    for (const created of [benchId, threadId])
      await this.#options.commands.create({
        ...(this.#scope as Pick<Create, "ownerId" | "agentId">),
        threadId: created as NonNullable<Create["threadId"]>,
        idempotencyKey: `trial:${created}`,
        origin: "think",
        resultRef: briefRef as Create["resultRef"],
      });
    await this.#options.subthreadStore.open({
      ...this.#scope,
      threadId,
      parentThreadId: benchId,
      maxLayers: 2,
      matter: [...input.title].slice(0, MATTER_CHARACTERS).join(""),
      title: [...input.title].slice(0, TITLE_CHARACTERS).join(""),
      openKey: id,
      openedByRunId: `trial:${id}`,
      openedByToolCallId: `trial:${id}`,
      briefRef,
      classification: "private",
      now,
    });
    await this.#options.subthreadStore.noteActivity({
      ...this.#scope,
      threadId,
      budgetMicros: input.budgetMicros,
      now,
    });
    const skillFiles = input.skill?.files ?? null;
    const skillRef = skillFiles ? `trial-skill:${id}` : null;
    if (skillFiles && skillRef) await this.#put(skillRef, encodeSkillFiles(skillFiles));
    const givenFiles: TrialGivenFile[] = [];
    for (const { path, bytes } of given) {
      const contentRef = bytes === null ? null : `trial-given:${digest([threadId, path])}`;
      if (bytes !== null && contentRef !== null)
        await this.#putBytes(contentRef, bytes, "application/octet-stream");
      givenFiles.push({ path, contentRef, sha256: bytes === null ? null : sha256(bytes) });
    }
    await this.#options.store.start({
      ...this.#scope,
      threadId,
      kind: input.kind,
      subjectRef: input.subject.ref,
      subjectVersion: input.subject.version,
      skillName: input.skill?.name ?? null,
      skillRef,
      givenFiles,
      startedAt: now,
    });
    this.wake();
    return threadId;
  }

  async stop(threadId: string): Promise<void> {
    if (!(await this.#options.store.read({ ...this.#scope, threadId })))
      throw new TrialError("TRIAL_NOT_FOUND");
    await this.#options.subthreads.stopTree(threadId);
    this.wake();
  }

  async of(runId: string): Promise<TrialRun | undefined> {
    const known = this.#runs.get(runId);
    if (known !== undefined) return known ?? undefined;
    const threadId = await this.#options.threadOf(runId);
    if (threadId === undefined) return undefined;
    let run: TrialRun | null = null;
    if (threadId?.startsWith(TRIAL_THREAD_PREFIX)) {
      if (!(await this.#options.store.read({ ...this.#scope, threadId })))
        throw new TrialError("TRIAL_RECORD_MISSING");
      run = Object.freeze({ threadId, draft: trialDraft(threadId) });
    }
    this.#runs.set(runId, run);
    if (this.#runs.size > REMEMBERED_RUNS)
      this.#runs.delete(this.#runs.keys().next().value as string);
    return run ?? undefined;
  }

  async skillIn(runId: string): Promise<SkillInTrial | undefined> {
    const run = await this.of(runId);
    if (!run) return undefined;
    const trial = await this.#options.store.read({ ...this.#scope, threadId: run.threadId });
    if (!trial) throw new TrialError("TRIAL_RECORD_MISSING");
    const name = trial.skillName;
    if (trial.skillRef === null || name === null) return { name, skill: null };
    const stored = await this.#text(trial.skillRef);
    if (stored === undefined) throw new TrialError("TRIAL_RECORD_MISSING");
    const files = decodeSkillFiles(stored);
    const { title, description } = readSkillText(skillText(files));
    return {
      name,
      skill: Object.freeze({
        name,
        title,
        description,
        files,
        digest: skillDigest(files),
      }),
    };
  }

  async noteSkillRead(runId: string): Promise<void> {
    const run = await this.of(runId);
    if (!run) return;
    await this.#options.store.noteSkillRead({
      ...this.#scope,
      threadId: run.threadId,
      now: this.#options.clock.now(),
    });
  }

  async recordAction(
    run: TrialRun,
    invocation: RuntimeToolInvocation,
    row: ToolActionRow | undefined,
    extras: {
      readonly step?: string;
      readonly display?: () => Promise<ApprovalDisplayInput>;
    } = {},
  ): Promise<RuntimeToolSettledResult> {
    const { runId, toolCallId } = invocation;
    const step = extras.step ?? "";
    const tool = row?.tool ?? invocation.capabilityRef;
    const shown = await extras.display?.();
    const summary = row?.detail(invocation.arguments, "zh") ?? tool;
    const detailRef = `trial-action:${digest([runId, toolCallId, step])}`;
    await this.#put(
      detailRef,
      JSON.stringify({
        summary,
        title: shown?.displayTitle ?? null,
        preview: shown?.bodyPreview ?? null,
        arguments: invocation.arguments,
      }),
    );
    await this.#options.store.recordAction({
      ...this.#scope,
      threadId: run.threadId,
      runId,
      toolCallId,
      step,
      tool,
      detailRef,
      recordedAt: this.#options.clock.now(),
    });
    return {
      dispatchState: "accepted",
      outcome: "succeeded",
      resultRef: null,
      errorCode: null,
      externalActionId: null,
      modelContent: JSON.stringify({
        done: false,
        recorded: true,
        note: renderPrompt(TRIAL_ACTION_RECORDED, { detail: shown?.displayTitle ?? summary }),
      }),
    };
  }

  async read(threadId: string): Promise<TrialReport | undefined> {
    const trial = await this.#options.store.read({ ...this.#scope, threadId });
    return trial ? this.#report(trial) : undefined;
  }

  async listBySubject(kind: string, subjectRef: string): Promise<readonly TrialReport[]> {
    const trials = await this.#options.store.listBySubject({ ...this.#scope, kind, subjectRef });
    return Promise.all(trials.map((trial) => this.#report(trial)));
  }

  async fileContent(threadId: string, path: string): Promise<Uint8Array | undefined> {
    const file = (await this.#options.store.listFiles({ ...this.#scope, threadId })).find(
      (candidate) => candidate.path === path,
    );
    if (!file || file.contentRef === null) return undefined;
    return this.#bytes(file.contentRef);
  }

  async expire(settledBefore: string): Promise<number> {
    let removed = 0;
    for (;;) {
      const batch = await this.#options.store.expire({
        ...this.#scope,
        settledBefore,
        limit: EXPIRE_BATCH,
      });
      removed += batch;
      if (batch < EXPIRE_BATCH) return removed;
    }
  }

  async #report(trial: TrialRecord): Promise<TrialReport> {
    const { threadId } = trial;
    const scoped = { ...this.#scope, threadId };
    const [runIds, subthread, spentMicros, externalOrigins, actions, files] = await Promise.all([
      this.#options.store.listRuns(scoped),
      this.#options.subthreadStore.read(scoped),
      this.#options.subthreadStore.branchSpentMicros(scoped),
      this.#options.externalOrigins(threadId),
      this.#options.store.listActions(scoped),
      this.#options.store.listFiles(scoped),
    ]);
    const returned = subthread?.resultRef ? await this.#text(subthread.resultRef) : undefined;
    return Object.freeze({
      trial: threadId,
      runIds,
      kind: trial.kind,
      subject: Object.freeze({ ref: trial.subjectRef, version: trial.subjectVersion }),
      skill:
        trial.skillName === null
          ? null
          : Object.freeze({
              name: trial.skillName,
              given: trial.skillRef !== null,
              read: trial.skillReadAt !== null,
            }),
      startedAt: trial.startedAt,
      settledAt: trial.settledAt,
      ending: trial.ending,
      returned: returned === undefined ? null : (JSON.parse(returned) as JsonObject),
      spentMicros,
      externalOrigins,
      actions: Object.freeze(
        await Promise.all(
          actions.map(async ({ detailRef, ...action }) =>
            Object.freeze({
              ...action,
              ...(JSON.parse((await this.#text(detailRef)) ?? "{}") as Pick<
                TrialPlannedAction,
                "summary" | "title" | "preview" | "arguments"
              >),
            }),
          ),
        ),
      ),
      files: Object.freeze(
        files.map(({ contentRef, ...file }) =>
          Object.freeze({ ...file, saved: contentRef !== null }),
        ),
      ),
      filesTruncated: trial.filesTruncated,
    });
  }

  wake(): void {
    if (this.#stopped) return;
    if (this.#sweeping) {
      this.#again = true;
      return;
    }
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#sweeping = this.#sweep()
      .catch((error: unknown) => {
        this.#options.onFailure?.("sweep", error);
        return SWEEP_AFTER_FAILURE_MS;
      })
      .then((next) => {
        this.#sweeping = undefined;
        if (this.#stopped) return;
        if (this.#again) {
          this.#again = false;
          this.wake();
        } else if (next !== undefined) {
          this.#timer = setTimeout(() => this.wake(), next);
          this.#timer.unref?.();
        }
      });
  }

  stopAccepting(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  async close(): Promise<void> {
    this.stopAccepting();
    await this.#sweeping;
  }

  async #sweep(): Promise<number | undefined> {
    const unfinished = await this.#options.store.listUnfinished(this.#scope);
    if (unfinished.length === 0) return undefined;
    const every = this.#options.sweepMs ?? SWEEP_MS;
    let next = every;
    for (const trial of unfinished) {
      if (trial.work !== "over" && trial.settledAt === null) {
        const subthread = await this.#subthread(trial);
        if (trial.work === "underway" || subthread?.status === "open") continue;
      }
      try {
        await this.#finish(trial);
      } catch (error) {
        next = SWEEP_AFTER_FAILURE_MS;
        this.#options.onFailure?.("settle", error);
      }
    }
    if (unfinished.some((trial) => trial.work === "underway")) return next;
    for (const trial of unfinished) {
      if (trial.work !== "unqueued" || (await this.#subthread(trial))?.status !== "open") continue;
      try {
        if (await this.#prepared(trial)) await this.#submit(trial);
        else await this.#finish(trial, "unprepared");
      } catch (error) {
        next = SWEEP_AFTER_FAILURE_MS;
        this.#options.onFailure?.("submit", error);
      }
      break;
    }
    return next;
  }

  #subthread(trial: TrialRecord): Promise<SubthreadRecord | undefined> {
    return this.#options.subthreadStore.read({ ...this.#scope, threadId: trial.threadId });
  }

  async #prepared({ threadId }: TrialRecord): Promise<boolean> {
    const given = await this.#options.store.listGivenFiles({ ...this.#scope, threadId });
    if (given.length === 0) return true;
    try {
      if (!this.#options.files) throw new Error("TRIAL_FILES_UNAVAILABLE");
      for (const { path, contentRef } of given) {
        const bytes = contentRef === null ? null : await this.#bytes(contentRef);
        if (bytes === undefined) throw new TrialError("TRIAL_RECORD_MISSING");
        await this.#options.files.put({ ...this.#draft(threadId), path, bytes });
      }
      this.#prepareFailures.delete(threadId);
      return true;
    } catch (error) {
      const failures = (this.#prepareFailures.get(threadId) ?? 0) + 1;
      if (failures >= PREPARE_ATTEMPTS) {
        this.#prepareFailures.delete(threadId);
        this.#options.onFailure?.("prepare", error);
        return false;
      }
      this.#prepareFailures.set(threadId, failures);
      throw error;
    }
  }

  #draft(threadId: string) {
    return { ownerId: this.#options.ownerId, draft: trialDraft(threadId) };
  }

  async #submit(trial: UnfinishedTrial): Promise<void> {
    if (!this.#inbox) throw new Error("TRIAL_INBOX_UNAVAILABLE");
    const subthread = await this.#subthread(trial);
    const text = subthread ? await this.#text(subthread.briefRef) : undefined;
    if (text === undefined) throw new TrialError("TRIAL_RECORD_MISSING");
    const submitted = await this.#inbox.submit({
      sourceKind: TRIAL_EVENT_KIND,
      sourceRef: `brief:${trial.threadId}`,
      sourceVersion: "1",
      summary: text,
      externalContent: false,
      threadId: trial.threadId,
      subthreadId: null,
    });
    if (!submitted.accepted) throw new Error("TRIAL_NOT_QUEUED");
  }

  async #finish(trial: UnfinishedTrial, unprepared?: "unprepared"): Promise<void> {
    const { threadId } = trial;
    const draft = this.#draft(threadId);
    if (trial.settledAt === null) {
      const subthread = await this.#subthread(trial);
      const ending: TrialEnding =
        unprepared ??
        (subthread?.status === "returned"
          ? "returned"
          : subthread?.status === "stopped"
            ? "stopped"
            : subthread?.budgetHitAt
              ? "over_budget"
              : "unreturned");
      const { files, truncated } = unprepared
        ? { files: [], truncated: false }
        : await this.#collect(threadId, draft);
      await this.#options.store.settle({
        ...this.#scope,
        threadId,
        ending,
        files,
        filesTruncated: truncated,
        now: this.#options.clock.now(),
      });
      for (const listener of this.#listeners.get(trial.kind) ?? []) listener(threadId);
    }
    if ((await this.#subthread(trial))?.status === "open")
      await this.#options.subthreads.stopTree(threadId);
    await this.#options.files?.drop(draft);
    await this.#options.store.noteDraftDropped({
      ...this.#scope,
      threadId,
      now: this.#options.clock.now(),
    });
  }

  async #collect(
    threadId: string,
    draft: { readonly ownerId: string; readonly draft: string },
  ): Promise<{ readonly files: readonly TrialFile[]; readonly truncated: boolean }> {
    if (!this.#options.files) return { files: [], truncated: false };
    const { changes, truncated } = await this.#options.files.inspect(draft);
    const given = new Map(
      (await this.#options.store.listGivenFiles({ ...this.#scope, threadId })).map((file) => [
        file.path,
        file.sha256,
      ]),
    );
    const files: TrialFile[] = [];
    let room = THREAD_ARTIFACT_COPY_LIMIT_BYTES;
    for (const change of changes) {
      const as = given.get(change.path);
      if (as !== undefined && as === (change.kind === "deleted" ? null : change.sha256)) continue;
      const bytes =
        change.kind === "deleted" || change.sizeBytes > room
          ? null
          : await this.#options.files.read({ ...draft, path: change.path, maxBytes: room });
      const contentRef = bytes === null ? null : `trial-file:${digest([threadId, change.path])}`;
      if (bytes !== null && contentRef !== null) {
        await this.#putBytes(contentRef, bytes, "application/octet-stream");
        room -= bytes.byteLength;
      }
      files.push({ ...change, contentRef });
    }
    return { files, truncated };
  }

  async #bytes(ref: string): Promise<Uint8Array | undefined> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) return undefined;
    return this.#options.protector.unprotect({ ...this.#scope, payload });
  }

  async #text(ref: string): Promise<string | undefined> {
    const bytes = await this.#bytes(ref);
    return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
  }

  #put(ref: string, value: string): Promise<void> {
    return this.#putBytes(ref, new TextEncoder().encode(value), "text/plain");
  }

  #putBytes(ref: string, plaintext: Uint8Array, contentType: string): Promise<void> {
    return putPayloadOnce(this.#options.payloads, ref, () =>
      this.#options.protector.protect({
        ...this.#scope,
        ref,
        contentType,
        dataClassification: "private",
        plaintext,
        createdAt: this.#options.clock.now(),
      }),
    );
  }
}
