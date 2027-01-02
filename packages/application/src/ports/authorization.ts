import type { AgentId, IdempotencyKey, OwnerId, RunId } from "@himawari-agent/domain";
import type { DataClassification } from "./common.js";
import type { ToolFailureCode } from "./tool-failures.js";
export type ActionSideEffect = "none" | "reversible" | "irreversible";
export const ACTION_KINDS = Object.freeze([
  "READ",
  "CREATE_OR_UPDATE",
  "DELETE",
  "COMMUNICATE",
  "PURCHASE_OR_FUNDS",
  "CREDENTIAL_OR_ACCESS",
  "PRODUCTION_OR_RECOVERY",
  "PUBLICATION",
  "LEGAL_COMMITMENT",
  "PHYSICAL_SAFETY",
  "INSTALL_OR_EXECUTE_CODE",
] as const);
export type ActionKind = (typeof ACTION_KINDS)[number];
export const ACTION_RISK_LEVELS = Object.freeze(["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const);
export type ActionRiskLevel = (typeof ACTION_RISK_LEVELS)[number];
export type DisclosureMode = "none" | "same_owner" | "named_recipients" | "public";

export interface ActionTarget {
  readonly type: string;
  readonly ref: string;
}

export interface DeterministicPolicyFact {
  readonly code: string;
  readonly minimumRisk: ActionRiskLevel;
  readonly source: "product" | "manifest" | "runtime";
}

export interface ActionFrequency {
  readonly count: number;
  readonly intervalMs: number | null;
}

export interface ActionIntent {
  readonly id: string;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly capabilityRef: string;
  readonly operation: string;
  readonly resourceRef: string;
  readonly dataClassification: DataClassification;
  readonly sideEffect: ActionSideEffect;
  readonly estimatedCostMicros: number;
  readonly frequency: ActionFrequency;
  readonly idempotencyKey: IdempotencyKey;
  readonly reversible: boolean;
  readonly requestedAt: string;
}

export interface GovernedActionIntent extends ActionIntent {
  readonly contractVersion: "authorization.v2";
  readonly threadId: string;
  readonly actionKind: ActionKind;
  readonly capabilityVersion: string;
  readonly targets: readonly ActionTarget[];
  readonly resourceRefs: readonly string[];
  readonly disclosure: DisclosureMode;
  readonly recipients: readonly string[];
  readonly credentialOrAccessChange: boolean;
  readonly expiresAt: string;
  readonly modelClassification: {
    readonly actionKind: ActionKind;
    readonly suggestedRisk: ActionRiskLevel;
    readonly reasonCode: string;
  };
  readonly deterministicFacts: readonly DeterministicPolicyFact[];
  readonly finalRisk: ActionRiskLevel;
}

interface PermissionRuleScope {
  readonly id: string;
  readonly capabilityRefs: readonly string[];
  readonly operations: readonly string[];
  readonly resourcePrefixes: readonly string[];
  readonly dataClassifications: readonly DataClassification[];
  readonly sideEffects: readonly ActionSideEffect[];
  readonly maxCostMicros: number;
}

export interface PermissionAllowRule extends PermissionRuleScope {
  readonly effect: "ALLOW";
  readonly reasonCode: string;
}

export interface PermissionDenyRule extends PermissionRuleScope {
  readonly effect: "DENY";
  readonly reasonCode: ToolFailureCode;
}

export type PermissionPolicyRule = PermissionAllowRule | PermissionDenyRule;

export type AutomaticReviewOutcome =
  | { readonly decision: "approve" | "deny" | "human" }
  | {
      readonly decision: "alternative";
      readonly reasonCode: string;
      readonly suggestionRef: string | null;
    };

export interface AutomaticActionReviewPort {
  readonly maximumWaitMs: number;
  review(
    input: {
      readonly intent: GovernedActionIntent;
      readonly policyVersion: string;
      readonly deadlineAt: string;
      readonly approvalExpiresAt: string;
    },
    signal: AbortSignal,
  ): Promise<AutomaticReviewOutcome | undefined>;
}

export interface PermissionPolicy {
  readonly version: string;
  readonly rules: readonly PermissionPolicyRule[];
}

export interface GrantScope {
  readonly capabilityRef: string;
  readonly operations: readonly string[];
  readonly exactResourceRef: string | null;
  readonly resourcePrefixes: readonly string[];
  readonly maxDataClassification: DataClassification;
  readonly sideEffects: readonly ActionSideEffect[];
  readonly maxCostMicrosPerUse: number;
  readonly maxFrequency: ActionFrequency;
}

export interface GrantRecord {
  readonly id: string;
  readonly revision: number;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly kind: "one_time" | "long_term";
  readonly scope: GrantScope;
  readonly intentFingerprint: string | null;
  readonly sourceApprovalRequestId: string;
  readonly validFrom: string;
  readonly expiresAt: string;
  readonly maxUses: number;
  readonly uses: number;
  readonly maxTotalCostMicros: number;
  readonly spentCostMicros: number;
  readonly revokedAt: string | null;
  readonly revocationReasonCode: string | null;
}

export type ApprovalAnswerGoesTo = "run" | "program";

export interface ApprovalRequest {
  readonly answerGoesTo?: "program";
  readonly keptFiles?: readonly string[];
  readonly automaticReview?: {
    readonly reviewId: string;
    readonly configurationVersion: string;
    readonly modelRef: string;
    readonly outputRef: string;
  };
  readonly policyAuthorization?: { readonly key: string; readonly revision: number };
  readonly id: string;
  readonly revision: number;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly intentId: string;
  readonly intentSnapshot: ActionIntent;
  readonly semanticSnapshotHash: string;
  readonly status: "pending" | "approved" | "denied" | "expired";
  readonly deliveryState: "deliverable" | "queued_no_ui";
  readonly requestedAt: string;
  readonly expiresAt: string;
  readonly decidedAt: string | null;
  readonly grantId: string | null;
}

export interface ApprovalChangeMarker {
  readonly count: number;
  readonly revisionTotal: number;
  readonly pending: readonly { readonly id: string; readonly expiresAt: string }[];
}

export type ApprovalAskedBecause =
  | { readonly kind: "no_rule_allows" }
  | { readonly kind: "rule"; readonly ruleId: string; readonly ruleText: string };

export interface ApprovalDisplayOrigin {
  readonly threadId: string;
  readonly threadTitle: string | null;
  readonly task?: string | null;
  readonly subthread?: string | null;
}

export const APPROVAL_HAND_OVER_BROWSERS = ["owner", "public"] as const;
export const APPROVAL_HAND_OVER_SIGN_IN_FIELDS = ["username", "password"] as const;
export const APPROVAL_HAND_OVER_TARGET = "browser-hand-over";
export const APPROVAL_HAND_OVER_UNTIL = "9999-12-31T23:59:59.000Z";

export interface ApprovalHandOverInput {
  readonly name: (typeof APPROVAL_HAND_OVER_SIGN_IN_FIELDS)[number];
  readonly ref: string;
  readonly words: string;
}

export interface ApprovalHandOver {
  readonly browser: (typeof APPROVAL_HAND_OVER_BROWSERS)[number];
  readonly url: string;
  readonly own?: true;
  readonly clears?: string;
  readonly spot?: string;
  readonly reason?: string;
  readonly signIn?: {
    readonly host: string;
    readonly fields: readonly ApprovalHandOverInput[];
  };
}

export const APPROVAL_MAC_CHROME_STATES = ["connected", "away"] as const;
export const APPROVAL_MAC_AWAY_TARGET = "mac-chrome-away";

export interface ApprovalMacChrome {
  readonly state: (typeof APPROVAL_MAC_CHROME_STATES)[number];
  readonly site: string;
  readonly url: string;
  readonly task: string;
  readonly standingTitle: string;
}

export interface ApprovalMacApp {
  readonly deviceId: string;
  readonly bundleId: string;
  readonly name: string;
}

export const APPROVAL_PASSWORD_USES = ["vault", "file"] as const;
export const APPROVAL_PASSWORD_TARGET = "password-card";

export type ApprovalPasswordAsk =
  | { readonly use: "vault"; readonly site: string }
  | { readonly use: "file"; readonly name: string; readonly path: string };

export const APPROVAL_ACCESS_TARGET = "device-access";

export interface ApprovalAccessAsk {
  readonly access: string;
  readonly deviceId: string | null;
  readonly deviceName: string;
}

export interface ApprovalCardRow {
  readonly label: string;
  readonly value: string;
}

export interface ApprovalCard {
  readonly rows: readonly ApprovalCardRow[];
  readonly warnings: readonly string[];
  readonly fields: readonly ApprovalCardRow[];
  readonly confirm: string;
  readonly always?: string;
  readonly decline: string;
  readonly newLogin?: { readonly name: string; readonly username: string };
}

export interface ApprovalPurchase {
  readonly site: string;
  readonly page: string;
  readonly shop: string;
  readonly items: readonly { readonly what: string; readonly quote: string }[];
  readonly total: string;
  readonly paidWith: string;
}

export interface ApprovalDisplay {
  readonly displayTitle: string | null;
  readonly bodyPreview: string | null;
  readonly askedBecause: ApprovalAskedBecause;
  readonly origin: ApprovalDisplayOrigin | null;
  readonly handOver?: ApprovalHandOver;
  readonly macChrome?: ApprovalMacChrome;
  readonly macApp?: ApprovalMacApp;
  readonly passwordAsk?: ApprovalPasswordAsk;
  readonly accessAsk?: ApprovalAccessAsk;
  readonly card?: ApprovalCard;
  readonly purchase?: ApprovalPurchase;
  readonly phoneCallId?: string;
}

export type ApprovalDisplayInput = Omit<ApprovalDisplay, "askedBecause"> & {
  readonly bodyQuotes?: true;
};

export interface GovernedApprovalRequest extends ApprovalRequest {
  readonly ownerOpens?: true;
  readonly display?: ApprovalDisplay;
  readonly intentSnapshot: GovernedActionIntent;
  readonly finalRisk: ActionRiskLevel;
  readonly recentAuthenticationRequired: boolean;
  readonly recentAuthenticationRef: string | null;
}

export const APPROVAL_FILE_TARGET = "owner-file";

export interface AmendApprovalInput {
  readonly approvalRequestId: string;
  readonly expectedRevision: number;
  readonly intentSnapshot: GovernedActionIntent;
  readonly semanticSnapshotHash: string;
  readonly display: ApprovalDisplay;
  readonly now: string;
}

export interface ResolveApprovalInput {
  readonly approvalRequestId: string;
  readonly expectedRevision: number;
  readonly semanticSnapshotHash: string;
  readonly resolution: "approved" | "denied" | "expired";
  readonly decidedAt: string;
  readonly grant: GrantRecord | null;
  readonly recentAuthenticationRef?: string | null;
  readonly ownerOpens?: true;
  readonly keptFiles?: readonly string[];
}

export interface ConsumeGrantInput {
  readonly grantId: string;
  readonly expectedRevision: number;
  readonly costMicros: number;
  readonly consumedAt: string;
  readonly usageId?: string;
  readonly intentId?: string;
  readonly runId?: RunId;
  readonly operation?: string;
}

export interface GovernedGrantScope extends GrantScope {
  readonly capabilityVersion: string;
  readonly resourceIdentities: readonly string[];
  readonly disclosure: DisclosureMode;
  readonly recipients: readonly string[];
  readonly credentialOrAccessChange: false;
}

export interface GovernedGrantRecord extends GrantRecord {
  readonly scope: GovernedGrantScope;
  readonly intentFingerprint: string | null;
}

export interface AuthorizationReservation {
  readonly id: string;
  readonly grantId: string;
  readonly intent: GovernedActionIntent;
  readonly semanticSnapshotHash: string;
  readonly status: "reserved" | "committed" | "released";
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly invocationRef: string | null;
  readonly resolvedAt: string | null;
  readonly reasonCode: string | null;
}

export interface ReserveAuthorizationInput {
  readonly grantId: string;
  readonly intent: GovernedActionIntent;
  readonly now: string;
}

export interface ApprovedOnCreation {
  readonly decidedAt: string;
  readonly grant: GrantRecord;
}

export interface AuthorizationStorePort {
  getAuthorizationReservation?(id: string): Promise<AuthorizationReservation | undefined>;
  reserveAuthorization?(input: ReserveAuthorizationInput): Promise<AuthorizationReservation>;
  releaseAuthorization?(input: {
    readonly reservationId: string;
    readonly now: string;
    readonly reasonCode: string;
  }): Promise<AuthorizationReservation>;
  commitAuthorization?(input: {
    readonly reservationId: string;
    readonly dispatchRef: string;
    readonly now: string;
  }): Promise<AuthorizationReservation>;
  isPolicyAuthorizationCurrent?(input: {
    ownerId: OwnerId;
    agentId: AgentId;
    key: string;
    revision: number;
  }): Promise<boolean>;
  createApproval(
    request: ApprovalRequest,
    approvedWith?: ApprovedOnCreation,
  ): Promise<ApprovalRequest>;
  findApprovalByIntent(intentId: string): Promise<ApprovalRequest | undefined>;
  getApproval(approvalRequestId: string): Promise<ApprovalRequest | undefined>;
  listApprovals(
    ownerId: OwnerId,
    agentId: AgentId,
    filter?: { readonly status: ApprovalRequest["status"] },
  ): Promise<readonly ApprovalRequest[]>;
  approvalChangeMarker(ownerId: OwnerId, agentId: AgentId): Promise<ApprovalChangeMarker>;
  amendApproval(input: AmendApprovalInput): Promise<ApprovalRequest>;
  resolveApproval(input: ResolveApprovalInput): Promise<ApprovalRequest>;
  listGrants(ownerId: OwnerId, agentId: AgentId): Promise<readonly GrantRecord[]>;
  consumeGrant(input: ConsumeGrantInput): Promise<GrantRecord>;
  revokeGrant(
    grantId: string,
    revokedAt: string,
    reasonCode: string,
    expectedRevision?: number,
  ): Promise<GrantRecord>;
}

export interface PermissionAllowDecision {
  readonly authorizationReservation?: {
    readonly id: string;
    readonly createdAt: string;
    readonly expiresAt: string;
  };
  readonly decision: "ALLOW";
  readonly basis: { readonly type: "policy" | "grant"; readonly ref: string };
  readonly executionScope: GrantScope;
}

export interface PermissionAskDecision {
  readonly decision: "ASK";
  readonly approvalRequest: ApprovalRequest;
}

export interface PermissionDenyDecision {
  readonly decision: "DENY";
  readonly reasonCode: ToolFailureCode;
  readonly alternativesAllowed: boolean;
  readonly automaticReview?: {
    readonly outcome: "alternative";
    readonly reasonCode: string;
    readonly suggestionRef: string | null;
  };
}

export type PermissionDecision =
  | PermissionAllowDecision
  | PermissionAskDecision
  | PermissionDenyDecision;
