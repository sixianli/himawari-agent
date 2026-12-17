import type {
  AgentId,
  MemoryGenerationId,
  MemoryId,
  OwnerId,
  ThreadId,
} from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "./common.js";
import type { DecisionLedgerWrite } from "./decision-ledger.js";
import type { MemoryPersonLinkMention, MemoryPersonMention } from "./memory-book.js";
import type {
  MemoryCategory,
  ProductMemoryAttributes,
  ProductMemoryProposal,
  ProductMemoryRecord,
} from "./memory-projection.js";
import type { MemoryReminderSchedule } from "./memory-reminders.js";

export type ExtractedMemoryKind =
  | "durable_fact"
  | "decision"
  | "commitment"
  | "experience"
  | "transient";

export interface ExtractedMemoryCandidate {
  readonly kind: ExtractedMemoryKind;
  readonly decision: "create" | "update" | "merge" | "unchanged";
  readonly existingMemoryId: MemoryId | null;
  readonly text: string;
  readonly dataClassification: DataClassification;
  readonly confidencePermille: number;
  readonly inference: boolean;
  readonly sourceRefs: readonly string[];
  readonly sensitiveTopic?: SensitiveMemoryTopic;
  readonly attributes?: ProductMemoryAttributes;
  readonly supersedes?: MemoryId | null;
  readonly reminder?: MemoryReminderSchedule;
  readonly people?: readonly MemoryPersonMention[];
  readonly personLinks?: readonly MemoryPersonLinkMention[];
  readonly quote?: string;
  readonly confirmsTentativeCategory?: MemoryCategory;
}

export interface IncrementalMemoryExtractionPort {
  extract(input: {
    readonly sourceText: string;
    readonly sourceRef: string;
    readonly sourceClassification: DataClassification;
    readonly policyVersion: string;
    readonly modelDescriptorRef: string;
  }): Promise<readonly ExtractedMemoryCandidate[]>;
}

export interface ApprovedMemoryContentPort {
  store(input: {
    readonly contentKey: string;
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly text: string;
    readonly dataClassification: DataClassification;
    readonly sourceRef: string;
    readonly createdAt: string;
  }): Promise<PayloadRef>;
}

export interface IncrementalMemoryProductPort {
  applyProposal(
    proposal: ProductMemoryProposal,
    generationId: MemoryGenerationId,
    ledger?: DecisionLedgerWrite,
  ): Promise<ProductMemoryRecord>;
}

export const SENSITIVE_MEMORY_TOPICS = [
  "health",
  "finance",
  "beliefs",
  "intimacy",
  "third_party",
  "location",
  "legal",
  "other",
] as const;

export type SensitiveMemoryTopic = (typeof SENSITIVE_MEMORY_TOPICS)[number];

export interface MemoryExtractionAuditRecord {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId | null;
  readonly sourceRef: string;
  readonly generationId: MemoryGenerationId;
  readonly policyVersion: string;
  readonly modelDescriptorRef: string;
  readonly candidateOrdinal: number | null;
  readonly classification: DataClassification;
  readonly outcome:
    | "restricted_excluded"
    | "extraction_failed"
    | "evidence_unverified"
    | "candidate_invalid"
    | "nothing_to_remember"
    | "transient_ignored"
    | "confidence_below_threshold"
    | "tentative_kept"
    | "explicitly_approved"
    | "auto_committed";
  readonly secretFindings: readonly { readonly ruleId: string; readonly count: number }[];
  readonly occurredAt: string;
}

export interface MemoryExtractionAuditPort {
  record(record: MemoryExtractionAuditRecord): Promise<void>;
}
