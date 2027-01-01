import { classificationRank, highestClassification } from "@himawari-agent/domain";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type {
  ActionIntent,
  AmendApprovalInput,
  ApprovalDisplay,
  ApprovalRequest,
  GovernedActionIntent,
  GovernedApprovalRequest,
  GovernedGrantRecord,
  GrantRecord,
  ResolveApprovalInput,
} from "../ports/authorization.js";

export function canonicalAuthorizationSnapshot(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item !== null && typeof item === "object") {
      return Object.fromEntries(
        Object.entries(item)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, nested]) => [key, normalize(nested)]),
      );
    }
    return item;
  };
  return JSON.stringify(normalize(value));
}

export function actionIntentFingerprint(intent: ActionIntent): string {
  if (!("contractVersion" in intent) || intent.contractVersion !== "authorization.v2") {
    return legacyActionIntentFingerprint(intent);
  }
  return `intent.v2.sha256:${bytesToHex(
    sha256(
      new TextEncoder().encode(
        `himawari.authorization.v2\0${canonicalAuthorizationSnapshot(intent)}`,
      ),
    ),
  )}`;
}

export function actionIntentFingerprintMatches(
  intent: ActionIntent | GovernedActionIntent,
  hash: string,
): boolean {
  return (
    hash === actionIntentFingerprint(intent) ||
    (/^intent-[0-9a-f]{8}$/.test(hash) && hash === legacyActionIntentFingerprint(intent))
  );
}

export function approvalMatchesIntent(approval: ApprovalRequest, intent: ActionIntent): boolean {
  return (
    approval.ownerId === intent.ownerId &&
    approval.agentId === intent.agentId &&
    approval.runId === intent.runId &&
    approval.intentId === intent.id &&
    canonicalAuthorizationSnapshot(approval.intentSnapshot) ===
      canonicalAuthorizationSnapshot(intent) &&
    actionIntentFingerprintMatches(approval.intentSnapshot, approval.semanticSnapshotHash)
  );
}

