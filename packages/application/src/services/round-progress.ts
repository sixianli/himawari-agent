import {
  deviceWaitText,
  type SilentSide,
  silenceText,
  stepTextOnOwnerMac,
  type ThreadExecutionRecord,
  type ThreadRoundProgress,
  unnamedStepText,
} from "@himawari-agent/gateway-contracts";
import { JOB_STEP_ANSWERING, JOB_STEP_THINKING } from "@himawari-agent/prompt-catalog";
import type {
  OwnerWordsReceiptFacts,
  RoundFacts,
  ThreadRunSummaryRecord,
} from "../ports/threads.js";
import type { ExecutionLiveStep } from "./execution-live-feed.js";
import {
  isToolPlaceEvent,
  OWNER_MAC_PLACE_RECORD_NAME,
  OWNER_MAC_TITLE_RECORD_NAME,
} from "./tool-place.js";

type Line = ThreadRoundProgress["line"];
type Doing = Extract<Line, { kind: "working" }>["doing"];

export const ROUND_FAILURE_UNCONFIRMED = "RESULT_UNCONFIRMED";
const FAILURE_UNKNOWN = "RUNTIME_EXECUTION_FAILED";

export const SILENT_AFTER_MS = 5_000;
const MODEL_ASKED = "runtime.turn_started";
const PREPARING = new Set([MODEL_ASKED, "runtime.thinking.ended", "runtime.tool_call.started"]);

function modelActivity(
  record: ThreadExecutionRecord,
): "preparing" | "thinking" | "answering" | null {
  if (record.kind !== "status") return null;
  if (record.phase === "started") return "preparing";
  if (record.name === "runtime.thinking.started") return "thinking";
  if (record.name === "runtime.text.started") return "answering";
  return PREPARING.has(record.name) ? "preparing" : null;
}

interface Step {
  readonly itemId: string;
  readonly name: string;
  readonly text: string;
  readonly icon: string;
  readonly input: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly lastSequence: number;
  readonly phase: ThreadExecutionRecord["phase"];
}

function steps(records: readonly ThreadExecutionRecord[]): readonly Step[] {
  const byItem = new Map<string, Step>();
  for (const record of records) {
    if (record.kind !== "tool") continue;
    const seen = byItem.get(record.itemId);
    byItem.set(record.itemId, {
      itemId: record.itemId,
      name: record.name || seen?.name || "",
      text: record.activity.trim() || seen?.text || "",
      icon: record.activityIcon.trim() || seen?.icon || "",
      input: record.input.trim() || seen?.input || "",
      startedAt: seen?.startedAt ?? record.occurredAt,
      endedAt: record.occurredAt,
      lastSequence: record.sequence,
      phase: record.phase,
    });
  }
  return [...byItem.values()];
}

const notDone = (step: Step) => step.phase === "failed" || step.phase === "unavailable";

const later = (one: string, other: string | null) =>
  other !== null && Date.parse(other) > Date.parse(one) ? other : one;

function stepText(
  step: Step,
  records: readonly ThreadExecutionRecord[],
  answerLocale: string,
): string {
  const own = step.text || unnamedStepText(answerLocale);
  const about = records.filter(({ itemId, kind }) => itemId === step.itemId && kind === "status");
  const place = about.findLast(({ name }) => isToolPlaceEvent(name));
  if (place?.name !== OWNER_MAC_PLACE_RECORD_NAME) return own;
  const title = about.findLast(({ name }) => name === OWNER_MAC_TITLE_RECORD_NAME)?.text.trim();
  return title || stepTextOnOwnerMac(own, answerLocale);
}

