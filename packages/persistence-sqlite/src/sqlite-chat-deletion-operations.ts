import type {
  ChatDeletionScope,
  ChatDeletionSelection,
  CollectRoundsInput,
  RewrittenSkillEvidence,
  TrashRoundsInput,
} from "@himawari-agent/application";
import type { ProductAuthorityFence } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { ChatDeletionError, ChatDeletionStore } from "./chat-deletion/chat-deletion-store.ts";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Chosen = ChatDeletionScope & { readonly deletionId: string };

export class SqliteChatDeletionOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;
  private readonly assertDiskHeadroom: () => void;
  private store: ChatDeletionStore | undefined;

  constructor(
    database: Database.Database,
    fail: SqliteApplicationFailure,
    assertDiskHeadroom: () => void,
  ) {
    this.database = database;
    this.fail = fail;
    this.assertDiskHeadroom = assertDiskHeadroom;
  }

  execute(operation: string, payload: unknown): unknown {
    this.store ??= new ChatDeletionStore(this.database);
    try {
      return this.run(this.store, operation, payload);
    } catch (error) {
      if (!(error instanceof ChatDeletionError)) throw error;
      return this.fail(
        error.code === "CHAT_DELETION_NOT_FOUND" ? "PORT_NOT_FOUND" : "PORT_CONFLICT",
        error.code,
      );
    }
  }

  private run(store: ChatDeletionStore, operation: string, payload: unknown): unknown {
    switch (operation) {
      case "chatDeletion.rounds": {
        const { ownerId, agentId, until } = payload as ChatDeletionScope & {
          readonly until: string;
        };
        return store.rounds(ownerId, agentId, until);
      }
      case "chatDeletion.evidence":
        return store.evidence(payload as ChatDeletionSelection);
      case "chatDeletion.possibleCopies":
        return store.possibleCopies(payload as ChatDeletionSelection);
      case "chatDeletion.skillEvidence":
        return store.skillEvidence(
          payload as ChatDeletionScope & { readonly since: string | null },
        );
      case "chatDeletion.collect":
        return store.collect(payload as CollectRoundsInput);
      case "chatDeletion.trash":
        this.assertDiskHeadroom();
        return store.trash(payload as TrashRoundsInput);
      case "chatDeletion.restore":
        this.assertDiskHeadroom();
        return store.restore(
          payload as Chosen & {
            readonly authority: ProductAuthorityFence;
            readonly bundle: string;
            readonly skillEvidence: readonly RewrittenSkillEvidence[];
            readonly settledAt: string;
          },
        );
      case "chatDeletion.purge":
        return store.purge(payload as Chosen & { readonly settledAt: string });
      case "chatDeletion.read": {
        const { ownerId, agentId, deletionId } = payload as Chosen;
        return store.read(ownerId, agentId, deletionId);
      }
      case "chatDeletion.trashed": {
        const { ownerId, agentId } = payload as ChatDeletionScope;
        return store.trashed(ownerId, agentId);
      }
      case "chatDeletion.present":
        return store.present(payload as ChatDeletionSelection);
      case "chatDeletion.list": {
        const { ownerId, agentId } = payload as ChatDeletionScope;
        return store.list(ownerId, agentId);
      }
      case "chatDeletion.due": {
        const { ownerId, agentId, at } = payload as ChatDeletionScope & { readonly at: string };
        return store.due(ownerId, agentId, at);
      }
      case "chatDeletion.memoryChanges": {
        const { ownerId, agentId } = payload as ChatDeletionScope;
        return store.memoryChanges(ownerId, agentId);
      }
      case "chatDeletion.memoryChanged":
        return store.memoryChanged(
          payload as {
            readonly deletionId: string;
            readonly memoryId: string;
            readonly appliedAt: string;
          },
        );
      case "chatDeletion.fileMoves": {
        const { ownerId, agentId } = payload as ChatDeletionScope;
        return store.fileMoves(ownerId, agentId);
      }
      case "chatDeletion.filesMoved":
        return store.filesMoved(
          payload as { readonly deletionId: string; readonly movedAt: string },
        );
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown chat deletion operation ${operation}`);
    }
  }
}
