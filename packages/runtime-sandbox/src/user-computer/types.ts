import type { Duplex } from "node:stream";
import { PI_COMPUTER_WORKSPACE } from "@himawari-agent/execution-contracts";
import type { EgressTraffic } from "./egress-traffic.ts";
import type { ProjectLine } from "./project-line.ts";

export interface UserComputerExecInput {
  readonly ownerId: string;
  readonly argv: readonly string[];
  readonly stdin?: Uint8Array;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly allowedDomains: readonly string[];
  readonly deadlineAt: string;
  readonly maxOutputBytes: number;
  readonly runtime?: string;
  readonly computer?: UserComputerKind;
  readonly draft?: string;
  readonly keep?: string;
  readonly draftHeard?: readonly string[];
  readonly project?: UserComputerProjectName;
  readonly signal?: AbortSignal;
}

export interface UserComputerCommandRef {
  readonly ownerId: string;
  readonly draft: string;
  readonly keep: string;
}

export type UserComputerStopInput = Omit<UserComputerCommandRef, "keep"> &
  Partial<Pick<UserComputerCommandRef, "keep">>;

export interface UserComputerAttachInput extends UserComputerCommandRef {
  readonly deadlineAt: string;
  readonly maxOutputBytes: number;
  readonly signal?: AbortSignal;
}

export interface UserComputerProjectName {
  readonly project: string;
  readonly line: string;
}

export const USER_COMPUTER_KINDS = ["main", "browser"] as const;

export type UserComputerKind = (typeof USER_COMPUTER_KINDS)[number];

export interface UserComputerExecResult {
  readonly exitCode: number;
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
  readonly truncated: boolean;
}

export interface UserComputerStatus {
  readonly ownerKey: string;
  readonly state: "running" | "stopped";
  readonly activeCalls: number;
  readonly lastActivityAt: string | null;
  readonly lastStartedAt: string | null;
  readonly memoryBytes: number | null;
}

export interface UserComputers {
  exec(input: UserComputerExecInput): Promise<UserComputerExecResult>;
}

export interface UserComputerLiveOpening {
  readonly url: string;
  readonly run: string;
  readonly task: string;
  readonly place: {
    readonly locale: string;
    readonly timeZone: string;
    readonly screen?:
      | {
          readonly width: number;
          readonly height: number;
          readonly scale: number;
          readonly mobile: boolean;
        }
      | undefined;
  };
  readonly timeoutMs: number;
  readonly navigationTimeoutMs: number;
  readonly actionTimeoutMs: number;
  readonly settleMs: number;
  readonly slowAfterMs: number;
  readonly reopenAfterMs: number;
  readonly giveUpAfterMs: number;
  readonly maxTextChars: number;
}

export interface UserComputerCommands {
  attach(input: UserComputerAttachInput): Promise<UserComputerExecResult>;
  stopCommand(input: UserComputerStopInput): Promise<void>;
}

export interface UserComputerLiveInput {
  readonly ownerId: string;
  readonly profile: "owner" | "public" | "himawari";
  readonly session?: string;
  readonly open?: UserComputerLiveOpening;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly quality: number;
  readonly controlLimitMs: number;
  readonly controlWarnMs: number;
  readonly maxFileBytes: number;
}

export type UserComputerLiveStream = Duplex;

export interface UserComputerLiveViews {
  live(input: UserComputerLiveInput, stream: UserComputerLiveStream): Promise<void>;
}

export interface UserComputerSeedInput {
  readonly ownerId: string;
  readonly source: string;
}

export interface UserComputerSeedResult {
  readonly copied: boolean;
  readonly seededFrom: string | null;
  readonly seededAt: string | null;
}

export interface UserComputerWorkspaces {
  seedWorkspace(input: UserComputerSeedInput): Promise<UserComputerSeedResult>;
}

export const UNSAVED_COPIES_DIRECTORY = ".himawari-unsaved";

export interface UserComputerDraftReport {
  readonly scope: string;
  readonly skipNames: readonly string[];
  readonly limit: number;
  readonly hashLimitBytes: number;
}

export interface UserComputerDraftChange {
  readonly path: string;
  readonly kind: "created" | "modified" | "deleted";
  readonly sha256Before: string | null;
  readonly sha256After: string | null;
  readonly sizeBytes: number;
  readonly conflict: boolean;
  readonly pending: boolean;
  readonly newsId?: string;
}

export interface UserComputerDraftNewsItem {
  readonly path: string;
  readonly id: string;
}

export interface UserComputerDraftNews {
  readonly latest: readonly UserComputerDraftNewsItem[];
  readonly waiting: readonly UserComputerDraftNewsItem[];
}

export interface UserComputerDraftNewsInput {
  readonly ownerId: string;
  readonly draft: string;
  readonly report: Omit<UserComputerDraftReport, "hashLimitBytes">;
  readonly heard: readonly string[];
}

export interface UserComputerDraftSettleResult {
  readonly changes: readonly UserComputerDraftChange[];
  readonly truncated: boolean;
  readonly pendingUntil: string | null;
  readonly unsavedBeyond?: number;
  readonly unsavedWaits?: true;
}

export interface UserComputerDraftHold {
  readonly modify: readonly string[];
  readonly remove: readonly string[];
}

export interface UserComputerDraftInput {
  readonly ownerId: string;
  readonly draft: string;
  readonly settleId: string;
  readonly report: UserComputerDraftReport;
  readonly hold?: UserComputerDraftHold;
}

