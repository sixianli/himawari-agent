import type {
  ApprovalPurchase,
  ApprovedOnCreation,
  AuthorizationStorePort,
  GovernedActionIntent,
  GovernedApprovalRequest,
  GovernedGrantRecord,
} from "../ports/authorization.js";
import { APPROVAL_FILE_TARGET } from "../ports/authorization.js";
import { ApplicationPortError, PORT_ERROR_CODES, type PortErrorCode } from "../ports/common.js";
import type { ClockPort } from "../ports/system.js";
import { actionIntentFingerprintMatches, keptSameFiles } from "./action-intent-snapshot.js";
import { sameClassification } from "./model-visibility.js";
import { grantCoversIntent } from "./permission-service.js";
import { samePurchase } from "./purchase.js";

export type GovernedApprovalResponse =
  | { readonly decision: "denied"; readonly ownerOpens?: true }
  | {
      readonly decision: "approved";
      readonly grant: GovernedGrantRecord;
      readonly recentAuthenticationRef: string | null;
      readonly purchase?: ApprovalPurchase | null;
      readonly keptFiles?: readonly string[];
    };

export class ApprovalService {
  private readonly dependencies: {
    readonly store: AuthorizationStorePort;
    readonly clock: ClockPort;
  };

  constructor(dependencies: { readonly store: AuthorizationStorePort; readonly clock: ClockPort }) {
    this.dependencies = dependencies;
  }

  async respond(input: {
    readonly approvalRequestId: string;
    readonly expectedRevision: number;
    readonly semanticSnapshotHash: string;
    readonly response: GovernedApprovalResponse;
  }): Promise<GovernedApprovalRequest> {
    const current = (await this.dependencies.store.getApproval(input.approvalRequestId)) as
      | GovernedApprovalRequest
      | undefined;
    if (!current) this.fail(PORT_ERROR_CODES.NOT_FOUND, "Approval not found");
    if (
      current.semanticSnapshotHash !== input.semanticSnapshotHash ||
      !actionIntentFingerprintMatches(current.intentSnapshot, input.semanticSnapshotHash)
    )
      this.fail(PORT_ERROR_CODES.CONFLICT, "Approval semantic snapshot hash changed");
    const keptFiles = input.response.decision === "approved" ? input.response.keptFiles : undefined;
    if (current.status !== "pending") {
      if (
        current.status === "approved" &&
        input.response.decision === "approved" &&
        !keptSameFiles(current.keptFiles, keptFiles)
      )
        this.fail(PORT_ERROR_CODES.CONFLICT, "Another answer already kept different files");
      return this.dependencies.store.resolveApproval({
        approvalRequestId: current.id,
        expectedRevision: input.expectedRevision,
        semanticSnapshotHash: input.semanticSnapshotHash,
        resolution: input.response.decision,
        decidedAt: this.dependencies.clock.now(),
        grant: input.response.decision === "approved" ? input.response.grant : null,
        recentAuthenticationRef:
          input.response.decision === "approved" ? input.response.recentAuthenticationRef : null,
      }) as Promise<GovernedApprovalRequest>;
    }
    if (current.revision !== input.expectedRevision)
      this.fail(PORT_ERROR_CODES.CONFLICT, "Approval response is stale");
    const now = this.dependencies.clock.now();
    if (now >= current.expiresAt) {
      return this.dependencies.store.resolveApproval({
        approvalRequestId: current.id,
        expectedRevision: current.revision,
        semanticSnapshotHash: current.semanticSnapshotHash,
        resolution: "expired",
        decidedAt: now,
        grant: null,
      }) as Promise<GovernedApprovalRequest>;
    }
    if (
      input.response.decision === "approved" &&
      current.recentAuthenticationRequired &&
      !input.response.recentAuthenticationRef
    )
      this.fail(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "Recent Owner authentication is required");
    if (
      input.response.decision === "approved" &&
      current.display?.purchase &&
      !samePurchase(current.display.purchase, input.response.purchase ?? null)
    )
      this.fail(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "The Owner's answer does not name the purchase on the card",
      );
    if (input.response.decision === "approved")
      this.assertGrantMatches(current, input.response.grant, now);
    if (
      keptFiles?.some(
        (path) =>
          !current.intentSnapshot.targets.some(
            ({ type, ref }) => type === APPROVAL_FILE_TARGET && ref === path,
          ),
      )
    )
      this.fail(PORT_ERROR_CODES.INVALID_OPERATION, "A kept file is not on this card");
    return this.dependencies.store.resolveApproval({
      approvalRequestId: current.id,
      expectedRevision: current.revision,
      semanticSnapshotHash: current.semanticSnapshotHash,
      resolution: input.response.decision,
      decidedAt: now,
      grant: input.response.decision === "approved" ? input.response.grant : null,
      recentAuthenticationRef:
        input.response.decision === "approved" ? input.response.recentAuthenticationRef : null,
      ...(input.response.decision === "denied" && input.response.ownerOpens
        ? { ownerOpens: input.response.ownerOpens }
        : {}),
      ...(keptFiles?.length ? { keptFiles } : {}),
    }) as Promise<GovernedApprovalRequest>;
  }

