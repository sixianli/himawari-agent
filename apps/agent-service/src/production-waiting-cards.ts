import {
  type AgentId,
  ApplicationPortError,
  type ApprovalRequest,
  type AuthorizationStorePort,
  type CancelCoordinatedRunInput,
  type ClockPort,
  type OwnerId,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";

export type CancelRun = (
  input: Pick<CancelCoordinatedRunInput, "runId" | "command">,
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
