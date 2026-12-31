import { createHash } from "node:crypto";
import type {
  CancelCoordinatedRunInput,
  ClockPort,
  DataClassification,
  DecisionLedgerPort,
  PayloadProtectorPort,
  PayloadStorePort,
  RunCheckpointStore,
  RunLifecyclePort,
  StoredChangesPort,
  StoredInboxEvent,
  ThreadCommandService,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import {
  INBOX_LOOP_DEFAULTS,
  storedChangeAfter,
  threadCommandFingerprint,
} from "@himawari-agent/application";
import { chatAppProof, storedClassification } from "@himawari-agent/application/runtime-port";
import {
  INBOX_DEVICE_LATE_READS_PREFACE,
  INBOX_EVENT_ENTRY,
  INBOX_EVENTS_ASK_BATCH,
  INBOX_EVENTS_ASK_ONE,
  INBOX_EVENTS_PREFACE,
  INBOX_HAND_OVER_PREFACE,
  INBOX_MAC_BACK_PREFACE,
  INBOX_OWN_WORK_ASK,
  INBOX_OWN_WORK_SOURCE,
  INBOX_OWNER_ACTION_PREFACE,
  INBOX_OWNER_MAIL_AGAIN,
  INBOX_OWNER_MAIL_PREFACE,
  INBOX_PHONE_CALL_PREFACE,
  INBOX_SUBTHREAD_RESULTS_PREFACE,
  INBOX_UNTOLD_RESULTS_PREFACE,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import {
  type ContextExternalContent,
  INBOX_EVENT_MESSAGE_PREFIX,
  inboxEventOrigin,
} from "./context-external-content.js";
import { putPayloadOnce } from "./payload-once.js";
import { isApprovalAnswerEvent } from "./production-approval-answers.js";
import { BROWSER_HAND_OVER_EVENT_KIND } from "./production-browser-hand-overs.js";
import { DEVICE_LATE_READ_EVENT_KIND } from "./production-device-late-reads.js";
import type { MakeWayAfter } from "./production-inbox-composition.js";
import type {
  InboxDelivery,
  InboxDeliveryEvent,
  InboxDeliveryResult,
} from "./production-inbox-worker.js";
import {
  BROWSER_MAC_AWAY_EVENT_KIND,
  BROWSER_MAC_BACK_EVENT_KIND,
} from "./production-mac-chrome-cards.js";
import type { ProductionMainThread } from "./production-main-thread.js";
import { OWED_EVENT_KIND, OWED_LOOKBACK_EVENT_KIND } from "./production-owed.js";
import { OWN_MAIL_OWNER_EVENT_KIND } from "./production-own-mailbox.js";
import type { ProductionOwnerLetters } from "./production-owner-letters.js";
import { isOwnerMessageEvent, type ProductionOwnerMessages } from "./production-owner-messages.js";
import { PHONE_CALL_EVENT_KIND } from "./production-phone-call-results.js";
import {
  isReminderEvent,
  type ProductionReminderInbox,
  REMINDER_EVENT_KIND,
} from "./production-reminder-inbox.js";
import { REVIEW_EVENT_KIND } from "./production-reviews.js";
import {
  MAIN_NOTE_EVENT_KIND,
  PROJECT_WORDS_EVENT_KIND,
  type ProductionSubthreads,
  SUBTHREAD_CONTINUE_EVENT_KIND,
  SUBTHREAD_EVENT_KIND,
} from "./production-subthreads.js";
import { TOOL_RECOVERED_EVENT_KIND } from "./production-tool-recovery.js";
import { UNTOLD_RESULTS_EVENT_KIND } from "./production-untold-results.js";

type Admission = Parameters<ThreadCommandService["admitOwnerMessage"]>[0];
type OwnerId = Admission["ownerId"];
type AgentId = Admission["agentId"];
type ThreadId = Admission["threadId"];
type RunId = NonNullable<Admission["runId"]>;

const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const OWN_QUESTION_KINDS: ReadonlySet<string> = new Set([
  REVIEW_EVENT_KIND,
  OWED_EVENT_KIND,
  TOOL_RECOVERED_EVENT_KIND,
  OWED_LOOKBACK_EVENT_KIND,
]);
const LOOK_ANYWAY_MS = 30_000;
const BETWEEN_LOOKS_MS = 250;
const ADMIT_ATTEMPTS = 3;
const LETTER_UNOPENED = "letter_unopened";
const INBOX_RUN_PREFIX = "run:inbox:";
const DAY_MS = 86_400_000;
const REMINDER_GRACE_MS = 90_000;

export const isInboxRun = (runId: string): boolean => runId.startsWith(INBOX_RUN_PREFIX);

export interface InboxRunEvent {
  readonly entryId: string;
  readonly sourceKind: string;
  readonly sourceRef: string;
  readonly sourceVersion: string;
  readonly createdAt: string;
}

export interface InboxRun {
  readonly threadId: string;
  readonly runId: string;
  readonly events: readonly InboxRunEvent[];
  readonly answering?: boolean;
}

export class InboxRunRegistry {
  readonly #runs = new Map<string, InboxRun>();
  readonly #told = new Set<string>();

  open(run: InboxRun): void {
    this.#runs.set(run.runId, Object.freeze({ ...run, events: Object.freeze([...run.events]) }));
  }

  close(runId: string): void {
    this.#runs.delete(runId);
    this.#told.delete(runId);
  }

  noteTold(runId: string): void {
    if (this.#runs.has(runId)) this.#told.add(runId);
  }

  get(runId: string): InboxRun | undefined {
    return this.#runs.get(runId);
  }

  quiet(runId: string): boolean {
    const run = this.#runs.get(runId);
    return run !== undefined && run.answering !== true;
  }

  mayStaySilent(runId: string): boolean {
    const run = this.#runs.get(runId);
    return (
      run !== undefined &&
      (run.answering !== true ||
        this.#told.has(runId) ||
        run.events.every(({ sourceKind }) => sourceKind === DEVICE_LATE_READ_EVENT_KIND))
    );
  }

  talkOnly(runId: string): boolean {
    const run = this.#runs.get(runId);
    return run?.events.every(isUntoldResults) ?? false;
  }
}

function isUntoldResults({ sourceKind }: { readonly sourceKind: string }): boolean {
  return sourceKind === UNTOLD_RESULTS_EVENT_KIND;
}

function searchTextOf(events: readonly InboxDeliveryEvent[]): string {
  return events.map(({ summary }) => summary).join("\n\n");
}

export function spokenDecisionId(entryId: string): string {
  return `inbox:${entryId}`.slice(0, 128);
}

export function decisionDurationMs(from: string, to: string): number {
  const elapsed = Date.parse(to) - Date.parse(from);
  return Number.isFinite(elapsed) ? Math.min(Math.max(0, elapsed), DAY_MS) : 0;
}

function neutralized(text: string): string {
  return text.replaceAll("</outside-events>", "‹/outside-events›");
}

function batchKey(events: readonly InboxDeliveryEvent[]): string {
  return createHash("sha256")
    .update(JSON.stringify(events.map(({ entry }) => [entry.id, entry.attempts])))
    .digest("hex")
    .slice(0, 32);
}

function names(events: readonly InboxDeliveryEvent[], earlier: RunId | undefined) {
  const runId = earlier ?? (`${INBOX_RUN_PREFIX}${batchKey(events)}` as RunId);
  const key = runId.slice(INBOX_RUN_PREFIX.length);
  return { key, runId, contentRef: `inbox-message:${key}` };
}

type OwnWork = ReadonlyMap<string, { readonly basis: string }>;

const ANSWERED_KINDS: readonly { readonly kind: string; readonly preface: string }[] = [
  { kind: SUBTHREAD_EVENT_KIND, preface: INBOX_SUBTHREAD_RESULTS_PREFACE.text },
  { kind: BROWSER_HAND_OVER_EVENT_KIND, preface: INBOX_HAND_OVER_PREFACE.text },
  { kind: BROWSER_MAC_AWAY_EVENT_KIND, preface: INBOX_HAND_OVER_PREFACE.text },
  { kind: BROWSER_MAC_BACK_EVENT_KIND, preface: INBOX_MAC_BACK_PREFACE.text },
  { kind: OWN_MAIL_OWNER_EVENT_KIND, preface: INBOX_OWNER_MAIL_PREFACE.text },
  { kind: PHONE_CALL_EVENT_KIND, preface: INBOX_PHONE_CALL_PREFACE.text },
  { kind: DEVICE_LATE_READ_EVENT_KIND, preface: INBOX_DEVICE_LATE_READS_PREFACE.text },
  { kind: UNTOLD_RESULTS_EVENT_KIND, preface: INBOX_UNTOLD_RESULTS_PREFACE.text },
];

function answeredPrefaces(events: readonly InboxDeliveryEvent[], own: OwnWork): readonly string[] {
  const asked = new Set(
    events.filter(({ entry }) => !own.has(entry.id)).map(({ entry }) => entry.sourceKind),
  );
  const named = new Set(
    ANSWERED_KINDS.filter(({ kind }) => asked.has(kind)).map(({ preface }) => preface),
  );
  const unnamedFromOwner = events.some(
    ({ entry, source }) =>
      source.fromOwner && !ANSWERED_KINDS.some(({ kind }) => kind === entry.sourceKind),
  );
  return [...named, ...(unnamedFromOwner ? [INBOX_OWNER_ACTION_PREFACE.text] : [])];
}

const isOwnerLetter = ({ entry }: InboxDeliveryEvent): boolean =>
  entry.sourceKind === OWN_MAIL_OWNER_EVENT_KIND;

export function answersOwner(
  events: readonly InboxDeliveryEvent[],
  own: OwnWork = new Map(),
): boolean {
  return answeredPrefaces(events, own).length > 0;
}

export function inboxEventsMessage(
  events: readonly InboxDeliveryEvent[],
  answering = false,
  own: OwnWork = new Map(),
): string {
  const outside = events.filter(
    ({ entry }) => !OWN_QUESTION_KINDS.has(entry.sourceKind) && !own.has(entry.id),
  );
  const ask = answering
    ? undefined
    : outside.length > 1
      ? INBOX_EVENTS_ASK_BATCH.text
      : outside.length === 1
        ? INBOX_EVENTS_ASK_ONE.text
        : undefined;
  return [
    ...(answering ? answeredPrefaces(events, own) : [INBOX_EVENTS_PREFACE.text]),
    ...(ask ? [ask] : []),
    ...(own.size > 0 ? [INBOX_OWN_WORK_ASK.text] : []),
    ...events.map((event) => {
      const thought = own.get(event.entry.id);
      return renderPrompt(INBOX_EVENT_ENTRY, {
        eventId: event.entry.id,
        source: neutralized(
          thought ? renderPrompt(INBOX_OWN_WORK_SOURCE, thought) : event.source.describe,
        ),
        summary: neutralized(
          isOwnerLetter(event) && event.entry.failures > 0
            ? `${INBOX_OWNER_MAIL_AGAIN.text}\n${event.summary}`
            : event.summary,
        ),
      });
    }),
  ].join("\n\n");
}

export interface InboxDeliveryOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly mainThread: Pick<ProductionMainThread, "ensure">;
  readonly threads: Pick<
    ThreadRepositoryPort,
    "read" | "listRuns" | "readRunThought" | "makeWay" | "listSetAside" | "setRunAside"
  >;
  readonly commands: Pick<ThreadCommandService, "admitOwnerMessage">;
  readonly runs: Pick<RunLifecyclePort, "readRun">;
  readonly ledger: Pick<DecisionLedgerPort, "recordSpoken">;
  readonly externalContent: Pick<ContextExternalContent, "mark">;
  readonly handedBack?: (runId: RunId, approvalId: string) => Promise<void>;
  readonly macBack?: (runId: RunId, approvalId: string) => Promise<void>;
  readonly registry: InboxRunRegistry;
  readonly searchTexts: Pick<Map<string, string>, "set" | "delete">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly cancelRun?: (
    input: Pick<CancelCoordinatedRunInput, "runId" | "command">,
  ) => Promise<void>;
  readonly subthreads?: Pick<
    ProductionSubthreads,
    | "open"
    | "subthreadMessage"
    | "overBudget"
    | "afterRun"
    | "awaitingApproval"
    | "listAwaitingApproval"
    | "approvalSettled"
    | "originOfWork"
    | "isProjectLine"
    | "settleProjectRuns"
  >;
  readonly steerRun?: (runId: string, ref: string, text: string, fromAbove: boolean) => boolean;
  readonly checkpoints?: Pick<RunCheckpointStore, "read">;
  readonly reminders?: Pick<ProductionReminderInbox, "ensureTold">;
  readonly reminderGraceMs?: number;
  readonly approvalWaitMs?: number;
  readonly makeWayAfter?: MakeWayAfter;
  readonly eventsHeldBack?: () => boolean;
  readonly madeWay?: () => void;
  readonly ownerMessages?: Pick<ProductionOwnerMessages, "deliver">;
  readonly ownerLetters?: Pick<ProductionOwnerLetters, "unopened" | "tellUndone">;
  readonly wakeRuns: () => void;
  readonly changes: StoredChangesPort;
  readonly lookAnywayMs?: number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}

const inTheWay = (run: { readonly status: string; readonly setAside: boolean }): boolean =>
  !TERMINAL.has(run.status) && !run.setAside;

const TOLD_BY_OWNER: ReadonlySet<string> = new Set([
  MAIN_NOTE_EVENT_KIND,
  PROJECT_WORDS_EVENT_KIND,
]);

const projectLineMessage = (events: readonly InboxDeliveryEvent[]): string =>
  events.map(({ summary }) => summary).join("\n\n");

const subthreadEvents = (events: readonly InboxDeliveryEvent[]) =>
  events.map(({ entry, summary }) => ({
    sourceKind: entry.sourceKind,
    sourceRef: entry.sourceRef,
    text: summary,
  }));

export class ProductionInboxDelivery implements InboxDelivery {
  readonly #options: InboxDeliveryOptions;
  readonly #waiting = new Set<() => void>();
  readonly #tended = new Set<string>();

  constructor(options: InboxDeliveryOptions) {
    this.#options = options;
  }

  ownerSpoke(): void {
    for (const wake of [...this.#waiting]) wake();
  }

  async #untilChanged(version: number, signal: AbortSignal, withinMs?: number): Promise<void> {
    const { changes, lookAnywayMs = LOOK_ANYWAY_MS, sleep } = this.#options;
    const atMostMilliseconds = Math.min(lookAnywayMs, withinMs ?? lookAnywayMs);
    const nudged = new AbortController();
    const wake = () => nudged.abort();
    const either = AbortSignal.any([signal, nudged.signal]);
    this.#waiting.add(wake);
    try {
      if (sleep) await sleep(atMostMilliseconds, either);
      else {
        await storedChangeAfter({ changes, version, atMostMilliseconds, signal: either });
        await defaultSleep(Math.min(atMostMilliseconds, BETWEEN_LOOKS_MS), either);
      }
    } catch (error) {
      if (signal.aborted || !nudged.signal.aborted) throw error;
    } finally {
      this.#waiting.delete(wake);
    }
    signal.throwIfAborted();
  }

  async deliver(input: {
    readonly threadId: string | null;
    readonly fromOwner: boolean;
    readonly events: readonly InboxDeliveryEvent[];
    readonly noteRun: (runId: string) => Promise<void>;
    readonly signal: AbortSignal;
  }): Promise<InboxDeliveryResult> {
    const { events, noteRun, signal } = input;
    const first = events[0];
    if (!first)
      return { status: "handled", outcome: "empty", reasonCode: "no_events", runId: null };
    const ownerMessages = this.#options.ownerMessages;
    if (
      input.fromOwner &&
      ownerMessages &&
      input.threadId !== null &&
      events.every(({ entry }) => isOwnerMessageEvent(entry.sourceKind))
    )
      return ownerMessages.deliver({ threadId: input.threadId, events, signal });
    if (input.fromOwner && events.every(({ entry }) => isApprovalAnswerEvent(entry.sourceKind)))
      return this.#approvalAnswers(input.threadId, events, signal);
    const ownerId = this.#options.ownerId as OwnerId;
    const agentId = this.#options.agentId as AgentId;
    const main = await this.#options.mainThread.ensure();
    if (input.threadId !== null && input.threadId !== main)
      return this.#deliverToSubthread(input.threadId as ThreadId, events, noteRun, signal);
    const earlier = await this.#earlierRun(events);
    if (earlier === undefined) {
      const busy = await this.#options.threads.listRuns(ownerId, agentId, main, {
        unfinished: true,
      });
      if (busy.some(inTheWay)) return { status: "yield" };
    }
    const { key, runId, contentRef } = names(events, earlier);
    const own = await this.#ownWork(events);
    const answering = answersOwner(events, own);
    const run: InboxRun = {
      threadId: main,
      runId,
      answering,
      events: events.map(({ entry }) => ({
        entryId: entry.id,
        sourceKind: entry.sourceKind,
        sourceRef: entry.sourceRef,
        sourceVersion: entry.sourceVersion,
        createdAt: entry.createdAt,
      })),
    };
    this.#options.registry.open(run);
    this.#options.searchTexts.set(runId, searchTextOf(events));
    try {
      if (earlier === undefined) {
        const classification = await this.#writeMessage(
          contentRef,
          inboxEventsMessage(events, answering, own),
        );
        await noteRun(runId);
        await this.#continueHandOver(runId, events);
        await this.#admit(main, key, events, runId, contentRef, classification, true, answering);
      }
      await this.#markOutside(runId, events);
      this.#options.wakeRuns();
      let status: string;
      try {
        status = await this.#await(main, runId, contentRef, signal, true, false, () =>
          this.#remind(run),
        );
      } catch (error) {
        await this.#remind(run).catch(() => undefined);
        throw error;
      }
      const reminded = await this.#remind(run);
      if (status !== "completed") {
        if (reminded && run.events.every(isReminderEvent))
          return {
            status: "handled",
            outcome: "reminder_fallback",
            reasonCode: `run_${status}`,
            runId,
          };
        if (run.events.every(isUntoldResults))
          return { status: "handled", outcome: "untold", reasonCode: `run_${status}`, runId };
        return { status: "retry", reasonCode: `run_${status}`, runId };
      }
      const unopened = await this.#unopenedLetters(runId, events);
      if (unopened.length === events.length)
        return { status: "retry", reasonCode: LETTER_UNOPENED, runId };
      if (answering)
        return {
          status: "handled",
          outcome: "answered",
          reasonCode: "answered_owner",
          runId,
          ...(unopened.length > 0
            ? { unfinished: { entryIds: unopened, reasonCode: LETTER_UNOPENED } }
            : {}),
        };
      const told = await this.#recordSilence(run);
      return {
        status: "handled",
        outcome: told ? "told" : "silent",
        reasonCode: told ? "told_owner" : "kept_silent",
        runId,
      };
    } finally {
      this.#options.registry.close(runId);
      this.#options.searchTexts.delete(runId);
    }
  }

  async #unopenedLetters(
    runId: RunId,
    events: readonly InboxDeliveryEvent[],
  ): Promise<readonly string[]> {
    const letters = events.filter(isOwnerLetter);
    if (letters.length === 0 || !this.#options.ownerLetters) return [];
    const unopened = new Set(
      await this.#options.ownerLetters.unopened(
        runId,
        letters.map(({ entry }) => entry.sourceRef),
      ),
    );
    return letters
      .filter(({ entry }) => unopened.has(entry.sourceRef))
      .map(({ entry }) => entry.id);
  }

  async gaveUp(input: { readonly entry: StoredInboxEvent; readonly runId: string }): Promise<void> {
    if (input.entry.sourceKind !== OWN_MAIL_OWNER_EVENT_KIND) return;
    await this.#options.ownerLetters?.tellUndone({
      threadId: await this.#options.mainThread.ensure(),
      runId: input.runId,
      mailId: input.entry.sourceRef,
    });
  }

  async #ownWork(events: readonly InboxDeliveryEvent[]): Promise<OwnWork> {
    const own = new Map<string, { readonly basis: string }>();
    for (const { entry } of events) {
      if (entry.sourceKind !== SUBTHREAD_EVENT_KIND || entry.subthreadId === null) continue;
      const origin = await this.#options.subthreads?.originOfWork(entry.subthreadId);
      if (origin?.startedBy === "self") own.set(entry.id, { basis: origin.basis });
    }
    return own;
  }

  async #remind(run: InboxRun): Promise<boolean> {
    const reminders = this.#options.reminders;
    if (!reminders) return false;
    for (const event of run.events.filter(isReminderEvent))
      await reminders.ensureTold({ threadId: run.threadId, runId: run.runId, event });
    return true;
  }

  async #deliverToSubthread(
    threadId: ThreadId,
    events: readonly InboxDeliveryEvent[],
    noteRun: (runId: string) => Promise<void>,
    signal: AbortSignal,
  ): Promise<InboxDeliveryResult> {
    if (this.#tended.has(threadId))
      return this.#deliverToOpenSubthread(threadId, events, noteRun, signal, true);
    this.#tended.add(threadId);
    try {
      return await this.#deliverToOpenSubthread(threadId, events, noteRun, signal, false);
    } finally {
      this.#tended.delete(threadId);
    }
  }

  async #deliverToOpenSubthread(
    threadId: ThreadId,
    events: readonly InboxDeliveryEvent[],
    noteRun: (runId: string) => Promise<void>,
    signal: AbortSignal,
    tended: boolean,
  ): Promise<InboxDeliveryResult> {
    const subthreads = this.#options.subthreads;
    if (!subthreads || !(await subthreads.open(threadId)))
      return { status: "handled", outcome: "closed", reasonCode: "subthread_closed", runId: null };
    const projectLine = await subthreads.isProjectLine(threadId);
    const earlier = await this.#earlierRun(events);
    if (earlier === undefined) {
      const busy = await this.#options.threads.listRuns(
        this.#options.ownerId as OwnerId,
        this.#options.agentId as AgentId,
        threadId,
        { unfinished: true },
      );
      const working = busy.find((run) => !TERMINAL.has(run.status));
      if (working) return this.#joinRun(projectLine, working.runId, events);
      if (tended) return { status: "yield" };
      if (await subthreads.overBudget(threadId))
        return {
          status: "handled",
          outcome: "over_budget",
          reasonCode: "subthread_over_budget",
          runId: null,
        };
    }
    const { key, runId, contentRef } = names(events, earlier);
    this.#options.searchTexts.set(runId, searchTextOf(events));
    let status: string;
    try {
      if (earlier === undefined) {
        const classification = await this.#writeMessage(
          contentRef,
          projectLine
            ? projectLineMessage(events)
            : subthreads.subthreadMessage(subthreadEvents(events)),
        );
        await noteRun(runId);
        await this.#continueHandOver(runId, events);
        await this.#admit(threadId, key, events, runId, contentRef, classification, false, false);
      }
      await this.#markOutside(runId, events);
      this.#options.wakeRuns();
      if (projectLine)
        return {
          status: "handled",
          outcome: "started",
          reasonCode: "project_line_started",
          runId,
        };
      status = await this.#await(threadId, runId, contentRef, signal, false, true);
    } finally {
      this.#options.searchTexts.delete(runId);
    }
    if (status === "awaiting_approval") {
      await subthreads.awaitingApproval({ threadId, runId });
      return {
        status: "handled",
        outcome: "awaiting_approval",
        reasonCode: "subthread_awaiting_approval",
        runId,
      };
    }
    const cutOff = status === "failed" && (await this.#cutOff(runId));
    if (status !== "completed" && !cutOff)
      return (await subthreads.open(threadId))
        ? { status: "retry", reasonCode: `run_${status}` }
        : { status: "handled", outcome: "closed", reasonCode: "subthread_closed", runId };
    const ending = await subthreads.afterRun({ threadId, runId, cutOff });
    return {
      status: "handled",
      outcome: ending === "settled" ? "delivered" : ending,
      reasonCode: cutOff ? "subthread_cut_off" : "subthread_ran",
      runId,
    };
  }

  async #joinRun(
    projectLine: boolean,
    runId: RunId,
    events: readonly InboxDeliveryEvent[],
  ): Promise<InboxDeliveryResult> {
    const continues = events.every(
      ({ entry }) => entry.sourceKind === SUBTHREAD_CONTINUE_EVENT_KIND,
    );
    const heard = continues
      ? projectLine
      : this.#options.steerRun?.(
          runId,
          `subthread:${batchKey(events)}`,
          projectLine
            ? projectLineMessage(events)
            : (this.#options.subthreads?.subthreadMessage(subthreadEvents(events)) ?? ""),
          events.every(({ entry }) => TOLD_BY_OWNER.has(entry.sourceKind)),
        );
    if (!heard) return { status: "yield" };
    await this.#markOutside(runId, events);
    return { status: "handled", outcome: "joined", reasonCode: "subthread_joined", runId };
  }

  async #approvalAnswers(
    threadId: string | null,
    events: readonly InboxDeliveryEvent[],
    signal: AbortSignal,
  ): Promise<InboxDeliveryResult> {
    const runIds = [...new Set(events.map(({ entry }) => entry.sourceRef))] as RunId[];
    const subthreads = this.#options.subthreads;
    const subthread = threadId !== null && subthreads ? await subthreads.open(threadId) : undefined;
    let last: RunId | null = null;
    for (const runId of runIds) {
      last = runId;
      let resumed = false;
      const approval = this.#approvalWait();
      for (;;) {
        const version = this.#options.changes.version();
        const stored = await this.#options.runs.readRun(runId);
        const status = stored?.run.status;
        if (status === undefined || TERMINAL.has(status)) break;
        if (status !== "awaiting_approval") resumed = true;
        else if (resumed) break;
        if (resumed && !subthread) break;
        if (approval.tooLong(status)) throw new Error("INBOX_APPROVAL_WAIT_EXCEEDED");
        await this.#untilChanged(version, signal);
      }
      if (!subthread || !subthreads) continue;
      const stored = await this.#options.runs.readRun(runId);
      const status = stored?.run.status;
      if (status === "awaiting_approval") {
        await subthreads.awaitingApproval({ threadId: subthread.threadId, runId });
        continue;
      }
      await subthreads.approvalSettled(subthread.threadId);
      const cutOff = status === "failed" && (await this.#cutOff(runId));
      if (status === "completed" || cutOff)
        await subthreads.afterRun({ threadId: subthread.threadId, runId, cutOff });
    }
    return {
      status: "handled",
      outcome: "resumed",
      reasonCode: "approval_answered",
      runId: last,
    };
  }

  async sweep(): Promise<number | null> {
    const nextInMs = await this.#makeWay();
    await this.#sweepSubthreads();
    return nextInMs;
  }

  async #makeWay(): Promise<number | null> {
    const after = this.#options.makeWayAfter;
    if (!after) return null;
    const { setAside, nextInMs } = await this.#options.threads.makeWay({
      ownerId: this.#options.ownerId as OwnerId,
      agentId: this.#options.agentId as AgentId,
      mainThreadId: await this.#options.mainThread.ensure(),
      now: this.#options.clock.now(),
      ...after,
      reminderKinds: [REMINDER_EVENT_KIND],
      eventsHeldBack: this.#options.eventsHeldBack?.() ?? false,
    });
    if (setAside.length > 0) this.#options.madeWay?.();
    return nextInMs;
  }

  async #sweepSubthreads(): Promise<void> {
    const subthreads = this.#options.subthreads;
    if (!subthreads) return;
    for (const subthread of await subthreads.listAwaitingApproval()) {
      const runId = subthread.approvalRunId;
      if (runId === null) continue;
      const stored = await this.#options.runs.readRun(runId as RunId);
      if (stored && !TERMINAL.has(stored.run.status)) continue;
      await subthreads.approvalSettled(subthread.threadId);
      const status = stored?.run.status;
      const cutOff = status === "failed" && (await this.#cutOff(runId as RunId));
      if (status === "completed" || cutOff)
        await subthreads.afterRun({ threadId: subthread.threadId, runId, cutOff });
    }
  }

  async settleProjects(): Promise<void> {
    await this.#options.subthreads?.settleProjectRuns((runId) => this.#answer(runId as RunId));
  }

  async #answer(runId: RunId): Promise<string | undefined> {
    const stored = await this.#options.checkpoints?.read(runId);
    const output = stored?.checkpoint.output;
    const payload =
      output && "contentRef" in output
        ? await this.#options.payloads.get(output.contentRef)
        : undefined;
    if (!payload) return undefined;
    return new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#options.protector.unprotect({
        ownerId: this.#options.ownerId as OwnerId,
        agentId: this.#options.agentId as AgentId,
        payload,
      }),
    );
  }

  async #earlierRun(events: readonly InboxDeliveryEvent[]): Promise<RunId | undefined> {
    const runId = events[0]?.entry.runId as RunId | null | undefined;
    if (!runId || !isInboxRun(runId)) return undefined;
    return (await this.#options.runs.readRun(runId)) ? runId : undefined;
  }

  async #cutOff(runId: RunId): Promise<boolean> {
    const stored = await this.#options.checkpoints?.read(runId);
    return stored?.checkpoint.diagnosticCode === "RUN_EXECUTION_DEADLINE_EXCEEDED";
  }

  async #continueHandOver(runId: RunId, events: readonly InboxDeliveryEvent[]): Promise<void> {
    for (const { entry } of events)
      if (entry.sourceKind === BROWSER_HAND_OVER_EVENT_KIND && entry.sourceVersion === "approved")
        await this.#options.handedBack?.(runId, entry.sourceRef);
      else if (entry.sourceKind === BROWSER_MAC_BACK_EVENT_KIND)
        await this.#options.macBack?.(runId, entry.sourceRef);
  }

  async #markOutside(runId: RunId, events: readonly InboxDeliveryEvent[]): Promise<void> {
    for (const kind of new Set(
      events.filter(({ entry }) => entry.externalContent).map(({ entry }) => entry.sourceKind),
    ))
      await this.#options.externalContent.mark(runId, inboxEventOrigin(kind));
  }

  async #writeMessage(ref: string, message: string) {
    const { payloads, protector, clock } = this.#options;
    const classification: DataClassification = "private";
    if (!(await payloads.get(ref as never)))
      await payloads.put(
        await protector.protect({
          ownerId: this.#options.ownerId as OwnerId,
          agentId: this.#options.agentId as AgentId,
          ref,
          contentType: "text/plain",
          dataClassification: classification,
          plaintext: new TextEncoder().encode(message),
          createdAt: clock.now(),
        }),
      );
    return classification;
  }

  async #admit(
    threadId: ThreadId,
    key: string,
    events: readonly InboxDeliveryEvent[],
    runId: RunId,
    contentRef: string,
    dataClassification: Admission["dataClassification"],
    internal: boolean,
    visibleAnswer: boolean,
  ): Promise<void> {
    const ownerId = this.#options.ownerId as OwnerId;
    const agentId = this.#options.agentId as AgentId;
    const kind = events[0]?.entry.sourceKind ?? "inbox";
    const outside = events.some(({ entry }) => entry.externalContent);
    const chatApp = internal ? events[0]?.entry.chatApp : undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt < ADMIT_ATTEMPTS; attempt += 1) {
      const thread = await this.#options.threads.read(ownerId, agentId, threadId);
      if (!thread) throw new Error("INBOX_THREAD_MISSING");
      try {
        await this.#options.commands.admitOwnerMessage({
          triggerSource: outside ? "external_event" : "schedule",
          ...(internal ? { internal: true as const } : {}),
          ...(internal && visibleAnswer ? { visibleAnswer: true as const } : {}),
          ownerId,
          agentId,
          threadId,
          expectedThreadRevision: thread.revision,
          sessionId: `session:inbox:${key}` as Admission["sessionId"],
          idempotencyKey: `inbox-run:${key}`,
          contentRef: contentRef as never,
          sourceProofRef: chatApp ? chatAppProof(chatApp, `inbox:${key}`) : `inbox:${key}`,
          dataClassification,
          resultRef: contentRef as never,
          messageId: `${INBOX_EVENT_MESSAGE_PREFIX}${kind}:${key}` as NonNullable<
            Admission["messageId"]
          >,
          turnId: `turn:inbox:${key}` as NonNullable<Admission["turnId"]>,
          runId,
          occurredAt: this.#options.clock.now(),
        });
        return;
      } catch (error) {
        lastError = error;
        if ((error as { readonly code?: unknown }).code !== "PORT_CONFLICT") throw error;
      }
    }
    throw lastError;
  }

  async #await(
    threadId: ThreadId,
    runId: RunId,
    contentRef: string,
    signal: AbortSignal,
    forMain: boolean,
    parkOnApproval = false,
    whenSlow?: () => Promise<unknown>,
  ): Promise<string> {
    const cancel = () =>
      this.#options.cancelRun
        ? this.#options
            .cancelRun({
              runId,
              command: {
                idempotencyKey: `inbox-cancel:${runId}` as never,
                commandFingerprint: threadCommandFingerprint({ type: "inbox.cancel", runId }),
                payloadRef: contentRef as never,
              },
            })
            .then(
              () => true,
              () => false,
            )
        : Promise.resolve(false);
    const slowAt = Date.now() + (this.#options.reminderGraceMs ?? REMINDER_GRACE_MS);
    let slow = whenSlow;
    const approval = this.#approvalWait();
    for (;;) {
      const version = this.#options.changes.version();
      if (slow && Date.now() >= slowAt) {
        const late = slow;
        slow = undefined;
        await late().catch(() => undefined);
      }
      const stored = await this.#options.runs.readRun(runId);
      if (stored && TERMINAL.has(stored.run.status)) return stored.run.status;
      if (parkOnApproval && stored?.run.status === "awaiting_approval") return stored.run.status;
      if (forMain && (await this.#ownerWaiting(threadId)) && !(await this.#madeWay(runId)))
        await this.#makeWayForOwner(runId);
      if (approval.tooLong(stored?.run.status)) {
        await cancel();
        return "approval_overdue";
      }
      await this.#untilChanged(
        version,
        signal,
        slow ? Math.max(1, slowAt - Date.now()) : undefined,
      );
    }
  }

  #approvalWait(): { tooLong(status: string | undefined): boolean } {
    const limitMs = this.#options.approvalWaitMs ?? INBOX_LOOP_DEFAULTS.runTimeoutMinutes * 60_000;
    let since: number | undefined;
    return {
      tooLong: (status) => {
        if (status !== "awaiting_approval") {
          since = undefined;
          return false;
        }
        since ??= Date.now();
        return Date.now() - since >= limitMs;
      },
    };
  }

  async #madeWay(runId: RunId): Promise<boolean> {
    const aside = await this.#options.threads.listSetAside({
      ownerId: this.#options.ownerId as OwnerId,
      agentId: this.#options.agentId as AgentId,
      runIds: [runId],
    });
    return aside.length > 0;
  }

  async #makeWayForOwner(runId: RunId): Promise<void> {
    const setAside = await this.#options.threads.setRunAside({
      ownerId: this.#options.ownerId as OwnerId,
      agentId: this.#options.agentId as AgentId,
      runId,
      reason: "owner_message",
      now: this.#options.clock.now(),
    });
    if (setAside) this.#options.madeWay?.();
  }

  async #ownerWaiting(main: ThreadId): Promise<boolean> {
    const runs = await this.#options.threads.listRuns(
      this.#options.ownerId as OwnerId,
      this.#options.agentId as AgentId,
      main,
      { unfinished: true },
    );
    return runs.some(inTheWay);
  }

  async #recordSilence(run: InboxRun): Promise<boolean> {
    const { ledger, clock } = this.#options;
    const ownerId = this.#options.ownerId as OwnerId;
    const agentId = this.#options.agentId as AgentId;
    const now = clock.now();
    const reasonRef = await this.#thoughtCopy(run);
    let told = false;
    for (const event of run.events) {
      const written = await ledger.recordSpoken({
        id: spokenDecisionId(event.entryId),
        ownerId,
        agentId,
        scenario: event.sourceKind,
        decidedAt: now,
        verdict: "silent",
        reasonCode: "kept_silent",
        subjectRef: event.entryId,
        runId: run.runId,
        messageId: null,
        reasonRef,
        pushSourceKey: null,
        sourceIds: [event.sourceRef],
        durationMs: decisionDurationMs(event.createdAt, now),
      });
      if (!written) told = true;
    }
    return told;
  }

  async #thoughtCopy(run: InboxRun): Promise<string | null> {
    const { payloads, protector, threads, clock } = this.#options;
    const ownerId = this.#options.ownerId as OwnerId;
    const agentId = this.#options.agentId as AgentId;
    const thought = await threads.readRunThought({
      ownerId,
      agentId,
      threadId: run.threadId as ThreadId,
      runId: run.runId as RunId,
    });
    if (!thought) return null;
    const ref = `decision-reason:${run.runId}`;
    if (await payloads.get(ref as never)) return ref;
    const stored = await payloads.get(thought.contentRef);
    if (!stored) return null;
    const plaintext = await protector.unprotect({ ownerId, agentId, payload: stored });
    await putPayloadOnce(payloads, ref, () =>
      protector.protect({
        ownerId,
        agentId,
        ref,
        contentType: "text/plain",
        dataClassification: storedClassification(stored.dataClassification),
        plaintext,
        createdAt: clock.now(),
      }),
    );
    return ref;
  }
}
