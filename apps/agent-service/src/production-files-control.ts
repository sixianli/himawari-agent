import {
  ApplicationPortError,
  type ClockPort,
  FILE_DIFF_CONFIGURATION_DEFAULTS,
  type FileLabel,
  type FileLabelStorePort,
  type GatewayV2QueryContext,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type ProductConfiguration,
  THREAD_ARTIFACT_LIST_LIMIT,
  type ThreadArtifact,
  type ThreadArtifactKind,
  type ThreadArtifactStorePort,
} from "@himawari-agent/application";
import {
  ContractValidationError,
  type GatewayV2Query,
  type GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import { LEGACY_PLACE_MAXIMUM_BYTES, legacySharedPlace } from "@himawari-agent/platform-node";
import { type FileLineDiff, fileDiff } from "./file-diff.js";

export const PRODUCTION_FILES_OPERATIONS = Object.freeze([
  "files.list.read",
  "files.section.read",
  "files.versions.read",
  "files.diff.read",
  "files.held.read",
] as const);

export const FILE_CONTENT_PATH_PREFIX = "/api/device/v1/files/content/";

const displayText = (value: string, maximum = 256): string => {
  let text = "";
  for (const character of value.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, "\uFFFD")) {
    if (text.length + character.length > maximum) break;
    text += character;
  }
  return text.length > 0 ? text : "\uFFFD";
};

export const CONTENT_SEARCH_SCAN_FILES = 400;
export const CONTENT_SEARCH_SCAN_BYTES = 24 * 1024 * 1024;
export const CONTENT_SEARCH_FILE_BYTES = 2 * 1024 * 1024;
const CONTENT_SEARCH_KINDS: ReadonlySet<ThreadArtifactKind> = new Set([
  "document",
  "code",
  "web",
  "data",
]);

export interface ProductionFilesControlOptions {
  readonly contentSearch?: {
    readonly payloads: () => Pick<PayloadStorePort, "get">;
    readonly protector: PayloadProtectorPort;
  };
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId" | "runPolicy">;
  readonly store: ThreadArtifactStorePort;
  readonly labels: Pick<FileLabelStorePort, "labels">;
  readonly threadTitle: (threadId: string) => Promise<string | null>;
  readonly clock: ClockPort;
}

const sectionOf = (artifact: ThreadArtifact, label: FileLabel | undefined) =>
  label?.role === "working"
    ? ("working" as const)
    : artifact.kind === "image"
      ? ("photos" as const)
      : ("files" as const);

const entry = (
  artifact: ThreadArtifact,
  threadTitle: string | null,
  title: string | null,
  label: FileLabel | undefined,
) => ({
  fileId: artifact.id,
  threadId: artifact.threadId,
  threadTitle,
  name: displayText(artifact.path.split("/").at(-1) || artifact.path),
  title,
  section: sectionOf(artifact, label),
  kind: artifact.kind,
  origin: artifact.source === "upload" ? ("uploaded" as const) : ("generated" as const),
  mediaType: displayText(artifact.mediaType, 128),
  sizeBytes: artifact.sizeBytes,
  version: artifact.version,
  createdAt: artifact.createdAt,
  deleted: artifact.deletedAt !== null,
  contentPath:
    artifact.copyRef === null
      ? null
      : `${FILE_CONTENT_PATH_PREFIX}${encodeURIComponent(artifact.id)}`,
});

export class ProductionFilesControl {
  readonly #options: ProductionFilesControlOptions;

  constructor(options: ProductionFilesControlOptions) {
    this.#options = options;
  }

