import type {
  DeviceActionService,
  GovernedActionIntent,
  RunId,
  RunLifecyclePort,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import {
  TOOL_APPROVAL_WITHDRAW,
  TOOL_RESULT_APPROVAL_WITHDRAW_DONE,
  TOOL_RESULT_APPROVAL_WITHDRAW_NOT_WAITING,
} from "@himawari-agent/prompt-catalog";
import {
  type WaitingCardOptions,
  waitingCards,
  withdrawWaitingCard,
} from "./production-waiting-cards.js";

export const APPROVAL_WITHDRAW_CAPABILITY_REF = "owner.approval.withdraw";

const CARD_LIMIT = 200;

export class ApprovalWithdrawInputError extends Error {
  readonly code = "APPROVAL_WITHDRAW_INPUT_INVALID" as const;

  constructor() {
    super("APPROVAL_WITHDRAW_INPUT_INVALID");
    this.name = "ApprovalWithdrawInputError";
  }
}

export function approvalWithdrawDescriptor(): RuntimeToolDescriptor {
  return {
    name: "approval_withdraw",
    capabilityRef: APPROVAL_WITHDRAW_CAPABILITY_REF,
    description: TOOL_APPROVAL_WITHDRAW.text,
    parameters: {
      type: "object",
      properties: { card: { type: "string", minLength: 1, maxLength: CARD_LIMIT } },
      required: ["card"],
      additionalProperties: false,
    },
  };
}

export interface ProductionApprovalWithdrawOptions extends WaitingCardOptions {
  readonly runs: Pick<RunLifecyclePort, "readRun">;
  readonly deviceActions: () => Pick<DeviceActionService, "noLongerNeeded"> | undefined;
}

export class ProductionApprovalWithdraw {
  readonly #options: ProductionApprovalWithdrawOptions;

  constructor(options: ProductionApprovalWithdrawOptions) {
    this.#options = options;
  }

  async run(
    invocation: RuntimeToolInvocation,
  ): Promise<{ readonly withdrawn: boolean; readonly note: string }> {
    const { card, ...rest } = invocation.arguments;
    if (typeof card !== "string" || Object.keys(rest).length > 0)
      throw new ApprovalWithdrawInputError();
    const threadId = invocation.context?.threadId;
    const waiting = (await waitingCards(this.#options)).find(
      ({ id, intentSnapshot }) =>
        id === card && (intentSnapshot as GovernedActionIntent).threadId === threadId,
    );
    const parked =
      waiting !== undefined &&
      (await this.#options.runs.readRun(waiting.runId as RunId))?.run.status ===
        "awaiting_approval";
    const withdrawn =
      waiting !== undefined &&
      (await withdrawWaitingCard(this.#options, waiting, {
        type: "card.withdrawn",
        by: invocation.runId,
        cancels: parked,
      }));
    if (!withdrawn)
      return { withdrawn: false, note: TOOL_RESULT_APPROVAL_WITHDRAW_NOT_WAITING.text };
    await this.#options.deviceActions()?.noLongerNeeded(card);
    return { withdrawn: true, note: TOOL_RESULT_APPROVAL_WITHDRAW_DONE.text };
  }
}