export interface UserComputerDraftPathInput {
  readonly ownerId: string;
  readonly draft: string;
  readonly scope: string;
  readonly path: string;
}

export interface UserComputerDraftApplyResult {
  readonly outcome: "applied" | "changed" | "gone";
  readonly sha256Current: string | null;
}

export interface UserComputerDraftFile {
  readonly content: string | null;
  readonly truncated: boolean;
}

const TRIAL_DRAFT_PREFIX = "trial:";

export function trialDraft(threadId: string): string {
  return `${TRIAL_DRAFT_PREFIX}${threadId}`;
}

export function isTrialDraft(draft: unknown): draft is string {
  return typeof draft === "string" && draft.startsWith(TRIAL_DRAFT_PREFIX);
}

export interface UserComputerTrialDraftInput {
  readonly ownerId: string;
  readonly draft: string;
}

export interface UserComputerTrialDraftChange {
  readonly path: string;
  readonly kind: "created" | "modified" | "deleted";
  readonly sha256: string | null;
  readonly sizeBytes: number;
}

export interface UserComputerTrialDraftChanges {
  readonly changes: readonly UserComputerTrialDraftChange[];
  readonly truncated: boolean;
}

export interface UserComputerTrialDrafts {
  inspectTrialDraft(
    input: UserComputerTrialDraftInput & { readonly report: UserComputerDraftReport },
  ): Promise<UserComputerTrialDraftChanges>;
  readTrialDraftFile(
    input: UserComputerDraftPathInput & { readonly maxBytes: number },
  ): Promise<UserComputerDraftFile>;
  dropTrialDraft(input: UserComputerTrialDraftInput): Promise<{ readonly dropped: boolean }>;
}

export interface UserComputerDrafts {
  settleDraft(input: UserComputerDraftInput): Promise<UserComputerDraftSettleResult>;
  closeDraft(input: UserComputerDraftInput): Promise<UserComputerDraftSettleResult>;
  readDraftNews(input: UserComputerDraftNewsInput): Promise<UserComputerDraftNews>;
  applyDraftChange(
    input: UserComputerDraftPathInput & { readonly hashLimitBytes: number },
  ): Promise<UserComputerDraftApplyResult>;
  dropDraftChange(input: UserComputerDraftPathInput): Promise<{ readonly dropped: boolean }>;
  readDraftChange(
    input: UserComputerDraftPathInput & { readonly maxBytes: number },
  ): Promise<UserComputerDraftFile>;
}

export interface ProjectLineLimit extends ProjectLine {
  readonly sites: readonly string[];
}

export interface UserComputerRoomInput {
  readonly drafts: readonly Pick<UserComputerDraftInput, "ownerId" | "draft">[];
}

export interface UserComputerRoomResult {
  readonly more: number;
}

export interface UserComputerRoom {
  roomForMore(input: UserComputerRoomInput): Promise<UserComputerRoomResult>;
}

export interface UserComputerProjects {
  keepProjectLine(line: ProjectLine): Promise<{ readonly kept: boolean }>;
  limitProjectLine(input: ProjectLineLimit): Promise<{ readonly sites: readonly string[] }>;
  readProjectTraffic(line: ProjectLine): Promise<EgressTraffic>;
  closeProjectLine(line: ProjectLine): Promise<{ readonly closed: boolean }>;
  closeProject(
    project: Pick<ProjectLine, "ownerId" | "project">,
  ): Promise<{ readonly closed: number }>;
}

export interface UserComputerDoorInput extends ProjectLine {
  readonly port: number;
}

export interface UserComputerDoors {
  door(input: UserComputerDoorInput, stream: Duplex): Promise<void>;
}

export const USER_COMPUTER_ERROR_CODES = [
  "COMPUTER_START_FAILED",
  "COMPUTER_WAITING_FOR_MEMORY",
  "COMPUTER_WAITING_FOR_DISK",
  "COMPUTER_UNAVAILABLE",
  "COMPUTER_DEADLINE_PASSED",
  "COMPUTER_REQUEST_INVALID",
  "COMPUTER_SEED_FAILED",
  "COMPUTER_CANCELLED",
  "COMPUTER_DRAFT_FAILED",
  "COMPUTER_COMMAND_UNKNOWN",
  "COMPUTER_PROGRAM_NOT_RUNNING",
] as const;

export type UserComputerErrorCode = (typeof USER_COMPUTER_ERROR_CODES)[number];

export class UserComputerError extends Error {
  readonly code: UserComputerErrorCode;
  readonly detail: string;

  constructor(code: UserComputerErrorCode, detail = "") {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "UserComputerError";
    this.code = code;
    this.detail = detail;
  }
}

export const USER_COMPUTER_REQUEST_BYTES = 8 * 1024 * 1024;

export function computerCommandUnknown(): UserComputerError {
  return new UserComputerError("COMPUTER_COMMAND_UNKNOWN", "没能接回这条命令，不知道它有没有做完");
}

export const COMPUTER_HOME = "/home/himawari";
export const COMPUTER_WORKSPACE = PI_COMPUTER_WORKSPACE;
export const COMPUTER_RUNTIME = "/opt/himawari";
export const BROWSER_PROGRAM = "himawari-browser";
export const PROJECT_PROGRAM = "himawari-project-program";
export const PROJECT_DOOR_PORT = 47_600;
export const ANY_PUBLIC_SITE = "*";
export const BROWSER_DATA_DIRECTORY = ".himawari/browser";
export const BROWSER_PROFILE_DIRECTORY = "profile";
