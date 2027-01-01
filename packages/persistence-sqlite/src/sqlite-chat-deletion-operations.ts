import type {
  ChatDeletionScope,
  ChatDeletionSelection,
  CollectRoundsInput,
  RewrittenQuotes,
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

  readonly operations = {
    "chatDeletion.rounds": ({
      ownerId,
      agentId,
      until,
    }: ChatDeletionScope & { readonly until: string }) =>
      this.inStore((store) => store.rounds(ownerId, agentId, until)),
    "chatDeletion.evidence": (payload: ChatDeletionSelection) =>
      this.inStore((store) => store.evidence(payload)),
    "chatDeletion.possibleCopies": (payload: ChatDeletionSelection) =>
      this.inStore((store) => store.possibleCopies(payload)),
    "chatDeletion.quoteHolders": (payload: ChatDeletionScope & { readonly since: string | null }) =>
      this.inStore((store) => store.quoteHolders(payload)),
    "chatDeletion.collect": (payload: CollectRoundsInput) =>
      this.inStore((store) => store.collect(payload)),
    "chatDeletion.trash": (payload: TrashRoundsInput) =>
      this.inStore((store) => {
        this.assertDiskHeadroom();
        return store.trash(payload);
      }),
    "chatDeletion.restore": (
      payload: Chosen & {
        readonly authority: ProductAuthorityFence;
        readonly bundle: string;
        readonly skillEvidence: readonly RewrittenQuotes[];
        readonly settledAt: string;
      },
    ) =>
      this.inStore((store) => {
        this.assertDiskHeadroom();
        return store.restore(payload);
      }),
    "chatDeletion.purge": (payload: Chosen & { readonly settledAt: string }) =>
      this.inStore((store) => store.purge(payload)),
    "chatDeletion.read": ({ ownerId, agentId, deletionId }: Chosen) =>
      this.inStore((store) => store.read(ownerId, agentId, deletionId)),
    "chatDeletion.trashed": ({ ownerId, agentId }: ChatDeletionScope) =>
      this.inStore((store) => store.trashed(ownerId, agentId)),
    "chatDeletion.present": (payload: ChatDeletionSelection) =>
      this.inStore((store) => store.present(payload)),
    "chatDeletion.list": ({ ownerId, agentId }: ChatDeletionScope) =>
      this.inStore((store) => store.list(ownerId, agentId)),
    "chatDeletion.due": ({ ownerId, agentId, at }: ChatDeletionScope & { readonly at: string }) =>
      this.inStore((store) => store.due(ownerId, agentId, at)),
    "chatDeletion.memoryChanges": ({ ownerId, agentId }: ChatDeletionScope) =>
      this.inStore((store) => store.memoryChanges(ownerId, agentId)),
    "chatDeletion.memoryChanged": (payload: {
      readonly deletionId: string;
      readonly memoryId: string;
      readonly appliedAt: string;
    }) => this.inStore((store) => store.memoryChanged(payload)),
    "chatDeletion.fileMoves": ({ ownerId, agentId }: ChatDeletionScope) =>
      this.inStore((store) => store.fileMoves(ownerId, agentId)),
    "chatDeletion.filesMoved": (payload: {
      readonly deletionId: string;
      readonly movedAt: string;
    }) => this.inStore((store) => store.filesMoved(payload)),
  };

  private inStore<Result>(run: (store: ChatDeletionStore) => Result): Result {
    this.store ??= new ChatDeletionStore(this.database);
    try {
      return run(this.store);
    } catch (error) {
      if (!(error instanceof ChatDeletionError)) throw error;
      return this.fail(
        error.code === "CHAT_DELETION_NOT_FOUND" ? "PORT_NOT_FOUND" : "PORT_CONFLICT",
        error.code,
      );
    }
  }
}
