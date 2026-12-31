import {
  ApplicationPortError,
  type ClockPort,
  PORT_ERROR_CODES,
  type ProductConfiguration,
} from "@himawari-agent/application";
import type {
  GatewayV2Command,
  GatewayV2Query,
  GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import type { ProductionChatDays } from "./production-chat-days.js";
import {
  CHAT_TRASH_RETENTION_DAYS,
  type ProductionChatDeletion,
} from "./production-chat-deletion.js";
import type { ProductionChatMentions } from "./production-chat-mentions.js";

export const PRODUCTION_CHAT_DELETION_OPERATIONS = Object.freeze([
  "chat.deletion.days.read",
  "chat.deletion.preview.read",
  "chat.deletion.mentions.read",
  "chat.deletion.trash.read",
  "chat.deletion.delete",
  "chat.deletion.restore",
  "chat.deletion.purge",
] as const);

export interface ProductionChatDeletionControlOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly deletion: Pick<
    ProductionChatDeletion,
    "preview" | "trashed" | "delete" | "restore" | "purge"
  >;
  readonly days: Pick<ProductionChatDays, "list" | "chosen">;
  readonly mentions?: Pick<ProductionChatMentions, "find">;
  readonly clock: ClockPort;
}

export class ProductionChatDeletionControl {
  readonly #options: ProductionChatDeletionControlOptions;

  constructor(options: ProductionChatDeletionControlOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    const { deletion, days, clock } = this.#options;
    const answer = {
      kind: "snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
    } as const;
    if (query.type === "chat.deletion.days.read")
      return {
        ...query,
        ...answer,
        type: "chat.deletion.days.snapshot",
        payload: await days.list(),
      };
    if (query.type === "chat.deletion.preview.read") {
      const chosen = query.payload.rounds;
      const preview = await deletion.preview(await days.chosen(chosen));
      if (chosen.threadId !== null && preview.threadId !== chosen.threadId)
        throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "CHAT_DELETION_NOT_FOUND");
      const { rounds, running, memories, kept } = preview;
      return {
        ...query,
        ...answer,
        type: "chat.deletion.preview.snapshot",
        payload: {
          rounds,
          running,
          memories,
          files: preview.files.map(({ name, kind, sizeBytes }) => ({ name, kind, sizeBytes })),
          kept,
          trashDays: CHAT_TRASH_RETENTION_DAYS,
          generatedAt: clock.now(),
        },
      };
    }
    if (query.type === "chat.deletion.mentions.read") {
      const { rounds } = query.payload;
      if (!this.#options.mentions)
        throw new ApplicationPortError(
          PORT_ERROR_CODES.OPERATION_NOT_INSTALLED,
          "CHAT_MENTIONS_NOT_CONFIGURED",
        );
      return {
        ...query,
        ...answer,
        type: "chat.deletion.mentions.snapshot",
        payload: {
          mentions: await this.#options.mentions.find(rounds.threadId, await days.chosen(rounds)),
          generatedAt: clock.now(),
        },
      };
    }
    if (query.type !== "chat.deletion.trash.read")
      throw new Error("CHAT_DELETION_OPERATION_NOT_INSTALLED");
    return {
      ...query,
      ...answer,
      type: "chat.deletion.trash.snapshot",
      payload: {
        deletions: (await deletion.trashed()).map((record) => ({
          deletionId: record.id,
          threadId: record.threadId,
          rounds: record.roundCount,
          memories: record.memoryCount,
          files: record.fileCount,
          saidFrom: record.saidFrom,
          saidUntil: record.saidUntil,
          deletedAt: record.requestedAt,
          purgeAt: record.purgeAt,
        })),
        generatedAt: clock.now(),
      },
    };
  }

  async execute(command: GatewayV2Command): Promise<{ resultRef: string; replayed: boolean }> {
    const { configuration, deletion } = this.#options;
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== configuration.ownerId ||
      command.scope.agentId !== configuration.agentId
    )
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "CHAT_DELETION_OWNER_REQUIRED",
      );
    if (command.type === "chat.deletion.restore") {
      const { id } = await deletion.restore(command.payload.deletionId);
      return { resultRef: id, replayed: false };
    }
    if (command.type === "chat.deletion.purge") {
      const { id } = await deletion.purge(command.payload.deletionId);
      return { resultRef: id, replayed: false };
    }
    if (command.type !== "chat.deletion.delete")
      throw new Error("CHAT_DELETION_OPERATION_NOT_INSTALLED");
    const { rounds, ...wanted } = command.payload;
    const { id } = await deletion.delete({
      ...wanted,
      ...(rounds.threadId === null ? {} : { threadId: rounds.threadId }),
      messageIds: await this.#options.days.chosen(rounds),
    });
    return { resultRef: id, replayed: false };
  }
}
