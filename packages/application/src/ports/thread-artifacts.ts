import type { AgentId, OwnerId } from "@himawari-agent/domain";
import type { DataClassification } from "./common.js";

export const THREAD_ARTIFACT_SOURCES = ["write", "edit", "bash", "upload", "undo", "web"] as const;
export type ThreadArtifactSource = (typeof THREAD_ARTIFACT_SOURCES)[number];

export const THREAD_ARTIFACT_KINDS = [
  "document",
  "code",
  "web",
  "image",
  "pdf",
  "data",
  "other",
] as const;
export type ThreadArtifactKind = (typeof THREAD_ARTIFACT_KINDS)[number];

export const THREAD_ARTIFACT_ORIGINS = ["uploaded", "generated"] as const;
export type ThreadArtifactOrigin = (typeof THREAD_ARTIFACT_ORIGINS)[number];

export const THREAD_ARTIFACT_SECTIONS = ["finished", "photos", "files", "working"] as const;
export type ThreadArtifactSection = (typeof THREAD_ARTIFACT_SECTIONS)[number];

export const FILE_ROLES = ["result", "working"] as const;
export type FileRole = (typeof FILE_ROLES)[number];

export const THREAD_ARTIFACT_LIST_LIMIT = 200;

export interface ThreadArtifactScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface ThreadArtifact {
  readonly id: string;
  readonly threadId: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly source: ThreadArtifactSource;
  readonly path: string;
  readonly kind: ThreadArtifactKind;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly sha256: string | null;
  readonly version: number;
  readonly turn: number;
  readonly copyRef: string | null;
  readonly overlapped: boolean;
  readonly createdAt: string;
  readonly deletedAt: string | null;
  readonly deletedRunId: string | null;
  readonly deletedToolCallId: string | null;
}

export type ThreadArtifactRegistration = Omit<
  ThreadArtifact,
  "version" | "turn" | "deletedAt" | "deletedRunId" | "deletedToolCallId"
> & { readonly beganFile?: boolean };

export interface ThreadArtifactListQuery extends ThreadArtifactScope {
  readonly threadId: string | null;
  readonly kind: ThreadArtifactKind | null;
  readonly origin?: ThreadArtifactOrigin | null;
  readonly latestOnly?: boolean;
  readonly section?: ThreadArtifactSection | null;
  readonly search: string | null;
  readonly before: string | null;
  readonly limit: number;
}

export const HELD_FILE_CHANGE_STATES = [
  "pending",
  "applied",
  "dropped",
  "changed",
  "replaced",
  "expired",
] as const;
export type HeldFileChangeState = (typeof HELD_FILE_CHANGE_STATES)[number];

export interface HeldFileChange {
  readonly id: string;
  readonly threadId: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly approvalId: string;
  readonly path: string;
  readonly kind: "modified" | "deleted";
  readonly beforeArtifactId: string | null;
  readonly sha256Before: string | null;
  readonly sha256After: string | null;
  readonly sizeBytes: number | null;
  readonly proposedCopyRef: string | null;
  readonly state: HeldFileChangeState;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly settledAt: string | null;
}

export type HeldFileChangeRegistration = Omit<HeldFileChange, "state" | "settledAt">;

export interface HeldFileRegistration {
  readonly change: HeldFileChange | null;
  readonly created: boolean;
  readonly replacedOn: readonly string[];
}

export interface ThreadArtifactPage {
  readonly items: readonly ThreadArtifact[];
  readonly nextCursor: string | null;
}

export interface MatterFile {
  readonly path: string;
  readonly writes: readonly { readonly runId: string; readonly toolCallId: string }[];
}

export interface HandedBackArtifact {
  readonly toRunId: string;
  readonly artifact: ThreadArtifact;
}

export interface ThreadArtifactStorePort {
  register(
    input: ThreadArtifactScope & { readonly artifact: ThreadArtifactRegistration },
  ): Promise<{ readonly artifact: ThreadArtifact; readonly created: boolean }>;
  latest(
    input: ThreadArtifactScope & { readonly threadId: string; readonly path: string },
  ): Promise<ThreadArtifact | null>;
  get(input: ThreadArtifactScope & { readonly id: string }): Promise<ThreadArtifact | null>;
  versions(
    input: ThreadArtifactScope & { readonly threadId: string | null; readonly path: string },
  ): Promise<readonly ThreadArtifact[]>;
  list(input: ThreadArtifactListQuery): Promise<ThreadArtifactPage>;
  handedBack(
    input: ThreadArtifactScope & { readonly runIds: readonly string[] },
  ): Promise<readonly HandedBackArtifact[]>;
  madeInSameMatter(
    input: ThreadArtifactScope & { readonly runId: string },
  ): Promise<readonly MatterFile[]>;
  markDeleted(
    input: ThreadArtifactScope & {
      readonly paths: readonly string[];
      readonly deletedAt: string;
      readonly runId: string;
      readonly toolCallId: string;
    },
  ): Promise<number>;
  hold(
    input: ThreadArtifactScope & { readonly change: HeldFileChangeRegistration },
  ): Promise<HeldFileRegistration>;
  held(
    input: ThreadArtifactScope &
      ({ readonly approvalId: string } | { readonly ids: readonly string[] }),
  ): Promise<readonly HeldFileChange[]>;
  deletionCard(
    input: ThreadArtifactScope & { readonly runId: string; readonly now: string },
  ): Promise<string | null>;
  settleHeld(
    input: ThreadArtifactScope & {
      readonly id: string;
      readonly state: Exclude<HeldFileChangeState, "pending">;
      readonly settledAt: string;
    },
  ): Promise<HeldFileChange | null>;
}

export interface FileLabel {
  readonly artifactId: string;
  readonly titleRef: string | null;
  readonly role: FileRole;
}

export interface UnlabeledFile {
  readonly artifact: ThreadArtifact;
  readonly askedRef: string | null;
  readonly askedClassification: DataClassification | null;
}

export const FILE_LABEL_QUERY_LIMIT = 200;

export interface FileLabelStorePort {
  unlabeled(
    input: ThreadArtifactScope & { readonly limit: number },
  ): Promise<readonly UnlabeledFile[]>;
  record(
    input: ThreadArtifactScope & { readonly label: FileLabel; readonly now: string },
  ): Promise<void>;
  labels(
    input: ThreadArtifactScope & { readonly artifactIds: readonly string[] },
  ): Promise<readonly FileLabel[]>;
}