function doing(
  facts: RoundFacts,
  input: readonly ThreadExecutionRecord[],
  answerLocale: string,
): Doing {
  const records = [...input].sort((one, other) => one.sequence - other.sequence);
  const taken = steps(records);
  const current = taken.at(-1);
  const activity = records.findLast((record) => modelActivity(record) !== null);
  const sinceClaimed = (at: string) => later(at, facts.claimedAt);
  const model = (name: "preparing" | "thinking" | "answering", at: string): Doing => ({
    activity: name,
    text: null,
    icon: "",
    startedAt: sinceClaimed(at),
    again: false,
  });
  if (activity && (!current || activity.sequence > current.lastSequence))
    return model(modelActivity(activity) ?? "preparing", activity.occurredAt);
  if (!current) return model("preparing", facts.startedAt ?? facts.receivedAt);
  if (notDone(current)) return model("thinking", current.endedAt);
  const before = taken.at(-2);
  return {
    activity: "step",
    text: stepText(current, records, answerLocale),
    icon: current.icon,
    startedAt: sinceClaimed(current.startedAt),
    again:
      before !== undefined &&
      notDone(before) &&
      before.name === current.name &&
      (before.text === current.text || before.input === current.input),
  };
}

export interface LiveWords {
  readonly thought: string | null;
  readonly opening: string | null;
  readonly routeSwitchedAt: string | null;
  readonly step: { readonly itemId: string; readonly now: ExecutionLiveStep } | null;
}

export const NO_LIVE_WORDS: LiveWords = Object.freeze({
  thought: null,
  opening: null,
  routeSwitchedAt: null,
  step: null,
});

function silentSide(
  records: readonly ThreadExecutionRecord[],
  now: Doing,
  routeSwitchedAt: string | null,
): SilentSide | null {
  if (now.activity !== "preparing") return null;
  const last = records
    .filter((record) => modelActivity(record) !== null)
    .reduce<ThreadExecutionRecord | undefined>(
      (latest, record) => (latest && latest.sequence > record.sequence ? latest : record),
      undefined,
    );
  if (!last) return "server";
  if (last.name !== MODEL_ASKED) return null;
  return routeSwitchedAt !== null && Date.parse(routeSwitchedAt) >= Date.parse(last.occurredAt)
    ? "model_asked_elsewhere"
    : "model";
}

function saying(
  facts: RoundFacts,
  records: readonly ThreadExecutionRecord[],
  answerLocale: string,
  words: LiveWords,
  at: string,
): Doing {
  const now = doing(facts, records, answerLocale);
  const side = silentSide(records, now, words.routeSwitchedAt);
  if (side !== null && Date.parse(at) - Date.parse(now.startedAt) >= SILENT_AFTER_MS)
    return { ...now, activity: "stalled", text: silenceText(side, answerLocale) };
  if (now.activity === "thinking" && words.thought !== null) return { ...now, text: words.thought };
  const last = steps([...records].sort((one, other) => one.sequence - other.sequence)).at(-1);
  const icon = last?.icon ?? "";
  if (now.activity === "step" && last && words.step?.itemId === last.itemId)
    return {
      ...now,
      text:
        "words" in words.step.now
          ? words.step.now.words
          : deviceWaitText(words.step.now.waitingFor, answerLocale),
    };
  if (words.opening !== null) return { ...now, text: words.opening, icon, again: false };
  if (now.activity === "step" || !last) return now;
  return { ...now, text: stepText(last, records, answerLocale), icon };
}

export function fallsSilentAt({ line }: ThreadRoundProgress, now: string): number | null {
  if (line.kind !== "working" || line.doing.activity !== "preparing") return null;
  const at = Date.parse(line.doing.startedAt) + SILENT_AFTER_MS;
  return at > Date.parse(now) ? at : null;
}

export function recentSteps(
  facts: RoundFacts,
  records: readonly ThreadExecutionRecord[],
  answerLocale: string,
): readonly string[] {
  const now = doing(facts, records, answerLocale);
  const taken = steps([...records].sort((one, other) => one.sequence - other.sequence)).map(
    (step) => stepText(step, records, answerLocale),
  );
  if (now.activity === "step") return taken;
  return [...taken, (now.activity === "answering" ? JOB_STEP_ANSWERING : JOB_STEP_THINKING).text];
}

