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

export function unsavedFilesNoteId(runId: string): string {
  return `message:files-unsaved:${runId}`;
}

export function unsavedFilesNoteText(paths: readonly string[]): string {
  const names = paths.map((path) => path.split("/").at(-1) || path).join("、");
  return `这一轮最后对 ${paths.length} 个文件的改动没有存进去，因为别的任务先改了它们，没有盖掉：${names}`;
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
    await this.#post(runId, threadId, {
      messageId: fileChangeNoteId(runId),
      contentRef: `files-said:${runId}`,
      text: fileChangeNoteText(files),
    });
    return files.length;
  }

  async tellUnsaved(runId: string, threadId: string, paths: readonly string[]): Promise<void> {
    await this.#post(runId, threadId, {
      messageId: unsavedFilesNoteId(runId),
      contentRef: `files-unsaved:${runId}`,
      text: unsavedFilesNoteText(paths),
    });
  }

  async #post(
    runId: string,
    threadId: string,
    { messageId, contentRef, text }: Readonly<Record<"messageId" | "contentRef" | "text", string>>,
  ): Promise<void> {
    const dataClassification: DataClassification = "private";
    if (!(await this.#payloads.get(contentRef as never)))
      await this.#payloads.put(
        await this.#protector.protect({
          ownerId: this.#scope.ownerId as Post["ownerId"],
          agentId: this.#scope.agentId as Post["agentId"],
          ref: contentRef,
          contentType: "text/plain",
          dataClassification,
          plaintext: new TextEncoder().encode(text),
          createdAt: this.#now(),
        }),
      );
    await this.#commands.postAgentMessage({
      ownerId: this.#scope.ownerId as Post["ownerId"],
      agentId: this.#scope.agentId as Post["agentId"],
      threadId: threadId as Post["threadId"],
      runId: runId as Post["runId"],
      messageId: messageId as Post["messageId"],
      idempotencyKey: contentRef,
      contentRef: contentRef as Post["contentRef"],
      dataClassification,
      resultRef: contentRef as Post["resultRef"],
      afterRunEnded: true,
      role: "system",
    });
  }
}
