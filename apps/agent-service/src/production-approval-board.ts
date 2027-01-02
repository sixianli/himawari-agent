import type {
  AgentId,
  AuthorizationStorePort,
  ClockPort,
  GovernedApprovalRequest,
  OwnerId,
} from "@himawari-agent/application";
import { UNNAMED_CARD } from "@himawari-agent/application";
import {
  APPROVAL_BOARD_HEADER,
  APPROVAL_BOARD_LINE,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";

const BOARD_LINES = 10;
const TITLE_LIMIT = 200;

function clip(text: string): string {
  const characters = [...text.replace(/\s+/gu, " ").trim()];
  return characters.length <= TITLE_LIMIT
    ? characters.join("")
    : `${characters.slice(0, TITLE_LIMIT - 1).join("")}…`;
}

export interface ProductionApprovalBoardOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly store: Pick<AuthorizationStorePort, "listApprovals">;
  readonly clock: ClockPort;
}

export class ProductionApprovalBoard {
  readonly #options: ProductionApprovalBoardOptions;

  constructor(options: ProductionApprovalBoardOptions) {
    this.#options = options;
  }

  async board(threadId: string): Promise<string | undefined> {
    const now = this.#options.clock.now();
    const pending = (
      (await this.#options.store.listApprovals(
        this.#options.ownerId as OwnerId,
        this.#options.agentId as AgentId,
        { status: "pending" },
      )) as readonly GovernedApprovalRequest[]
    )
      .filter(
        (approval) => approval.expiresAt > now && approval.intentSnapshot?.threadId === threadId,
      )
      .sort((left, right) => left.requestedAt.localeCompare(right.requestedAt, "en"))
      .slice(-BOARD_LINES);
    if (pending.length === 0) return undefined;
    return [
      APPROVAL_BOARD_HEADER.text,
      ...pending.map((approval) =>
        renderPrompt(APPROVAL_BOARD_LINE, {
          card: approval.id,
          title: clip(approval.display?.displayTitle ?? UNNAMED_CARD.zh),
          requestedAt: approval.requestedAt,
          expiresAt: approval.expiresAt,
        }),
      ),
    ].join("\n");
  }
}
