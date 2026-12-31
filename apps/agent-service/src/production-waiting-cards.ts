import {
  type AgentId,
  ApplicationPortError,
  type ApprovalRequest,
  type AuthorizationStorePort,
  type CancelCoordinatedRunInput,
  type ClockPort,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  type OwnerId,
  PORT_ERROR_CODES,
  type RunExecutionSourcePort,
  type RunId,
  threadCommandFingerprint,
} from "@himawari-agent/application";

export type CancelRun = (
  input: Pick<CancelCoordinatedRunInput, "runId" | "command" | "leavesNoWords">,
) => Promise<void>;

export interface WaitingCardScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly approvals: Pick<AuthorizationStorePort, "listApprovals" | "resolveApproval">;
  readonly clock: Pick<ClockPort, "now">;
}

export async function withdrawApprovals(
  scope: WaitingCardScope,
  chosen: (approval: ApprovalRequest) => boolean,
): Promise<ApprovalRequest[]> {
  const { approvals, clock, ownerId, agentId } = scope;
  const withdrawn: ApprovalRequest[] = [];
  for (const approval of await approvals.listApprovals(ownerId, agentId, { status: "pending" })) {
    if (!chosen(approval)) continue;
    try {
      await approvals.resolveApproval({
        approvalRequestId: approval.id,
        expectedRevision: approval.revision,
        semanticSnapshotHash: approval.semanticSnapshotHash,
        resolution: "expired",
        decidedAt: clock.now(),
        grant: null,
      });
      withdrawn.push(approval);
    } catch (error) {
      if (!(error instanceof ApplicationPortError) || error.code !== PORT_ERROR_CODES.CONFLICT)
        throw error;
    }
  }
  return withdrawn;
}

export function cancellingWithCards(scope: WaitingCardScope, cancelRun: CancelRun): CancelRun {
  return async (input) => {
    await cancelRun(input);
    await withdrawApprovals(scope, ({ runId }) => runId === input.runId);
  };
}

export interface ReplacedCard {
  readonly threadId: string;
  readonly runId: string;
  readonly capabilityRef: string;
  readonly target: { readonly type: string; readonly ref: string };
}

export async function replaceWaitingCard(
  options: WaitingCardScope & {
    readonly cancelRun: CancelRun;
    readonly sources: Pick<RunExecutionSourcePort, "read">;
  },
  replaced: ReplacedCard,
): Promise<boolean> {
  const { ownerId, agentId, approvals, clock, sources } = options;
  const now = clock.now();
  const latest = (await approvals.listApprovals(ownerId, agentId, { status: "pending" }))
    .filter((approval) => {
      const intent = approval.intentSnapshot as GovernedActionIntent;
      return (
        approval.runId !== replaced.runId &&
        approval.expiresAt > now &&
        intent.threadId === replaced.threadId &&
        intent.capabilityRef === replaced.capabilityRef &&
        "card" in ((approval as GovernedApprovalRequest).display ?? {}) &&
        intent.targets.some(
          ({ type, ref }) => type === replaced.target.type && ref === replaced.target.ref,
        )
      );
    })
    .sort((left, right) => left.requestedAt.localeCompare(right.requestedAt, "en"))
    .at(-1);
  if (!latest) return false;
  if ((await withdrawApprovals(options, ({ id }) => id === latest.id)).length === 0) return false;
  const source = await sources.read(latest.runId as RunId);
  if (!source) return true;
  await options.cancelRun({
    runId: latest.runId as RunId,
    command: {
      idempotencyKey: `card-replaced:${latest.id}` as never,
      commandFingerprint: threadCommandFingerprint({
        type: "card.replaced",
        runId: latest.runId,
        by: replaced.runId,
      }),
      payloadRef: source.payloadRef,
    },
  });
  return true;
}
