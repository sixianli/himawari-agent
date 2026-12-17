import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  type ClockPort,
  type DecisionLedgerPort,
  ownerLocalDay,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import {
  renderPrompt,
  UNNEEDED_BOARD_HEADER,
  UNNEEDED_BOARD_LINE,
  UNNEEDED_BOARD_NO_REASON,
} from "@himawari-agent/prompt-catalog";

type Read = Parameters<ThreadRepositoryPort["readCommittedMessagesByIds"]>[0];

const RATED_READ = 20;
const BOARD_CHARACTERS = 4000;
const TEXT_LIMIT = 400;
const REASON_LIMIT = 300;

export interface ProductionUnneededBoardOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly ledger: Pick<DecisionLedgerPort, "unneededSpoken">;
  readonly mainThread: { readonly read: () => Promise<string | undefined> };
  readonly threads: Pick<ThreadRepositoryPort, "readCommittedMessagesByIds">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly timeZone: OwnerTimeZoneReader;
}

function clip(text: string, limit: number): string {
  const characters = [...text.replace(/\s+/gu, " ").trim()];
  return characters.length <= limit
    ? characters.join("")
    : `${characters.slice(0, limit - 1).join("")}…`;
}

export class ProductionUnneededBoard {
  readonly #options: ProductionUnneededBoardOptions;

  constructor(options: ProductionUnneededBoardOptions) {
    this.#options = options;
  }

  async board(requestedThreadId: string): Promise<string | undefined> {
    const { ownerId, agentId } = this.#options;
    const scope = { ownerId, agentId } as Pick<Read, "ownerId" | "agentId">;
    const threadId = await this.#options.mainThread.read();
    if (!threadId || threadId !== requestedThreadId) return undefined;
    const rated = await this.#options.ledger.unneededSpoken({
      ...(scope as { ownerId: never; agentId: never }),
      limit: RATED_READ,
    });
    if (rated.length === 0) return undefined;
    const messages = await this.#options.threads.readCommittedMessagesByIds({
      ...scope,
      threadId,
      messageIds: rated.map(({ messageId }) => messageId),
    } as unknown as Read);
    const byId = new Map(messages.map((message) => [message.id as string, message]));
    const lines: string[] = [];
    let used = 0;
    for (const record of rated) {
      const message = byId.get(record.messageId);
      if (!message) continue;
      const said = await this.#text(message.contentRef);
      if (said === undefined) continue;
      const reason = record.reasonRef ? await this.#text(record.reasonRef) : undefined;
      const line = renderPrompt(UNNEEDED_BOARD_LINE, {
        date: ownerLocalDay(record.decidedAt, this.#options.timeZone.current()),
        text: clip(said, TEXT_LIMIT),
        reason:
          reason !== undefined && reason.trim().length > 0
            ? clip(reason, REASON_LIMIT)
            : UNNEEDED_BOARD_NO_REASON.text,
      });
      if (used + line.length > BOARD_CHARACTERS) break;
      used += line.length;
      lines.push(line);
    }
    return lines.length === 0 ? undefined : [UNNEEDED_BOARD_HEADER.text, ...lines].join("\n");
  }

  async #text(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) return undefined;
    return new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#options.protector.unprotect({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        payload,
      } as never),
    );
  }
}