const CHANGES_A_JOB: ReadonlySet<string | undefined> = new Set(["this_job", "job_done"]);

const toldByTheJob = (
  facts: RoundFacts,
): facts is RoundFacts & { readonly receipt: OwnerWordsReceiptFacts } =>
  facts.receipt?.meant === "same_job" && facts.receipt.heardAt !== null;

type RoundRun = Pick<ThreadRunSummaryRecord, "status" | "background">;

function lineKind({ status, background }: RoundRun, facts: RoundFacts): Line["kind"] {
  switch (status) {
    case "completed":
      return "done";
    case "cancelled":
      return CHANGES_A_JOB.has(facts.receipt?.meant) || toldByTheJob(facts) ? "done" : "stopped";
    case "failed":
    case "reconciling_external_result":
      return "failed";
    case "awaiting_approval":
      return "waiting";
    case "accepted":
      return facts.waitedForRunId === null ? "working" : "queued";
    case "building_context":
      return "working";
    case "running":
      return background === null ? "working" : "done";
  }
}

function failure(run: RoundRun, records: readonly ThreadExecutionRecord[]): Line {
  if (run.status === "reconciling_external_result")
    return { kind: "failed", reasonCode: ROUND_FAILURE_UNCONFIRMED, triedAgain: false };
  const failures = records.filter(({ name }) => name === "runtime.failed");
  return {
    kind: "failed",
    reasonCode: failures.at(-1)?.text || FAILURE_UNKNOWN,
    triedAgain: failures.length > 1,
  };
}

const JOB_GAVE_UP: ReadonlySet<RoundRun["status"]> = new Set(["failed", "cancelled"]);
const ANSWERED: ReadonlySet<RoundRun["status"]> = new Set(["completed", "failed", "cancelled"]);

function receipt(run: RoundRun, { receipt: words }: RoundFacts): ThreadRoundProgress["receipt"] {
  if (!words) return null;
  const { meant, jobRunId, jobMessageId, jobStatus, heldAt, heardAt } = words;
  const told = (kind: NonNullable<ThreadRoundProgress["receipt"]>["kind"]) => ({
    kind,
    jobRunId,
    jobMessageId,
    heardAt,
  });
  if (meant === "not_sure") return ANSWERED.has(run.status) ? told("separate") : null;
  if (meant === "something_else" || meant === "same_job") return told("separate");
  if (heardAt !== null) return told("joined");
  if (meant === "job_done") return told("job_done");
  if (JOB_GAVE_UP.has(jobStatus)) return null;
  return told(heldAt === null ? "sending" : "waiting_for_step");
}

export function roundNeedsRecords(run: RoundRun, facts: RoundFacts): boolean {
  const kind = lineKind(run, facts);
  return run.status === "failed" || kind === "working" || (kind === "queued" && facts.setAside);
}

export function roundProgress(
  run: RoundRun,
  facts: RoundFacts,
  records: readonly ThreadExecutionRecord[],
  answerLocale: string,
  now: string,
  words: LiveWords = NO_LIVE_WORDS,
): ThreadRoundProgress {
  const kind = lineKind(run, facts);
  return {
    messageId: facts.messageId,
    forMessageId: facts.forMessageId,
    receivedAt: facts.receivedAt,
    startedAt: facts.startedAt,
    waitedForRunId: facts.waitedForRunId,
    inBackground: facts.setAside,
    tookStep: kind === "waiting" || records.some((record) => record.kind === "tool"),
    line:
      kind === "working"
        ? { kind, doing: saying(facts, records, answerLocale, words, now) }
        : kind === "failed"
          ? failure(run, records)
          : { kind },
    receipt: receipt(run, facts),
    foldedInto: facts.foldedInto ?? (toldByTheJob(facts) ? facts.receipt.jobMessageId : null),
    answer: facts.answer,
  };
}
