import type { Duplex } from "node:stream";
import { PI_COMPUTER_WORKSPACE } from "@himawari-agent/execution-contracts";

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
  readonly signal?: AbortSignal;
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

export interface UserComputerLiveInput {
  readonly ownerId: string;
  readonly profile: "owner" | "public";
  readonly session?: string;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly quality: number;
  readonly controlLimitMs: number;
  readonly controlWarnMs: number;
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

export const USER_COMPUTER_ERROR_CODES = [
  "COMPUTER_START_FAILED",
  "COMPUTER_WAITING_FOR_MEMORY",
  "COMPUTER_UNAVAILABLE",
  "COMPUTER_DEADLINE_PASSED",
  "COMPUTER_REQUEST_INVALID",
  "COMPUTER_SEED_FAILED",
  "COMPUTER_CANCELLED",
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

export const COMPUTER_HOME = "/home/himawari";
export const COMPUTER_WORKSPACE = PI_COMPUTER_WORKSPACE;
export const COMPUTER_RUNTIME = "/opt/himawari";
export const BROWSER_PROGRAM = "himawari-browser";
export const BROWSER_DATA_DIRECTORY = ".himawari/browser";
export const BROWSER_PROFILE_DIRECTORY = "profile";
