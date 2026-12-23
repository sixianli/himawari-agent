import {
  type DataClassification,
  type PayloadProtectorPort,
  type PayloadStorePort,
  THREAD_ARTIFACT_LIST_LIMIT,
  type ThreadArtifact,
  type ThreadArtifactScope,
  type ThreadArtifactStorePort,
  type ThreadCommandService,
  type ThreadRepositoryPort,
  type ThreadRunAnswersQuery,
} from "@himawari-agent/application";
import { skipsThreadArtifact } from "./production-thread-artifacts.js";

type Post = Parameters<ThreadCommandService["postAgentMessage"]>[0];

const LIST_PAGES = 5;

export function fileChangeNoteId(runId: string): string {
  return `message:files-said:${runId}`;
}

export function fileChangeNoteText(files: readonly ThreadArtifact[]): string {
  const created = files.every((file) => file.version === 1);
  const names = files.map((file) => file.path.split("/").at(-1) || file.path).join("、");
  return `这一轮${created ? "新建" : "改"}了 ${files.length} 个文件，Himawari 没提：${names}`;
}

export class ProductionFileChangeNotes {
  readonly #scope: ThreadArtifactScope;
  readonly #store: Pick<ThreadArtifactStorePort, "list">;
  readonly #threads: Pick<ThreadRepositoryPort, "listRunAnswers">;
  readonly #commands: Pick<ThreadCommandService, "postAgentMessage">;
  readonly #payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly #protector: Pick<PayloadProtectorPort, "protect">;
  readonly #now: () => string;

  constructor(options: {
    readonly scope: ThreadArtifactScope;
    readonly store: Pick<ThreadArtifactStorePort, "list">;
    readonly threads: Pick<ThreadRepositoryPort, "listRunAnswers">;
    readonly commands: Pick<ThreadCommandService, "postAgentMessage">;
    readonly payloads: Pick<PayloadStorePort, "get" | "put">;
    readonly protector: Pick<PayloadProtectorPort, "protect">;
    readonly now: () => string;
  }) {
    this.#scope = options.scope;
    this.#store = options.store;
    this.#threads = options.threads;
    this.#commands = options.commands;
    this.#payloads = options.payloads;
    this.#protector = options.protector;
    this.#now = options.now;
  }

  async unsaid(runId: string, threadId: string): Promise<readonly ThreadArtifact[]> {
    const latest = new Map<string, ThreadArtifact>();
    let before: string | null = null;
    for (let page = 0; page < LIST_PAGES; page++) {
      const listed = await this.#store.list({
        ...this.#scope,
        threadId,
        kind: null,
        origin: "generated",
        search: null,
        before,
        limit: THREAD_ARTIFACT_LIST_LIMIT,
      });
      for (const artifact of listed.items) {
        if (artifact.runId !== runId || skipsThreadArtifact(artifact.path)) continue;
        const known = latest.get(artifact.path);
        if (!known || known.version < artifact.version) latest.set(artifact.path, artifact);
      }
      before = listed.nextCursor;
      if (before === null) break;
    }
    const written = [...latest.values()].filter(
      (artifact) => artifact.deletedAt === null && artifact.copyRef !== null,
    );
    if (written.length === 0) return [];
    const said = await this.#threads.listRunAnswers({
      ownerId: this.#scope.ownerId,
      agentId: this.#scope.agentId,
      threadId: threadId as ThreadRunAnswersQuery["threadId"],
      runIds: [runId] as unknown as ThreadRunAnswersQuery["runIds"],
    });
    const lastSaid = Math.max(
      Number.NEGATIVE_INFINITY,
      ...said.map((answer) => Date.parse(answer.committedAt)),
    );
    return written
      .filter((artifact) => Date.parse(artifact.createdAt) > lastSaid)
      .sort(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) || left.path.localeCompare(right.path),
      );
  }

  async tell(runId: string, threadId: string): Promise<number> {
    const files = await this.unsaid(runId, threadId);
    if (files.length === 0) return 0;
    const messageId = fileChangeNoteId(runId);
    const contentRef = `files-said:${runId}`;
    const dataClassification: DataClassification = "private";
    if (!(await this.#payloads.get(contentRef as never)))
      await this.#payloads.put(
        await this.#protector.protect({
          ownerId: this.#scope.ownerId as Post["ownerId"],
          agentId: this.#scope.agentId as Post["agentId"],
          ref: contentRef,
          contentType: "text/plain",
          dataClassification,
          plaintext: new TextEncoder().encode(fileChangeNoteText(files)),
          createdAt: this.#now(),
        }),
      );
    await this.#commands.postAgentMessage({
      ownerId: this.#scope.ownerId as Post["ownerId"],
      agentId: this.#scope.agentId as Post["agentId"],
      threadId: threadId as Post["threadId"],
      runId: runId as Post["runId"],
      messageId: messageId as Post["messageId"],
      idempotencyKey: `files-said:${runId}`,
      contentRef: contentRef as Post["contentRef"],
      dataClassification,
      resultRef: contentRef as Post["resultRef"],
      afterRunEnded: true,
      role: "system",
    });
    return files.length;
  }
}
