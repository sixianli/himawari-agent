import type { AgentId, OwnerId, ProductAuthorityFence } from "@himawari-agent/domain";
import type {
  ComputerFileRemoval,
  FileDeletionPlan,
  FileVersionEvidence,
} from "../services/chat-deletion-files.js";
import type {
  MemoryDeletionEvidence,
  MemoryDeletionPlan,
} from "../services/chat-deletion-memories.js";
import type { QuoteDeletionPlan, QuoteHolder } from "../services/chat-deletion-quotes.js";
import type { PayloadRecord } from "./observability.js";

export const CHAT_DELETION_ERROR_CODES = Object.freeze({
  NOT_FOUND: "CHAT_DELETION_NOT_FOUND",
  ROUND_RUNNING: "CHAT_DELETION_ROUND_RUNNING",
  CHANGED: "CHAT_DELETION_CHANGED",
  NOT_IN_TRASH: "CHAT_DELETION_NOT_IN_TRASH",
} as const);
export type ChatDeletionErrorCode =
  (typeof CHAT_DELETION_ERROR_CODES)[keyof typeof CHAT_DELETION_ERROR_CODES];

export type ChatDeletionState = "trashed" | "restored" | "purged";

export interface ChatDeletionRecord {
  readonly id: string;
  readonly threadId: string;
  readonly state: ChatDeletionState;
  readonly roundCount: number;
  readonly firstSequence: number;
  readonly memoryCount: number;
  readonly fileCount: number;
  readonly saidFrom: string;
  readonly saidUntil: string;
  readonly bundleRef: string | null;
  readonly requestedAt: string;
  readonly purgeAt: string;
  readonly settledAt: string | null;
  readonly computerFiles: number;
}

export interface ListedChatDeletion {
  readonly id: string;
  readonly state: ChatDeletionState;
  readonly messageIds: readonly string[];
  readonly forgetMemories: boolean;
  readonly deleteFiles: boolean;
  readonly requestedAt: string;
  readonly purgeAt: string;
}

export interface ChatDeletionScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface SkillTrialSelection {
  readonly ids: readonly string[];
  readonly threadIds: readonly string[];
  readonly payloadRefs: readonly string[];
}

export interface ChatDeletionSelection extends ChatDeletionScope {
  readonly messageIds: readonly string[];
  readonly skillTrials?: SkillTrialSelection;
  readonly copyRefs?: readonly string[];
}

export interface ChatRoundStart {
  readonly messageId: string;
  readonly saidAt: string;
  readonly seen: boolean;
}

export interface RoundScope {
  readonly threadId: string;
  readonly runIds: readonly string[];
  readonly messageIds: readonly string[];
  readonly dispatchedThreadIds: readonly string[];
  readonly standingThreadIds: readonly string[];
  readonly sequences: readonly number[];
  readonly elsewhere: readonly {
    readonly threadId: string;
    readonly sequences: readonly number[];
  }[];
  readonly laterRunIds: readonly string[];
  readonly unfinishedRunIds: readonly string[];
  readonly unfinishedTrialThreadIds: readonly string[];
  readonly roundCount: number;
}

export interface ChatDeletionEvidence {
  readonly scope: RoundScope;
  readonly deletedMessageRefs: readonly string[];
  readonly memories: readonly MemoryDeletionEvidence[];
  readonly files: readonly FileVersionEvidence[];
  readonly standing: readonly {
    readonly threadId: string;
    readonly matter: string;
    readonly kind: "timer" | "project";
  }[];
  readonly skills: readonly QuoteHolder[];
  readonly saidAt: readonly string[];
}

export interface CollectRoundsInput extends ChatDeletionSelection {
  readonly memories: MemoryDeletionPlan;
  readonly files: FileDeletionPlan;
  readonly skills: QuoteDeletionPlan;
}

export interface RewrittenQuotes extends QuoteHolder {
  readonly payload: PayloadRecord;
}

export interface CollectedRounds {
  readonly scope: RoundScope;
  readonly bundle: string;
  readonly digest: string;
}

export interface TrashRoundsInput extends CollectRoundsInput {
  readonly deletionId: string;
  readonly authority: ProductAuthorityFence;
  readonly forgetMemories: boolean;
  readonly deleteFiles: boolean;
  readonly memoryCount: number;
  readonly fileCount: number;
  readonly digest: string;
  readonly bundle: PayloadRecord;
  readonly emptyPayload: PayloadRecord;
  readonly skillEvidence: readonly RewrittenQuotes[];
  readonly requestedAt: string;
  readonly purgeAt: string;
}

export interface ChatDeletionMemoryChange {
  readonly deletionId: string;
  readonly memoryId: string;
  readonly change: "forgotten" | "reworded";
  readonly direction: "delete" | "put-back";
  readonly beforeStatus: string;
  readonly beforeContentRef: string;
  readonly beforeStance: string | null;
  readonly afterContentRef: string;
  readonly afterStance: string | null;
}

export interface ChatDeletionFileMove {
  readonly deletionId: string;
  readonly direction: "delete" | "put-back";
  readonly files: readonly ComputerFileRemoval[];
}

export interface ChatDeletionStorePort {
  rounds(input: ChatDeletionScope & { readonly until: string }): Promise<readonly ChatRoundStart[]>;
  evidence(input: ChatDeletionSelection): Promise<ChatDeletionEvidence>;
  quoteHolders(
    input: ChatDeletionScope & { readonly since: string | null },
  ): Promise<readonly QuoteHolder[]>;
  possibleCopies(input: ChatDeletionSelection): Promise<readonly string[]>;
  collect(input: CollectRoundsInput): Promise<CollectedRounds>;
  trash(input: TrashRoundsInput): Promise<ChatDeletionRecord>;
  restore(
    input: ChatDeletionScope & {
      readonly deletionId: string;
      readonly authority: ProductAuthorityFence;
      readonly bundle: string;
      readonly skillEvidence: readonly RewrittenQuotes[];
      readonly settledAt: string;
    },
  ): Promise<ChatDeletionRecord>;
  purge(
    input: ChatDeletionScope & { readonly deletionId: string; readonly settledAt: string },
  ): Promise<ChatDeletionRecord>;
  read(
    input: ChatDeletionScope & { readonly deletionId: string },
  ): Promise<ChatDeletionRecord | undefined>;
  trashed(input: ChatDeletionScope): Promise<readonly ChatDeletionRecord[]>;
  present(input: ChatDeletionSelection): Promise<readonly string[]>;
  list(input: ChatDeletionScope): Promise<readonly ListedChatDeletion[]>;
  due(input: ChatDeletionScope & { readonly at: string }): Promise<readonly ChatDeletionRecord[]>;
  memoryChanges(input: ChatDeletionScope): Promise<readonly ChatDeletionMemoryChange[]>;
  memoryChanged(input: {
    readonly deletionId: string;
    readonly memoryId: string;
    readonly appliedAt: string;
  }): Promise<void>;
  fileMoves(input: ChatDeletionScope): Promise<readonly ChatDeletionFileMove[]>;
  filesMoved(input: { readonly deletionId: string; readonly movedAt: string }): Promise<void>;
}