function fnv1a(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let hash = 2_166_136_261;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 16_777_619);
  }
  return `intent-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function legacyActionIntentFingerprint(intent: ActionIntent): string {
  const governed = intent as Partial<import("../ports/authorization.js").GovernedActionIntent>;
  return fnv1a(
    JSON.stringify({
      id: intent.id,
      ownerId: intent.ownerId,
      agentId: intent.agentId,
      runId: intent.runId,
      capabilityRef: intent.capabilityRef,
      operation: intent.operation,
      resourceRef: intent.resourceRef,
      dataClassification: intent.dataClassification,
      sideEffect: intent.sideEffect,
      estimatedCostMicros: intent.estimatedCostMicros,
      frequency: intent.frequency,
      idempotencyKey: intent.idempotencyKey,
      reversible: intent.reversible,
      requestedAt: intent.requestedAt,
      ...(governed.contractVersion === "authorization.v2"
        ? {
            contractVersion: governed.contractVersion,
            threadId: governed.threadId,
            actionKind: governed.actionKind,
            capabilityVersion: governed.capabilityVersion,
            targets: governed.targets,
            resourceRefs: governed.resourceRefs,
            disclosure: governed.disclosure,
            recipients: governed.recipients,
            credentialOrAccessChange: governed.credentialOrAccessChange,
            expiresAt: governed.expiresAt,
            modelClassification: governed.modelClassification,
            deterministicFacts: governed.deterministicFacts,
            finalRisk: governed.finalRisk,
          }
        : {}),
    }),
  );
}

export function intentCoveringMore(
  intent: GovernedActionIntent,
  targets: GovernedActionIntent["targets"],
  dataClassification: GovernedActionIntent["dataClassification"] = intent.dataClassification,
): GovernedActionIntent {
  const key = ({ type, ref }: GovernedActionIntent["targets"][number]) =>
    JSON.stringify([type, ref]);
  const known = new Set(intent.targets.map(key));
  return {
    ...intent,
    targets: [...intent.targets, ...targets.filter((target) => !known.has(key(target)))],
    dataClassification: highestClassification(intent.dataClassification, [dataClassification]),
  };
}

export function amendedApproval(
  current: ApprovalRequest,
  input: AmendApprovalInput,
): GovernedApprovalRequest | null {
  const {
    targets: before,
    dataClassification: _,
    ...unchanged
  } = current.intentSnapshot as GovernedActionIntent;
  const { targets, dataClassification: __, ...kept } = input.intentSnapshot;
  if (
    current.status !== "pending" ||
    current.revision !== input.expectedRevision ||
    input.now >= current.expiresAt ||
    canonicalAuthorizationSnapshot(unchanged) !== canonicalAuthorizationSnapshot(kept) ||
    classificationRank(input.intentSnapshot.dataClassification) <
      classificationRank(current.intentSnapshot.dataClassification) ||
    canonicalAuthorizationSnapshot(targets.slice(0, before.length)) !==
      canonicalAuthorizationSnapshot(before) ||
    input.semanticSnapshotHash !== actionIntentFingerprint(input.intentSnapshot)
  )
    return null;
  return {
    ...(current as GovernedApprovalRequest),
    revision: current.revision + 1,
    intentSnapshot: input.intentSnapshot,
    semanticSnapshotHash: input.semanticSnapshotHash,
    display: input.display,
  };
}

export const APPROVAL_RUN_OVER = "APPROVAL_RUN_OVER";

export function approvalOutlivesRun({
  answerGoesTo,
}: Pick<ApprovalRequest, "answerGoesTo">): boolean {
  return answerGoesTo === "program";
}

export function approvalHandsOver(display: ApprovalDisplay | undefined): boolean {
  return (
    display?.handOver !== undefined ||
    display?.passwordAsk !== undefined ||
    display?.accessAsk !== undefined ||
    display?.macChrome?.state === "away"
  );
}

export function keptSameFiles(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  const kept = (files: readonly string[] = []) =>
    canonicalAuthorizationSnapshot([...new Set(files)].sort());
  return kept(left) === kept(right);
}

export function isApprovalResolutionReplay(
  current: ApprovalRequest,
  input: ResolveApprovalInput,
  storedGrant: GrantRecord | undefined,
): boolean {
  if (
    current.status !== input.resolution ||
    current.revision !== input.expectedRevision + 1 ||
    current.semanticSnapshotHash !== input.semanticSnapshotHash ||
    current.grantId !== (input.grant?.id ?? null)
  )
    return false;
  if (input.resolution !== "approved") return input.grant === null;
  if (!storedGrant || !input.grant) return false;
  const immutable = (grant: GrantRecord) => ({
    ...grant,
    revision: 1,
    uses: 0,
    spentCostMicros: 0,
    revokedAt: null,
    revocationReasonCode: null,
  });
  return (
    canonicalAuthorizationSnapshot(immutable(storedGrant)) ===
      canonicalAuthorizationSnapshot(input.grant) &&
    ((current as ApprovalRequest & { recentAuthenticationRef?: string | null })
      .recentAuthenticationRef ?? null) === (input.recentAuthenticationRef ?? null)
  );
}

export function governedGrantAuthorityCovers(
  grant: GovernedGrantRecord,
  intent: GovernedActionIntent,
  now: string,
): boolean {
  const scope = grant.scope;
  return (
    grant.ownerId === intent.ownerId &&
    grant.agentId === intent.agentId &&
    (grant.kind !== "long_term" || (intent.actionKind === "READ" && intent.finalRisk === "LOW")) &&
    grant.revokedAt === null &&
    now >= grant.validFrom &&
    now < grant.expiresAt &&
    now < intent.expiresAt &&
    scope.capabilityRef === intent.capabilityRef &&
    scope.capabilityVersion === intent.capabilityVersion &&
    scope.operations.includes(intent.operation) &&
    scope.disclosure === intent.disclosure &&
    classificationRank(intent.dataClassification) <=
      classificationRank(scope.maxDataClassification) &&
    scope.sideEffects.includes(intent.sideEffect) &&
    scope.maxCostMicrosPerUse >= intent.estimatedCostMicros &&
    intent.frequency.count <= scope.maxFrequency.count &&
    (intent.frequency.intervalMs === null ||
      (scope.maxFrequency.intervalMs !== null &&
        intent.frequency.intervalMs >= scope.maxFrequency.intervalMs)) &&
    intent.resourceRefs.every(
      (ref) =>
        scope.resourceIdentities.includes(ref) ||
        scope.resourcePrefixes.some((prefix) => ref.startsWith(prefix)),
    ) &&
    intent.recipients.every((ref) => scope.recipients.includes(ref)) &&
    (grant.intentFingerprint === null ||
      actionIntentFingerprintMatches(intent, grant.intentFingerprint))
  );
}
