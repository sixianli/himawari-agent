import type { AgentId, OwnerId, ProductThread, ThreadId } from "@himawari-agent/domain";
import { ApplicationPortError, PORT_ERROR_CODES } from "../ports/common.js";
import type { ThreadRepositoryPort } from "../ports/threads.js";

export class ThreadQueryService {
  private readonly repository: ThreadRepositoryPort;

  constructor(repository: ThreadRepositoryPort) {
    this.repository = repository;
  }

  async detail(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
    afterSequence = 0,
    limit = 1000,
    runs?: "page",
  ) {
    const snapshot = await this.repository.readDetailSnapshot({
      ownerId,
      agentId,
      threadId,
      afterSequence,
      limit,
      ...(runs ? { runs } : {}),
    });
    if (!snapshot || snapshot.thread.status === "deleted_verified") {
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, `Thread ${threadId} not found`);
    }
    return Object.freeze(snapshot);
  }

  list(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly statuses?: readonly ProductThread["status"][];
    readonly pinnedOnly?: boolean;
    readonly afterThreadId?: ThreadId | null;
    readonly limit: number;
  }) {
    return this.repository.list({
      ownerId: input.ownerId,
      agentId: input.agentId,
      statuses: input.statuses ?? ["active", "archived"],
      pinnedOnly: input.pinnedOnly ?? false,
      afterThreadId: input.afterThreadId ?? null,
      limit: input.limit,
    });
  }
}