  approvedOnCreation(
    request: GovernedApprovalRequest,
    grant: GovernedGrantRecord,
  ): ApprovedOnCreation {
    const now = this.dependencies.clock.now();
    if (now >= request.expiresAt)
      this.fail(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "Approval expired before durable decision");
    if (!actionIntentFingerprintMatches(request.intentSnapshot, request.semanticSnapshotHash))
      this.fail(PORT_ERROR_CODES.CONFLICT, "Approval semantic snapshot hash changed");
    if (request.recentAuthenticationRequired || request.display?.purchase)
      this.fail(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "Only the Owner answers this approval");
    this.assertGrantMatches(request, grant, now);
    return { decidedAt: now, grant };
  }

  private assertGrantMatches(
    current: GovernedApprovalRequest,
    grant: GovernedGrantRecord,
    now: string,
  ): void {
    this.assertGrantDoesNotExpand(current.intentSnapshot, grant);
    if (
      grant.sourceApprovalRequestId !== current.id ||
      grant.validFrom > now ||
      grant.expiresAt <= now ||
      grant.uses !== 0 ||
      grant.spentCostMicros !== 0 ||
      grant.revokedAt !== null ||
      grant.revision !== 1 ||
      (grant.kind === "one_time" &&
        (grant.maxUses !== 1 ||
          grant.expiresAt > current.expiresAt ||
          grant.expiresAt > current.intentSnapshot.expiresAt ||
          grant.intentFingerprint === null ||
          !actionIntentFingerprintMatches(current.intentSnapshot, grant.intentFingerprint)))
    ) {
      this.fail(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Grant does not match this approval lifetime or identity",
      );
    }
  }

  private assertGrantDoesNotExpand(intent: GovernedActionIntent, grant: GovernedGrantRecord): void {
    const scope = grant.scope;
    if (
      grant.ownerId !== intent.ownerId ||
      grant.agentId !== intent.agentId ||
      scope.capabilityRef !== intent.capabilityRef ||
      scope.capabilityVersion !== intent.capabilityVersion ||
      scope.operations.some((operation) => operation !== intent.operation) ||
      scope.resourcePrefixes.length > 0 ||
      scope.resourceIdentities.some((ref) => !intent.resourceRefs.includes(ref)) ||
      scope.recipients.some((recipient) => !intent.recipients.includes(recipient)) ||
      scope.maxCostMicrosPerUse > intent.estimatedCostMicros ||
      !sameClassification(scope.maxDataClassification, intent.dataClassification) ||
      scope.disclosure !== intent.disclosure ||
      scope.sideEffects.some((effect) => effect !== intent.sideEffect) ||
      scope.maxFrequency.count > intent.frequency.count ||
      (intent.frequency.intervalMs !== null &&
        (scope.maxFrequency.intervalMs === null ||
          scope.maxFrequency.intervalMs < intent.frequency.intervalMs)) ||
      !grantCoversIntent(grant, intent, this.dependencies.clock.now())
    )
      this.fail(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Approval response expands or changes intent scope",
      );
  }

  private fail(code: PortErrorCode, message: string): never {
    throw new ApplicationPortError(code, message);
  }
}
