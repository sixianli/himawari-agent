import { createHash } from "node:crypto";
import path from "node:path";
import type {
  AgentId,
  OwnerId,
  PayloadProtectorPort,
  PayloadStorePort,
  ProjectLineRecord,
  ProjectStorePort,
  ThreadArtifact,
  ThreadArtifactOrigin,
  ThreadArtifactStorePort,
} from "@himawari-agent/application";
import { THREAD_ARTIFACT_LIST_LIMIT } from "@himawari-agent/application";
import { chatFileName } from "./production-chat-files.js";
import { computerOf, type ProjectLineFiles } from "./production-line-files.js";
import {
  classifyThreadArtifact,
  THREAD_ARTIFACT_COPY_LIMIT_BYTES,
} from "./production-thread-artifacts.js";

const GIVEN = "given";
const MADE = "made";
const OUT = "out";

export interface ProjectFile {
  readonly artifactId: string;
  readonly threadId: string;
  readonly name: string;
  readonly sizeBytes: number;
}

export interface ProjectFilesShown {
  readonly given: readonly ProjectFile[];
  readonly made: readonly ProjectFile[];
}

interface FilesRun {
  readonly runId: string;
  readonly signal?: AbortSignal;
}

interface ProductionProjectFilesOptions {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly store: Pick<ProjectStorePort, "read" | "listWords">;
  readonly artifacts: Pick<ThreadArtifactStorePort, "list" | "register">;
  readonly files: Pick<ProjectLineFiles, "list" | "put" | "take">;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: Pick<PayloadProtectorPort, "protect" | "unprotect">;
  readonly now: () => string;
  readonly onFailure?: (code: string, error: unknown) => void;
}

const nameOf = (file: string) => chatFileName(path.posix.basename(file));

const newestByName = (artifacts: readonly ThreadArtifact[]) => {
  const found = new Map<string, ThreadArtifact>();
  for (const artifact of [...artifacts].sort((one, other) =>
    other.createdAt.localeCompare(one.createdAt),
  )) {
    const name = nameOf(artifact.path);
    if (!found.has(name)) found.set(name, artifact);
  }
  return found;
};

const shown = (artifacts: Iterable<ThreadArtifact>): readonly ProjectFile[] =>
  [...artifacts].map(({ id, threadId, path: file, sizeBytes }) => ({
    artifactId: id,
    threadId,
    name: nameOf(file),
    sizeBytes,
  }));

const latestOfEach = (artifacts: readonly ThreadArtifact[]) =>
  artifacts.filter(
    (one) =>
      !artifacts.some(
        (other) =>
          other.threadId === one.threadId && other.path === one.path && other.version > one.version,
      ),
  );

export class ProductionProjectFiles {
  readonly #options: ProductionProjectFilesOptions;
  readonly #sent = new Map<string, string>();
  readonly #open = new Set<string>();

  constructor(options: ProductionProjectFilesOptions) {
    this.#options = options;
  }

  async shown(projectId: string): Promise<ProjectFilesShown> {
    const { given, made } = await this.#of(projectId);
    return { given: shown(newestByName(given).values()), made: shown(latestOfEach(made)) };
  }

  async attached(threadId: string, runId: string): Promise<readonly string[]> {
    const uploaded = await this.#listed(threadId, "uploaded");
    return [...newestByName(uploaded.filter((artifact) => artifact.runId === runId)).keys()];
  }

  async refresh(line: ProjectLineRecord): Promise<void> {
    if (this.#open.has(line.threadId)) await this.#send(line);
  }

  async prepare(line: ProjectLineRecord, { signal }: Pick<FilesRun, "signal"> = {}): Promise<void> {
    this.#open.add(line.threadId);
    await this.#send(line, signal);
  }

  async #send(line: ProjectLineRecord, signal?: AbortSignal): Promise<void> {
    try {
      await this.#place(line, signal);
    } catch (error) {
      signal?.throwIfAborted();
      this.#options.onFailure?.("PROJECT_FILES_NOT_SENT", error);
    }
  }

