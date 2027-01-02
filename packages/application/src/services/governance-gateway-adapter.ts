import type { AgentId, OwnerId } from "@himawari-agent/domain";
import { highestClassification } from "@himawari-agent/domain";
import {
  type DataClassification,
  type GatewayV2Command,
  type GatewayV2Query,
  type GatewayV2Snapshot,
  gatewayV2MessageSchema,
} from "@himawari-agent/gateway-contracts";
import type {
  ApprovalDisplayOrigin,
  ApprovalRequest,
  AuthorizationStorePort,
  GovernedApprovalRequest,
} from "../ports/authorization.js";
import { ApplicationPortError, PORT_ERROR_CODES } from "../ports/common.js";
import type {
  GatewayAuthenticationContext,
  GatewayCommandResult,
  GatewayV2CommandExecution,
  GatewayV2ControlPlanePort,
  GatewayV2QueryContext,
  GatewayV2ReadModelPort,
  GatewayV2StreamItem,
} from "../ports/gateway.js";
import type {
  GovernanceDependencyReadPort,
  GovernanceMutationReceipt,
  GovernanceMutationReceiptStorePort,
} from "../ports/governance.js";
import type { AuditLedgerPort } from "../ports/observability.js";
import type { RecentAuthenticationGuardPort } from "../ports/recent-authentication.js";
import type { ClockPort } from "../ports/system.js";
import { APPROVAL_RUN_OVER, keptSameFiles } from "./action-intent-snapshot.js";
import type { ApprovalService } from "./approval-service.js";
import type { GrantService } from "./grant-service.js";
import { threadCommandFingerprint } from "./thread-command-service.js";

type GovernanceQuery = Extract<
  GatewayV2Query,
  {
    readonly type: "approval.list" | "approval.detail";
  }
>;

type GovernanceCommand = Extract<
  GatewayV2Command,
  {
    readonly type: "approval.respond";
  }
>;

const GOVERNANCE_QUERY_TYPES = new Set<GatewayV2Query["type"]>([
  "approval.list",
  "approval.detail",
]);

const GOVERNANCE_COMMAND_TYPES = new Set<GatewayV2Command["type"]>(["approval.respond"]);

type GatewayClassification = DataClassification;

function maximumClassification(
  left: GatewayClassification,
  right: GatewayClassification,
): GatewayClassification {
  return highestClassification(left, [right]);
}

function lowerRisk(value: string): "low" | "medium" | "high" | "critical" {
  const normalized = value.toLowerCase();
  if (["low", "medium", "high", "critical"].includes(normalized)) {
    return normalized as "low" | "medium" | "high" | "critical";
  }
  throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, `Unknown risk ${value}`);
}

function effectiveApprovalStatus(
  approval: ApprovalRequest,
  now: string,
): ApprovalRequest["status"] {
  return approval.status === "pending" && now >= approval.expiresAt ? "expired" : approval.status;
}

function governedApproval(value: ApprovalRequest): value is GovernedApprovalRequest {
  const candidate = value as Partial<GovernedApprovalRequest>;
  const intent = value.intentSnapshot as Partial<GovernedApprovalRequest["intentSnapshot"]>;
  return (
    intent.contractVersion === "authorization.v2" &&
    typeof candidate.finalRisk === "string" &&
    typeof candidate.recentAuthenticationRequired === "boolean"
  );
}

function parseSnapshot(value: unknown): GatewayV2Snapshot {
  const parsed = gatewayV2MessageSchema.parse(value);
  if (parsed.kind !== "snapshot") {
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "Governance Gateway adapter produced a non-snapshot response",
    );
  }
  return parsed;
}

function responseId(prefix: string, messageId: string): string {
  return `${prefix}:${messageId}`.slice(0, 128);
}

function distinctSorted(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function paginate(
  refs: readonly string[],
  afterCursor: string | null,
  limit: number,
): { readonly itemRefs: readonly string[]; readonly nextCursor: string | null } {
  let start = 0;
  if (afterCursor !== null) {
    const index = refs.indexOf(afterCursor);
    if (index < 0) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_FOUND,
        `Collection cursor ${afterCursor} is not present in the authoritative snapshot`,
        { cursor: afterCursor },
      );
    }
    start = index + 1;
  }
  const itemRefs = refs.slice(start, start + limit);
  const nextCursor = start + itemRefs.length < refs.length ? (itemRefs.at(-1) ?? null) : null;
  return { itemRefs, nextCursor };
}

