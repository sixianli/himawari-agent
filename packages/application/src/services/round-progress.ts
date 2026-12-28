import {
  stepTextOnOwnerMac,
  type ThreadExecutionRecord,
  type ThreadRoundProgress,
  unnamedStepText,
} from "@himawari-agent/gateway-contracts";
import type { RoundFacts, ThreadRunSummaryRecord } from "../ports/threads.js";
import {
  isToolPlaceEvent,
  OWNER_MAC_PLACE_RECORD_NAME,
  OWNER_MAC_TITLE_RECORD_NAME,
} from "./tool-place.js";

type Line = ThreadRoundProgress["line"];
type Doing = Extract<Line, { kind: "working" }>["doing"];

export const ROUND_FAILURE_UNCONFIRMED = "RESULT_UNCONFIRMED";
const FAILURE_UNKNOWN = "RUNTIME_EXECUTION_FAILED";

const PREPARING = new Set([
  "runtime.turn_started",
  "runtime.thinking.ended",
  "runtime.tool_call.started",
]);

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

type RoundRun = Pick<ThreadRunSummaryRecord, "status" | "background">;

function lineKind({ status, background }: RoundRun, facts: RoundFacts): Line["kind"] {
  switch (status) {
    case "completed":
      return "done";
    case "cancelled":
      return "stopped";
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

export function roundNeedsRecords(run: RoundRun, facts: RoundFacts): boolean {
  return run.status === "failed" || lineKind(run, facts) === "working";
}

export function roundProgress(
  run: RoundRun,
  facts: RoundFacts,
  records: readonly ThreadExecutionRecord[],
  answerLocale: string,
): ThreadRoundProgress {
  const kind = lineKind(run, facts);
  return {
    messageId: facts.messageId,
    forMessageId: facts.forMessageId,
    receivedAt: facts.receivedAt,
    startedAt: facts.startedAt,
    waitedForRunId: facts.waitedForRunId,
    inBackground: facts.setAside,
    line:
      kind === "working"
        ? { kind, doing: doing(facts, records, answerLocale) }
        : kind === "failed"
          ? failure(run, records)
          : { kind },
  };
}
