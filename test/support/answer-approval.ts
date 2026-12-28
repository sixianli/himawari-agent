import {
  ApprovalService,
  type AuthorizationStorePort,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
} from "@himawari-agent/application";

export async function answerApproval(
  store: AuthorizationStorePort,
  approval: GovernedApprovalRequest,
  decision: "approved" | "denied",
  next: (scope: string) => string,
  recentAuthenticationRef: string | null = null,
  purchase = approval.display?.purchase ?? null,
): Promise<void> {
  const clock = { now: () => new Date().toISOString() };
  const ids = { next };
  const intent = approval.intentSnapshot as GovernedActionIntent;
  const grant =
    decision === "approved"
      ? new GrantService({ store, clock, ids }).create({
          kind: "one_time",
          intent,
          approvalRequestId: approval.id,
          expiresAt: intent.expiresAt,
          maxUses: 1,
          maxTotalCostMicros: 0,
          scope: {
            capabilityRef: intent.capabilityRef,
            capabilityVersion: intent.capabilityVersion,
            operations: [intent.operation],
            exactResourceRef: intent.resourceRef,
            resourceIdentities: [...intent.resourceRefs],
            resourcePrefixes: [],
            maxDataClassification: intent.dataClassification,
            sideEffects: [intent.sideEffect],
            maxCostMicrosPerUse: 0,
            maxFrequency: intent.frequency,
            disclosure: intent.disclosure,
            recipients: [...intent.recipients],
            credentialOrAccessChange: false,
          },
        })
      : undefined;
  await new ApprovalService({ store, clock }).respond({
    approvalRequestId: approval.id,
    expectedRevision: approval.revision,
    semanticSnapshotHash: approval.semanticSnapshotHash,
    response: grant
      ? { decision, grant, recentAuthenticationRef, purchase }
      : { decision: "denied" },
  } as never);
}