function isGovernanceQuery(query: GatewayV2Query): query is GovernanceQuery {
  return GOVERNANCE_QUERY_TYPES.has(query.type);
}

function isGovernanceCommand(command: GatewayV2Command): command is GovernanceCommand {
  return GOVERNANCE_COMMAND_TYPES.has(command.type);
}

export interface GovernanceGatewayV2ReadModelDependencies {
  readonly delegate: GatewayV2ReadModelPort;
  readonly authorization: AuthorizationStorePort;
  readonly dependencies: GovernanceDependencyReadPort;
  readonly clock: ClockPort;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly approvalOrigin?: (threadId: string) => Promise<ApprovalDisplayOrigin | null>;
  readonly approvalChatApp?: (runId: string) => Promise<string | null>;
}

export class GovernanceGatewayV2ReadModel implements GatewayV2ReadModelPort {
  readonly #dependencies: GovernanceGatewayV2ReadModelDependencies;

  constructor(dependencies: GovernanceGatewayV2ReadModelDependencies) {
    this.#dependencies = dependencies;
  }

  async query(query: GatewayV2Query, context?: GatewayV2QueryContext): Promise<GatewayV2Snapshot> {
    if (!isGovernanceQuery(query)) return this.#dependencies.delegate.query(query, context);
    this.#assertScope(query);
    switch (query.type) {
      case "approval.list": {
        const approvals = (
          await this.#dependencies.authorization.listApprovals(
            this.#dependencies.ownerId,
            this.#dependencies.agentId,
          )
        ).filter(
          (approval) =>
            governedApproval(approval) &&
            (query.payload.status === null ||
              effectiveApprovalStatus(approval, this.#dependencies.clock.now()) ===
                query.payload.status),
        );
        return this.#collection(
          query,
          "approvals",
          distinctSorted(approvals.map(({ id }) => id)),
          query.payload.afterCursor,
          query.payload.limit,
        );
      }
      case "approval.detail":
        return this.#approvalSnapshot(query);
    }
  }

  subscribe(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly afterCursor: string | null;
    readonly signal?: AbortSignal;
  }): AsyncIterable<GatewayV2StreamItem> {
    return this.#dependencies.delegate.subscribe(input);
  }

  #assertScope(query: GovernanceQuery): void {
    if (
      query.scope.ownerId !== this.#dependencies.ownerId ||
      query.scope.agentId !== this.#dependencies.agentId
    ) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Governance query is outside the configured Owner and Agent scope",
      );
    }
  }

  #envelope(
    query: GovernanceQuery,
    type: GatewayV2Snapshot["type"],
    dataClassification: GatewayClassification,
    risk: "low" | "medium" | "high" | "critical",
  ) {
    return {
      schemaVersion: query.schemaVersion,
      kind: "snapshot" as const,
      type,
      messageId: responseId("snapshot", query.messageId),
      correlationId: query.correlationId,
      causationId: query.messageId,
      dataClassification,
      risk,
      authorizationRef: query.authorizationRef,
      scope: query.scope,
      authority: query.authority,
      actor: { actorType: "system" as const, actorId: "governance-gateway" },
    };
  }

  #collection(
    query: GovernanceQuery,
    category: "approvals",
    refs: readonly string[],
    afterCursor: string | null,
    limit: number,
  ): GatewayV2Snapshot {
    const generatedAt = this.#dependencies.clock.now();
    const page = paginate(refs, afterCursor, limit);
    return parseSnapshot({
      ...this.#envelope(query, "collection.snapshot", "private", "low"),
      payload: {
        category,
        ...page,
        snapshotRef: responseId(`snapshot-${category}`, query.messageId),
        generatedAt,
      },
    });
  }

  async #approvalSnapshot(
    query: Extract<GovernanceQuery, { readonly type: "approval.detail" }>,
  ): Promise<GatewayV2Snapshot> {
    const approval = await this.#dependencies.authorization.getApproval(
      query.payload.approvalRequestId,
    );
    if (!approval || !governedApproval(approval)) {
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "Governed Approval not found");
    }
    if (
      approval.ownerId !== this.#dependencies.ownerId ||
      approval.agentId !== this.#dependencies.agentId
    ) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Approval is outside scope",
      );
    }
    const intent = approval.intentSnapshot;
    const generatedAt = this.#dependencies.clock.now();
    const trueResultRef = await this.#dependencies.dependencies.trueResultRefForApproval(
      approval.id,
    );
    const origin =
      (approval.display && (await this.#dependencies.approvalOrigin?.(intent.threadId))) ||
      approval.display?.origin;
    const chatApp = origin
      ? ((await this.#dependencies.approvalChatApp?.(approval.runId)) ?? null)
      : null;
    return parseSnapshot({
      ...this.#envelope(
        query,
        "approval.snapshot",
        maximumClassification("private", intent.dataClassification),
        lowerRisk(approval.finalRisk),
      ),
      payload: {
        approvalRequestId: approval.id,
        revision: approval.revision,
        status: effectiveApprovalStatus(approval, generatedAt),
        deliveryState: approval.deliveryState,
        semanticSnapshotHash: approval.semanticSnapshotHash,
        finalRisk: lowerRisk(approval.finalRisk),
        recentAuthenticationRequired: approval.recentAuthenticationRequired,
        recentAuthenticationRef: approval.recentAuthenticationRef,
        requestedAt: approval.requestedAt,
        expiresAt: approval.expiresAt,
        decidedAt: approval.decidedAt,
        grantId: approval.grantId,
        display: approval.display
          ? {
              displayTitle: approval.display.displayTitle,
              bodyPreview: approval.display.bodyPreview,
              askedBecause:
                approval.display.askedBecause.kind === "rule"
                  ? {
                      kind: "rule",
                      ruleId: approval.display.askedBecause.ruleId,
                      ruleText: approval.display.askedBecause.ruleText,
                    }
                  : { kind: "no_rule_allows", ruleId: null, ruleText: null },
              origin: origin
                ? {
                    threadId: origin.threadId,
                    threadTitle: origin.threadTitle,
                    task: origin.task ?? null,
                    subthread: origin.subthread ?? null,
                    chatApp,
                  }
                : null,
              card: approval.display.card
                ? {
                    rows: approval.display.card.rows.map(({ label, value }) => ({ label, value })),
                    warnings: [...approval.display.card.warnings],
                    fields: approval.display.card.fields.map(({ label, value }) => ({
                      label,
                      value,
                    })),
                    confirm: approval.display.card.confirm,
                    always: approval.display.card.always ?? null,
                    decline: approval.display.card.decline,
                    newLogin: approval.display.card.newLogin
                      ? {
                          name: approval.display.card.newLogin.name,
                          username: approval.display.card.newLogin.username,
                        }
                      : null,
                  }
                : null,
              phoneCallId: approval.display.phoneCallId ?? null,
              handOver: approval.display.handOver
                ? {
                    browser: approval.display.handOver.browser,
                    spot: approval.display.handOver.spot ?? null,
                    signIn: approval.display.handOver.signIn
                      ? {
                          host: approval.display.handOver.signIn.host,
                          fields: approval.display.handOver.signIn.fields.map(({ name }) => name),
                        }
                      : null,
                  }
                : null,
              passwordAsk: approval.display.passwordAsk
                ? {
                    use: approval.display.passwordAsk.use,
                    name:
                      approval.display.passwordAsk.use === "file"
                        ? approval.display.passwordAsk.name
                        : approval.display.passwordAsk.site,
                  }
                : null,
              accessAsk: approval.display.accessAsk
                ? {
                    access: approval.display.accessAsk.access,
                    deviceId: approval.display.accessAsk.deviceId,
                    deviceName: approval.display.accessAsk.deviceName,
                  }
                : null,
              macChrome: approval.display.macChrome
                ? {
                    state: approval.display.macChrome.state,
                    site: approval.display.macChrome.site,
                    url: approval.display.macChrome.url,
                  }
                : null,
              macApp: approval.display.macApp
                ? {
                    deviceId: approval.display.macApp.deviceId,
                    bundleId: approval.display.macApp.bundleId,
                    name: approval.display.macApp.name,
                  }
                : null,
              purchase: approval.display.purchase
                ? {
                    site: approval.display.purchase.site,
                    page: approval.display.purchase.page,
                    shop: approval.display.purchase.shop,
                    items: approval.display.purchase.items.map(({ what, quote }) => ({
                      what,
                      quote,
                    })),
                    total: approval.display.purchase.total,
                    paidWith: approval.display.purchase.paidWith,
                  }
                : null,
            }
          : null,
        intent: {
          intentId: intent.id,
          threadId: intent.threadId,
          runId: intent.runId,
          actionKind: intent.actionKind,
          capabilityRef: intent.capabilityRef,
          capabilityVersion: intent.capabilityVersion,
          operation: intent.operation,
          targetRefs: intent.targets.map(({ ref }) => ref),
          resourceRefs: intent.resourceRefs,
          dataClassification: intent.dataClassification,
          disclosure: intent.disclosure,
          recipientRefs: intent.recipients,
          sideEffect: intent.sideEffect,
          estimatedCostMicros: intent.estimatedCostMicros,
          frequency: intent.frequency,
          credentialOrAccessChange: intent.credentialOrAccessChange,
          reversible: intent.reversible,
          idempotencyKey: intent.idempotencyKey,
          deterministicFactCodes: intent.deterministicFacts.map(({ code }) => code),
          modelReasonCode: intent.modelClassification.reasonCode,
          requestedAt: intent.requestedAt,
          expiresAt: intent.expiresAt,
        },
        trueResultRef,
        generatedAt,
      },
    });
  }
}

export interface GovernanceGatewayV2ControlPlaneDependencies {
  readonly delegate: GatewayV2ControlPlanePort;
  readonly receipts: GovernanceMutationReceiptStorePort;
  readonly authorization: AuthorizationStorePort;
  readonly approvalService: ApprovalService;
  readonly grantService: GrantService;
  readonly audit: AuditLedgerPort;
  readonly clock: ClockPort;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly recentAuthentication?: RecentAuthenticationGuardPort;
  readonly onApprovalResolved?: (approval: ApprovalRequest) => Promise<void>;
}

interface ReceiptAttempt {
  readonly receipt: GovernanceMutationReceipt;
  readonly recovering: boolean;
  readonly completedResult: GatewayCommandResult | null;
}

export class GovernanceGatewayV2ControlPlane implements GatewayV2ControlPlanePort {
  readonly #dependencies: GovernanceGatewayV2ControlPlaneDependencies;

  constructor(dependencies: GovernanceGatewayV2ControlPlaneDependencies) {
    this.#dependencies = dependencies;
  }

  async execute(input: GatewayV2CommandExecution): Promise<GatewayCommandResult> {
    if (!isGovernanceCommand(input.command)) return this.#dependencies.delegate.execute(input);
    this.#assertCommand(input.authentication, input.command);
    const attempt = await this.#begin(input.command);
    if (attempt.completedResult) return attempt.completedResult;

    const resultRef = await this.#mutate(input.authentication, input.command);
    await this.#appendAudit(input.command, resultRef);
    const completed = await this.#dependencies.receipts.complete(
      {
        ...attempt.receipt,
        revision: attempt.receipt.revision + 1,
        phase: "completed",
        resultRef,
        committedAt: this.#dependencies.clock.now(),
      },
      attempt.receipt.revision,
    );
    return Object.freeze({
      resultRef: completed.resultRef as string,
      replayed: attempt.recovering,
    });
  }

  #assertCommand(authentication: GatewayAuthenticationContext, command: GovernanceCommand): void {
    if (
      command.scope.ownerId !== this.#dependencies.ownerId ||
      command.scope.agentId !== this.#dependencies.agentId ||
      authentication.ownerId !== this.#dependencies.ownerId ||
      authentication.subjectId !== command.actor.actorId ||
      command.actor.actorType !== "owner" ||
      command.authorizationRef === null
    ) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Governance mutations require the scoped authenticated Owner and authorization",
      );
    }
  }

  async #begin(command: GovernanceCommand): Promise<ReceiptAttempt> {
    const fingerprint = this.#fingerprint(command);
    let receipt = await this.#dependencies.receipts.get(
      this.#dependencies.ownerId,
      this.#dependencies.agentId,
      command.idempotencyKey,
    );
    let recovering = receipt !== undefined;
    if (!receipt) {
      const created: GovernanceMutationReceipt = {
        ownerId: this.#dependencies.ownerId,
        agentId: this.#dependencies.agentId,
        idempotencyKey: command.idempotencyKey,
        revision: 1,
        commandType: command.type,
        semanticFingerprint: fingerprint,
        phase: "executing",
        resultRef: null,
        startedAt: this.#dependencies.clock.now(),
        committedAt: null,
      };
      try {
        receipt = await this.#dependencies.receipts.create(created);
      } catch (error) {
        if (
          !(error instanceof ApplicationPortError) ||
          (error.code !== PORT_ERROR_CODES.DUPLICATE && error.code !== PORT_ERROR_CODES.CONFLICT)
        ) {
          throw error;
        }
        receipt = await this.#dependencies.receipts.get(
          this.#dependencies.ownerId,
          this.#dependencies.agentId,
          command.idempotencyKey,
        );
        recovering = true;
      }
    }
    if (!receipt) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.PROVIDER_FAILURE,
        "Governance receipt could not be established",
      );
    }
    if (receipt.commandType !== command.type || receipt.semanticFingerprint !== fingerprint) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.CONFLICT,
        "Governance idempotency key was already used for a different command",
        { idempotencyKey: command.idempotencyKey },
      );
    }
    return {
      receipt,
      recovering,
      completedResult:
        receipt.phase === "completed"
          ? Object.freeze({ resultRef: receipt.resultRef as string, replayed: true })
          : null,
    };
  }

  #fingerprint(command: GovernanceCommand): string {
    return threadCommandFingerprint({
      type: command.type,
      scope: command.scope,
      authority: command.authority,
      actor: command.actor,
      dataClassification: command.dataClassification,
      risk: command.risk,
      authorizationRef: command.authorizationRef,
      payload: command.payload,
    }).replace("thread-command", "governance-command");
  }

  async #mutate(
    authentication: GatewayAuthenticationContext,
    command: GovernanceCommand,
  ): Promise<string> {
    switch (command.type) {
      case "approval.respond":
        return this.#respondApproval(authentication, command);
    }
  }

  async #respondApproval(
    authentication: GatewayAuthenticationContext,
    command: Extract<GovernanceCommand, { readonly type: "approval.respond" }>,
  ): Promise<string> {
    if (command.payload.editedPayloadRef !== null) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "Edited Approval payloads require a newly frozen ActionIntent",
      );
    }
    const current = await this.#dependencies.authorization.getApproval(
      command.payload.approvalRequestId,
    );
    if (!current || !governedApproval(current)) {
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "Governed Approval not found");
    }
    this.#assertAuthorizationScope(current.ownerId, current.agentId, "Approval");
    const ownerOpens = command.payload.decision === "owner_opens";
    if (ownerOpens && current.display?.macChrome?.state !== "away")
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "Only a card waiting for the Mac can be left to the Owner",
      );
    const decision = command.payload.decision === "approved" ? "approved" : "denied";
    const gaveThisAnswer = (approval: ApprovalRequest) =>
      approval.revision === command.payload.expectedRevision + 1 &&
      approval.status === decision &&
      approval.semanticSnapshotHash === command.payload.semanticSnapshotHash &&
      (decision === "denied" || keptSameFiles(approval.keptFiles, command.payload.keptFiles));
    if (gaveThisAnswer(current)) {
      await this.#dependencies.onApprovalResolved?.(current).catch(() => undefined);
      return `approval:${current.id}:revision-${current.revision}`;
    }
    if (decision === "approved" && current.recentAuthenticationRequired) {
      await this.#assertRecentAuthentication(
        authentication,
        command.payload.recentAuthenticationRef,
      );
    }
    const response =
      decision === "denied"
        ? ({ decision, ...(ownerOpens ? { ownerOpens } : {}) } as const)
        : ({
            decision: "approved" as const,
            grant: this.#dependencies.grantService.create({
              kind: "one_time",
              intent: current.intentSnapshot,
              approvalRequestId: current.id,
              scope: {
                capabilityRef: current.intentSnapshot.capabilityRef,
                capabilityVersion: current.intentSnapshot.capabilityVersion,
                operations: [current.intentSnapshot.operation],
                exactResourceRef: current.intentSnapshot.resourceRef,
                resourcePrefixes: [],
                resourceIdentities: current.intentSnapshot.resourceRefs,
                maxDataClassification: current.intentSnapshot.dataClassification,
                disclosure: current.intentSnapshot.disclosure,
                sideEffects: [current.intentSnapshot.sideEffect],
                recipients: current.intentSnapshot.recipients,
                credentialOrAccessChange: false,
                maxCostMicrosPerUse: current.intentSnapshot.estimatedCostMicros,
                maxFrequency: current.intentSnapshot.frequency,
              },
              expiresAt:
                current.expiresAt <= current.intentSnapshot.expiresAt
                  ? current.expiresAt
                  : current.intentSnapshot.expiresAt,
              maxUses: 1,
              maxTotalCostMicros: current.intentSnapshot.estimatedCostMicros,
            }),
            recentAuthenticationRef: command.payload.recentAuthenticationRef,
            purchase: command.payload.purchase ?? null,
            ...(command.payload.keptFiles ? { keptFiles: command.payload.keptFiles } : {}),
          } as const);
    let resolved: ApprovalRequest;
    try {
      resolved = await this.#dependencies.approvalService.respond({
        approvalRequestId: current.id,
        expectedRevision: command.payload.expectedRevision,
        semanticSnapshotHash: command.payload.semanticSnapshotHash,
        response,
      });
    } catch (error) {
      if (
        error instanceof ApplicationPortError &&
        error.details["reasonCode"] === APPROVAL_RUN_OVER
      )
        return this.#closeUnanswerable(current);
      if (!(error instanceof ApplicationPortError) || error.code !== PORT_ERROR_CODES.CONFLICT)
        throw error;
      const winner = await this.#dependencies.authorization.getApproval(current.id);
      if (
        !winner ||
        winner.ownerId !== current.ownerId ||
        winner.agentId !== current.agentId ||
        !gaveThisAnswer(winner)
      )
        throw error;
      resolved = winner;
    }
    await this.#dependencies.onApprovalResolved?.(resolved).catch(() => undefined);
    if (resolved.status !== decision) this.#nobodyWaits(resolved.id);
    return `approval:${resolved.id}:revision-${resolved.revision}`;
  }

  async #closeUnanswerable(current: GovernedApprovalRequest): Promise<never> {
    const closed = await this.#dependencies.authorization.resolveApproval({
      approvalRequestId: current.id,
      expectedRevision: current.revision,
      semanticSnapshotHash: current.semanticSnapshotHash,
      resolution: "expired",
      decidedAt: this.#dependencies.clock.now(),
      grant: null,
    });
    await this.#dependencies.onApprovalResolved?.(closed).catch(() => undefined);
    return this.#nobodyWaits(current.id);
  }

  #nobodyWaits(approvalRequestId: string): never {
    throw new ApplicationPortError(
      PORT_ERROR_CODES.CONFLICT,
      "Nothing waits for this approval any more",
      { approvalRequestId, reasonCode: APPROVAL_RUN_OVER },
    );
  }

  #assertAuthorizationScope(ownerId: OwnerId, agentId: AgentId, kind: string): void {
    if (ownerId !== this.#dependencies.ownerId || agentId !== this.#dependencies.agentId) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        `${kind} is outside the configured Owner and Agent scope`,
      );
    }
  }

  async #assertRecentAuthentication(
    authentication: GatewayAuthenticationContext,
    ref: string | null,
  ): Promise<void> {
    if (!this.#dependencies.recentAuthentication) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Recent Owner authentication evidence is required",
        { reasonCode: "RECENT_AUTH_REQUIRED" },
      );
    }
    await this.#dependencies.recentAuthentication.assertRecentAuthentication({
      authentication,
      expectedAuthenticationRef: ref,
    });
  }

  async #appendAudit(command: GovernanceCommand, resultRef: string): Promise<void> {
    try {
      await this.#dependencies.audit.append({
        id: `governance-audit:${command.idempotencyKey}`,
        ownerId: this.#dependencies.ownerId,
        agentId: this.#dependencies.agentId,
        action: command.type,
        targetRef: `${this.#target(command)}@${resultRef}`,
        outcome: "completed",
        occurredAt: this.#dependencies.clock.now(),
      });
    } catch (error) {
      if (!(error instanceof ApplicationPortError) || error.code !== PORT_ERROR_CODES.DUPLICATE) {
        throw error;
      }
    }
  }

  #target(command: GovernanceCommand): string {
    switch (command.type) {
      case "approval.respond":
        return command.payload.approvalRequestId;
    }
  }
}