  async #place(line: ProjectLineRecord, signal?: AbortSignal): Promise<void> {
    const { given, made } = await this.#of(line.projectId);
    for (const [folder, artifacts] of [
      [GIVEN, given],
      [MADE, made],
    ] as const) {
      if (artifacts.length === 0) continue;
      const there = new Map(
        (await this.#options.files.list(line, folder, signal)).files.map((file) => [
          file.path,
          file.sizeBytes,
        ]),
      );
      for (const [name, artifact] of newestByName(artifacts)) {
        const target = path.posix.join(folder, name);
        const key = `${computerOf(line)}\n${target}`;
        const sent = this.#sent.get(key);
        if (
          there.get(target) === artifact.sizeBytes &&
          (sent === undefined || sent === artifact.id)
        )
          continue;
        await this.#options.files.put(
          line,
          target,
          await this.#bytes(artifact.copyRef as string),
          signal,
        );
        this.#sent.set(key, artifact.id);
      }
    }
  }

  async collect(line: ProjectLineRecord, { runId, signal }: FilesRun): Promise<void> {
    this.#open.delete(line.threadId);
    if (line.checksThreadId !== null) return;
    const { files } = this.#options;
    try {
      const { files: found } = await files.list(line, OUT, signal);
      if (found.length === 0) return;
      const kept = new Set(
        (await this.#listed(line.threadId, "generated")).map(
          ({ path: file, sha256 }) => `${file}\n${sha256}`,
        ),
      );
      for (const { path: file } of found)
        try {
          const bytes = await files.take(line, file, THREAD_ARTIFACT_COPY_LIMIT_BYTES, signal);
          const name = path.posix.relative(OUT, file);
          const sha256 = createHash("sha256").update(bytes).digest("hex");
          if (!kept.has(`${name}\n${sha256}`))
            await this.#keep(line.threadId, runId, name, bytes, sha256);
        } catch (error) {
          signal?.throwIfAborted();
          this.#options.onFailure?.("PROJECT_FILE_NOT_KEPT", error);
        }
    } catch (error) {
      signal?.throwIfAborted();
      this.#options.onFailure?.("PROJECT_FILES_NOT_READ", error);
    }
  }

  async #keep(threadId: string, runId: string, name: string, bytes: Uint8Array, sha256: string) {
    const { artifacts, payloads, protector, now } = this.#options;
    const { kind, mediaType } = classifyThreadArtifact(name);
    const key = createHash("sha256")
      .update(JSON.stringify([threadId, runId, name, sha256]))
      .digest("hex")
      .slice(0, 32);
    const ref = `project-file:${key}`;
    if (!(await payloads.get(ref)))
      await payloads.put(
        await protector.protect({
          ...this.#scope,
          ref,
          contentType: mediaType,
          dataClassification: "private",
          plaintext: bytes,
          createdAt: now(),
        }),
      );
    await artifacts.register({
      ...this.#scope,
      artifact: {
        id: `thread-artifact:project:${key}`,
        threadId,
        runId,
        toolCallId: `project-files:${sha256.slice(0, 16)}`,
        source: "write",
        path: name,
        kind,
        mediaType,
        sizeBytes: bytes.byteLength,
        sha256,
        copyRef: ref,
        overlapped: false,
        createdAt: now(),
      },
    });
  }

  get #scope() {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId };
  }

  async #of(projectId: string) {
    const { store } = this.#options;
    const [project, words] = await Promise.all([
      store.read({ ...this.#scope, projectId }),
      store.listWords({ ...this.#scope, projectId }),
    ]);
    const runs = new Set(words.map(({ saidRunId }) => saidRunId));
    const given = await Promise.all(
      [...new Set(words.map(({ saidThreadId }) => saidThreadId))].map((threadId) =>
        this.#listed(threadId, "uploaded"),
      ),
    );
    const made = await Promise.all(
      (project?.lines ?? [])
        .filter(({ checksThreadId }) => checksThreadId === null)
        .map(({ threadId }) => this.#listed(threadId, "generated")),
    );
    return { given: given.flat().filter(({ runId }) => runs.has(runId)), made: made.flat() };
  }

  async #listed(threadId: string, origin: ThreadArtifactOrigin) {
    const found: ThreadArtifact[] = [];
    let before: string | null = null;
    do {
      const page = await this.#options.artifacts.list({
        ...this.#scope,
        threadId,
        kind: null,
        origin,
        search: null,
        before,
        limit: THREAD_ARTIFACT_LIST_LIMIT,
      });
      found.push(
        ...page.items.filter(({ copyRef, deletedAt }) => copyRef !== null && deletedAt === null),
      );
      before = page.nextCursor;
    } while (before !== null);
    return found;
  }

  async #bytes(ref: string): Promise<Uint8Array> {
    const payload = await this.#options.payloads.get(ref);
    if (!payload) throw new Error("PROJECT_FILE_COPY_MISSING");
    return this.#options.protector.unprotect({ ...this.#scope, payload });
  }
}