  async #labels(artifacts: readonly ThreadArtifact[]): Promise<ReadonlyMap<string, FileLabel>> {
    const { ownerId, agentId } = this.#options.configuration;
    const labels = new Map<string, FileLabel>();
    for (let start = 0; start < artifacts.length; start += THREAD_ARTIFACT_LIST_LIMIT)
      for (const label of await this.#options.labels.labels({
        ownerId,
        agentId,
        artifactIds: artifacts
          .slice(start, start + THREAD_ARTIFACT_LIST_LIMIT)
          .map((artifact) => artifact.id),
      }))
        labels.set(label.artifactId, label);
    return labels;
  }

  async #title(label: FileLabel | undefined): Promise<string | null> {
    const contentSearch = this.#options.contentSearch;
    if (!contentSearch || !label?.titleRef) return null;
    const { ownerId, agentId } = this.#options.configuration;
    try {
      const payload = await contentSearch.payloads().get(label.titleRef);
      if (!payload) return null;
      const bytes = await contentSearch.protector.unprotect({ ownerId, agentId, payload });
      return displayText(new TextDecoder().decode(bytes));
    } catch {
      return null;
    }
  }

  async #entries(artifacts: readonly ThreadArtifact[]) {
    const labels = await this.#labels(artifacts);
    const threadTitles = new Map<string, string | null>();
    for (const threadId of new Set(artifacts.map((artifact) => artifact.threadId))) {
      const title = await this.#options.threadTitle(threadId).catch(() => null);
      threadTitles.set(threadId, title === null ? null : displayText(title));
    }
    return Promise.all(
      artifacts.map(async (artifact) => {
        const label = labels.get(artifact.id);
        return entry(
          artifact,
          threadTitles.get(artifact.threadId) ?? null,
          await this.#title(label),
          label,
        );
      }),
    );
  }

  async #searchNamesAndContents(
    listed: (
      before: string | null,
      limit: number,
      text: string | null,
    ) => Promise<{ readonly items: readonly ThreadArtifact[]; readonly nextCursor: string | null }>,
    search: string,
    limit: number,
  ): Promise<{ readonly items: readonly ThreadArtifact[]; readonly nextCursor: string | null }> {
    const contentSearch = this.#options.contentSearch;
    const { ownerId, agentId } = this.#options.configuration;
    const found = new Map<string, ThreadArtifact>();
    for (const artifact of (await listed(null, THREAD_ARTIFACT_LIST_LIMIT, search)).items)
      found.set(artifact.id, artifact);
    if (contentSearch) {
      const needle = search.toLocaleLowerCase();
      let scannedFiles = 0;
      let scannedBytes = 0;
      let before: string | null = null;
      scan: for (;;) {
        const page = await listed(before, THREAD_ARTIFACT_LIST_LIMIT, null);
        const labels = await this.#labels(page.items);
        for (const artifact of page.items) {
          if (found.has(artifact.id)) continue;
          const title = await this.#title(labels.get(artifact.id));
          if (title?.toLocaleLowerCase().includes(needle)) found.set(artifact.id, artifact);
          if (
            found.has(artifact.id) ||
            artifact.deletedAt !== null ||
            artifact.copyRef === null ||
            !CONTENT_SEARCH_KINDS.has(artifact.kind) ||
            artifact.sizeBytes > CONTENT_SEARCH_FILE_BYTES
          )
            continue;
          if (
            scannedFiles >= CONTENT_SEARCH_SCAN_FILES ||
            scannedBytes + artifact.sizeBytes > CONTENT_SEARCH_SCAN_BYTES
          )
            break scan;
          scannedFiles++;
          scannedBytes += artifact.sizeBytes;
          try {
            const payload = await contentSearch.payloads().get(artifact.copyRef);
            if (!payload) continue;
            const bytes = await contentSearch.protector.unprotect({
              ownerId,
              agentId,
              payload,
            });
            if (new TextDecoder().decode(bytes).toLocaleLowerCase().includes(needle))
              found.set(artifact.id, artifact);
          } catch {}
        }
        before = page.nextCursor;
        if (before === null) break;
      }
    }
    const items = [...found.values()]
      .sort(
        (left, right) =>
          right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id),
      )
      .slice(0, limit);
    return { items, nextCursor: null };
  }

  async #isLegacyPlace(artifact: ThreadArtifact): Promise<boolean> {
    const contentSearch = this.#options.contentSearch;
    if (
      !contentSearch ||
      artifact.source !== "upload" ||
      artifact.kind !== "document" ||
      artifact.mediaType !== "text/plain" ||
      artifact.copyRef === null ||
      artifact.sizeBytes > LEGACY_PLACE_MAXIMUM_BYTES
    )
      return false;
    const { ownerId, agentId } = this.#options.configuration;
    try {
      const payload = await contentSearch.payloads().get(artifact.copyRef);
      if (!payload) return false;
      const bytes = await contentSearch.protector.unprotect({ ownerId, agentId, payload });
      return legacySharedPlace(new TextDecoder().decode(bytes)) !== null;
    } catch {
      return false;
    }
  }

  async #content(artifact: ThreadArtifact): Promise<Uint8Array | null> {
    const contentSearch = this.#options.contentSearch;
    if (!contentSearch || artifact.copyRef === null) return null;
    const { ownerId, agentId } = this.#options.configuration;
    const payload = await contentSearch.payloads().get(artifact.copyRef);
    if (!payload) return null;
    return contentSearch.protector.unprotect({ ownerId, agentId, payload });
  }

  async #diff(fileId: string, baseFileId: string | null) {
    const { ownerId, agentId } = this.#options.configuration;
    const after = await this.#options.store.get({ ownerId, agentId, id: fileId });
    if (!after) throw new ContractValidationError("payload.fileId", "file is not known");
    const lineage = await this.#options.store.versions({
      ownerId,
      agentId,
      threadId: after.threadId,
      path: after.path,
    });
    const before =
      baseFileId === null
        ? ([...lineage]
            .filter(
              (artifact) => artifact.version < after.version && artifact.runId !== after.runId,
            )
            .sort((left, right) => right.version - left.version)[0] ?? null)
        : (lineage.find((artifact) => artifact.id === baseFileId) ?? null);
    if (baseFileId !== null && (before === null || before.id === after.id))
      throw new ContractValidationError(
        "payload.baseFileId",
        "is not another version of this file",
      );
    const [afterEntry, beforeEntry] = await this.#entries(
      before === null ? [after] : [after, before],
    );
    const lines = await this.#lines(
      after.path,
      [after, before].map((side) => side?.sizeBytes ?? 0),
      () =>
        Promise.all([
          this.#content(after),
          before === null ? Promise.resolve(new Uint8Array()) : this.#content(before),
        ]),
    );
    return {
      fileId,
      after: afterEntry as NonNullable<typeof afterEntry>,
      before: beforeEntry ?? null,
      ...lines,
    };
  }

  async #lines(
    name: string,
    sizes: readonly number[],
    read: () => Promise<readonly [Uint8Array | null, Uint8Array | null]>,
  ) {
    const limits =
      this.#options.configuration.runPolicy?.fileDiff ?? FILE_DIFF_CONFIGURATION_DEFAULTS;
    const empty = { added: 0, removed: 0, beforeLineCount: 0, afterLineCount: 0, hunks: [] };
    const result = (
      kind: "lines" | "side_by_side" | "too_large" | "unavailable",
      lines: FileLineDiff = empty,
    ) => ({ kind, ...lines });
    if (sizes.some((size) => size > limits.maximumBytes)) return result("too_large");
    const [afterBytes, beforeBytes] = await read().catch(() => [null, null] as const);
    if (afterBytes === null || beforeBytes === null) return result("unavailable");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let afterText: string;
    let beforeText: string;
    try {
      afterText = decoder.decode(afterBytes);
      beforeText = decoder.decode(beforeBytes);
    } catch {
      return result("side_by_side");
    }
    if (afterText.includes("\0") || beforeText.includes("\0")) return result("side_by_side");
    const lines = fileDiff(name, beforeText, afterText, {
      timeoutMilliseconds: limits.timeoutMilliseconds,
    });
    return lines === null ? result("too_large") : result("lines", lines);
  }

  async #held(approvalRequestId: string) {
    const { ownerId, agentId } = this.#options.configuration;
    const held = await this.#options.store.held({
      ownerId,
      agentId,
      approvalId: approvalRequestId,
    });
    if (!held)
      throw new ContractValidationError("payload.approvalRequestId", "no file change waits on it");
    const current =
      held.beforeArtifactId === null
        ? null
        : await this.#options.store.get({ ownerId, agentId, id: held.beforeArtifactId });
    const proposed = async (): Promise<Uint8Array | null> => {
      if (held.kind === "deleted") return new Uint8Array();
      const contentSearch = this.#options.contentSearch;
      if (!contentSearch || held.proposedCopyRef === null) return null;
      const payload = await contentSearch.payloads().get(held.proposedCopyRef);
      return payload ? contentSearch.protector.unprotect({ ownerId, agentId, payload }) : null;
    };
    const lines =
      current === null
        ? await this.#lines("", [], async () => [null, null] as const)
        : await this.#lines(current.path, [current.sizeBytes, held.sizeBytes ?? 0], async () =>
            Promise.all([proposed(), this.#content(current)]),
          );
    return {
      approvalRequestId,
      change: held.kind,
      state:
        held.state === "pending" &&
        Date.parse(held.expiresAt) <= Date.parse(this.#options.clock.now())
          ? "expired"
          : held.state,
      current: current === null ? null : ((await this.#entries([current]))[0] ?? null),
      proposedSizeBytes: held.sizeBytes,
      expiresAt: held.expiresAt,
      ...lines,
    };
  }

  async query(query: GatewayV2Query, context?: GatewayV2QueryContext): Promise<GatewayV2Snapshot> {
    if (
      query.type !== "files.list.read" &&
      query.type !== "files.section.read" &&
      query.type !== "files.versions.read" &&
      query.type !== "files.diff.read" &&
      query.type !== "files.held.read"
    )
      throw new Error("FILES_OPERATION_NOT_INSTALLED");
    const { ownerId, agentId } = this.#options.configuration;
    if (
      context?.authentication?.ownerId !== ownerId ||
      query.scope.ownerId !== ownerId ||
      query.scope.agentId !== agentId
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "FILES_SCOPE_MISMATCH");
    if (query.type === "files.diff.read")
      return {
        ...query,
        kind: "snapshot",
        type: "files.diff.snapshot",
        actor: { actorType: "system", actorId: "agent-service" },
        payload: {
          ...(await this.#diff(query.payload.fileId, query.payload.baseFileId)),
          generatedAt: this.#options.clock.now(),
        },
      };
    if (query.type === "files.held.read")
      return {
        ...query,
        kind: "snapshot",
        type: "files.held.snapshot",
        actor: { actorType: "system", actorId: "agent-service" },
        payload: {
          ...(await this.#held(query.payload.approvalRequestId)),
          generatedAt: this.#options.clock.now(),
        },
      };
    if (query.type === "files.versions.read") {
      const { fileId } = query.payload;
      const found = await this.#options.store.get({ ownerId, agentId, id: fileId });
      if (!found) throw new ContractValidationError("payload.fileId", "file is not known");
      const lineage = await this.#options.store.versions({
        ownerId,
        agentId,
        threadId: found.threadId,
        path: found.path,
      });
      return {
        ...query,
        kind: "snapshot",
        type: "files.versions.snapshot",
        actor: { actorType: "system", actorId: "agent-service" },
        payload: {
          fileId,
          versions: await this.#entries(
            [...lineage].sort((left, right) => right.version - left.version),
          ),
          generatedAt: this.#options.clock.now(),
        },
      };
    }
    const filter =
      query.type === "files.section.read"
        ? { kind: null, section: query.payload.section }
        : { kind: query.payload.kind, origin: query.payload.origin };
    const search = query.payload.search?.trim() ?? "";
    const listed = (before: string | null, limit: number, text: string | null) =>
      this.#options.store.list({
        ownerId,
        agentId,
        threadId: null,
        ...filter,
        search: text,
        before,
        limit,
        latestOnly: true,
      });
    const page = await (search !== "" && this.#options.contentSearch
      ? this.#searchNamesAndContents(listed, search, query.payload.limit)
      : listed(query.payload.before, query.payload.limit, query.payload.search)
    ).catch((error: unknown) => {
      if (
        error instanceof ApplicationPortError &&
        error.code === PORT_ERROR_CODES.INVALID_OPERATION
      )
        throw new ContractValidationError("payload", "file list page is invalid");
      throw error;
    });
    const items: ThreadArtifact[] = [];
    for (const artifact of page.items)
      if (!(await this.#isLegacyPlace(artifact))) items.push(artifact);
    const payload = {
      files: await this.#entries(items),
      nextCursor: page.nextCursor,
      generatedAt: this.#options.clock.now(),
    };
    const actor = { actorType: "system", actorId: "agent-service" } as const;
    return query.type === "files.section.read"
      ? { ...query, kind: "snapshot", type: "files.section.snapshot", actor, payload }
      : { ...query, kind: "snapshot", type: "files.list.snapshot", actor, payload };
  }
}
