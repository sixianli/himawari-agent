import { createHash } from "node:crypto";
import type {
  ActionLedgerDetail,
  ActionLedgerEntry,
  ActionLedgerScope,
  ActionLedgerStorePort,
} from "@himawari-agent/application";

export const PROJECT_MERGE_CAPABILITY_REF = "project.pull.merge";
const TITLE_LIMIT = 300;

const DETAIL: ActionLedgerDetail = {
  zh: "把改动合进了项目的主分支",
  en: "Merged a change into the project's main branch",
  ja: "変更をプロジェクトのメインブランチに取り込みました",
};

const TAPPED: ActionLedgerDetail = {
  zh: "检查和验收全过，你点了合并。",
  en: "Every check passed and you told it to merge.",
  ja: "すべての確認を通過し、あなたがマージを選びました。",
};

const AUTOMATIC: ActionLedgerDetail = {
  zh: "检查和验收全过，这个项目开着自动合并。",
  en: "Every check passed and this project merges automatically.",
  ja: "すべての確認を通過し、このプロジェクトは自動マージがオンです。",
};

export function projectMergeBasisNote(
  entry: Pick<ActionLedgerEntry, "capabilityRef" | "basis">,
): ActionLedgerDetail | undefined {
  if (entry.capabilityRef !== PROJECT_MERGE_CAPABILITY_REF) return undefined;
  return entry.basis === "approved" ? TAPPED : AUTOMATIC;
}

export interface ProjectMergeDeed {
  readonly tool: string;
  readonly threadId: string;
  readonly runId: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly approvedByOwner: boolean;
  readonly at: string;
}

export async function recordProjectMerge(
  ledger: Pick<ActionLedgerStorePort, "record" | "settle">,
  scope: ActionLedgerScope,
  { tool, threadId, runId, number, title, url, approvedByOwner, at }: ProjectMergeDeed,
): Promise<void> {
  const toolCallId = `merge:${number}`;
  await ledger.record({
    ...scope,
    id: `project-merge:${createHash("sha256")
      .update(JSON.stringify([threadId, number]))
      .digest("hex")}`,
    runId,
    toolCallId,
    step: null,
    threadId,
    tool,
    capabilityRef: PROJECT_MERGE_CAPABILITY_REF,
    detail: DETAIL,
    title: title.trim().slice(0, TITLE_LIMIT) || null,
    preview: url,
    undo: "assisted",
    createdAt: at,
    state: "started",
    basis: approvedByOwner ? "approved" : "option",
    basisRef: null,
    holdUntil: null,
  });
  await ledger.settle({ ...scope, runId, toolCallId, state: "done", errorCode: null, at });
}
