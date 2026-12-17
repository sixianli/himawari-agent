import type { InboxStorePort } from "@himawari-agent/application";
import {
  renderPrompt,
  UNHANDLED_BOARD_HEADER,
  UNHANDLED_BOARD_LINE,
} from "@himawari-agent/prompt-catalog";

const BOARD_LINES = 10;

export interface ProductionInboxUnhandledBoardOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly store: Pick<InboxStorePort, "unhandled">;
  readonly mainThread: { readonly read: () => Promise<string | undefined> };
  readonly describe?: (sourceKind: string) => string | undefined;
}

export class ProductionInboxUnhandledBoard {
  readonly #options: ProductionInboxUnhandledBoardOptions;

  constructor(options: ProductionInboxUnhandledBoardOptions) {
    this.#options = options;
  }

  async board(threadId: string): Promise<string | undefined> {
    if ((await this.#options.mainThread.read()) !== threadId) return undefined;
    const unhandled = await this.#options.store.unhandled({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      limit: BOARD_LINES,
    } as Parameters<InboxStorePort["unhandled"]>[0]);
    if (unhandled.count === 0) return undefined;
    return [
      renderPrompt(UNHANDLED_BOARD_HEADER, { count: String(unhandled.count) }),
      ...unhandled.groups.map((group) =>
        renderPrompt(UNHANDLED_BOARD_LINE, {
          source: this.#options.describe?.(group.sourceKind) ?? group.sourceKind,
          reason: group.reasonCode,
          count: String(group.count),
          latestAt: group.latestAt,
        }),
      ),
    ].join("\n");
  }
}
