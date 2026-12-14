import type { AgentId, OwnerId, RunId } from "@himawari-agent/domain";
import type { PayloadRef } from "../ports/common.js";
import type {
  LegacyRunStoragePort,
  LegacySnapshotReference,
  UnrecordedSnapshot,
} from "../ports/legacy-run-storage.js";
import type { PayloadProtectorPort, PayloadStorePort } from "../ports/observability.js";
import { storedRunArtifactKey } from "../ports/run-artifact-registry.js";
import type { ConversationHead, RunPayloadArtifactPort } from "../ports/run-payload-artifacts.js";
import type { IdGeneratorPort } from "../ports/system.js";

const LEGACY_CONTINUATION = '"version":"pi-tool-batch.v3"';

export interface LegacyRunStorageConversionResult {
  readonly snapshotsConverted: number;
  readonly snapshotsUnreadable: number;
  readonly forkPinsRepointed: number;
  readonly forkPinsDropped: number;
}

interface SnapshotEntry {
  readonly runId: RunId;
  readonly operationKey: string;
}

interface SnapshotManifest {
  readonly entries: readonly SnapshotEntry[];
  readonly coveredRunIds: readonly RunId[];
}

interface Recorded {
  readonly threadId: UnrecordedSnapshot["threadId"];
  readonly head: ConversationHead;
  readonly manifest: SnapshotManifest;
  readonly covered: readonly RunId[];
}

function sameEntry(left: SnapshotEntry | undefined, right: SnapshotEntry | undefined): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.runId === right.runId &&
    left.operationKey === right.operationKey
  );
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function legacyReference(value: unknown): LegacySnapshotReference | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  return nonEmpty(item["runId"]) &&
    nonEmpty(item["operationKey"]) &&
    item["operationKey"].startsWith("snapshot:") &&
    nonEmpty(item["payloadRef"]) &&
    nonEmpty(item["dataClassification"])
    ? (item as unknown as LegacySnapshotReference)
    : undefined;
}

export class LegacyRunStorageConversion {
  readonly #ownerId: OwnerId;
  readonly #agentId: AgentId;
  readonly #legacy: LegacyRunStoragePort;
  readonly #artifacts: RunPayloadArtifactPort;
  readonly #payloads: Pick<PayloadStorePort, "get">;
  readonly #protector: Pick<PayloadProtectorPort, "unprotect">;
  readonly #ids: IdGeneratorPort;

  constructor(options: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly legacy: LegacyRunStoragePort;
    readonly artifacts: RunPayloadArtifactPort;
    readonly payloads: Pick<PayloadStorePort, "get">;
    readonly protector: Pick<PayloadProtectorPort, "unprotect">;
    readonly ids: IdGeneratorPort;
  }) {
    this.#ownerId = options.ownerId;
    this.#agentId = options.agentId;
    this.#legacy = options.legacy;
    this.#artifacts = options.artifacts;
    this.#payloads = options.payloads;
    this.#protector = options.protector;
    this.#ids = options.ids;
  }

  async convert(): Promise<LegacyRunStorageConversionResult> {
    const scope = { ownerId: this.#ownerId, agentId: this.#agentId };
    for (const open of await this.#legacy.openContinuations(scope)) {
      if ((await this.#text(open.payloadRef)).includes(LEGACY_CONTINUATION))
        throw new Error(`LEGACY_CONTINUATION_PENDING ${open.runId}`);
    }
    let snapshotsConverted = 0;
    let snapshotsUnreadable = 0;
    let previous: Recorded | undefined;
    for (const snapshot of await this.#legacy.unrecordedSnapshots(scope)) {
      if (previous && (snapshot.threadId === null || previous.threadId !== snapshot.threadId))
        previous = undefined;
      const manifest = await this.#manifest(snapshot).catch(() => undefined);
      const recorded = manifest
        ? await this.#record(snapshot, manifest, previous).catch(() => undefined)
        : undefined;
      if (recorded) {
        snapshotsConverted += 1;
        previous = recorded;
      } else snapshotsUnreadable += 1;
    }
    let forkPinsRepointed = 0;
    let forkPinsDropped = 0;
    for (const pin of await this.#legacy.legacyForkPins(scope)) {
      const repointed = await this.#repointedPin(pin.runtimeHistoryJson).catch(() => null);
      const changed = await this.#legacy.repointForkPin({
        ...scope,
        threadId: pin.threadId,
        expectedJson: pin.runtimeHistoryJson,
        runtimeHistoryJson: repointed,
      });
      if (!changed) continue;
      if (repointed) forkPinsRepointed += 1;
      else forkPinsDropped += 1;
    }
    return { snapshotsConverted, snapshotsUnreadable, forkPinsRepointed, forkPinsDropped };
  }

  async #repointedPin(json: string): Promise<string | null> {
    const pinned = JSON.parse(json) as { reference?: unknown; runState?: unknown };
    const reference = legacyReference(pinned.reference);
    if (!reference) return null;
    const manifest = await this.#manifest(reference);
    const head = await this.#artifacts.conversationHead(reference.runId);
    if (!head || head.length < manifest.entries.length) return null;
    const recorded = await this.#artifacts.readConversation(head);
    const prefix = manifest.entries.every(
      (entry, index) =>
        recorded.items[index]?.messageRunId === entry.runId &&
        recorded.items[index]?.operationKey === entry.operationKey,
    );
    if (!prefix) return null;
    const repointed: ConversationHead = {
      runId: head.runId,
      segmentId: head.segmentId,
      length: manifest.entries.length,
      dataClassification: reference.dataClassification,
    };
    return JSON.stringify({ reference: repointed, runState: pinned.runState });
  }

  async #record(
    snapshot: UnrecordedSnapshot,
    manifest: SnapshotManifest,
    previous: Recorded | undefined,
  ): Promise<Recorded> {
    let shared = 0;
    if (previous)
      while (
        shared < previous.manifest.entries.length &&
        shared < manifest.entries.length &&
        sameEntry(previous.manifest.entries[shared], manifest.entries[shared])
      )
        shared += 1;
    const covered = [...new Set([...manifest.coveredRunIds, snapshot.runId])];
    const base = previous?.covered.every((runId) => covered.includes(runId)) ? previous : undefined;
    const head = await this.#artifacts.appendConversation({
      runId: snapshot.runId,
      segmentId: this.#ids.next("conversation-segment"),
      ...(previous && shared > 0
        ? { parent: { segmentId: previous.head.segmentId, length: shared } }
        : {}),
      items: manifest.entries.slice(previous && shared > 0 ? shared : 0).map((entry, index) => ({
        position: (previous && shared > 0 ? shared : 0) + index + 1,
        messageRunId: entry.runId,
        operationKey: entry.operationKey,
      })),
      length: manifest.entries.length,
      dataClassification: snapshot.dataClassification,
      ...(base ? { baseRunId: base.head.runId } : {}),
      coveredRunIds: base ? covered.filter((runId) => !base.covered.includes(runId)) : covered,
    });
    return { threadId: snapshot.threadId, head, manifest, covered };
  }

  async #manifest(snapshot: LegacySnapshotReference): Promise<SnapshotManifest> {
    const artifact = await this.#artifacts.lookup({
      runId: snapshot.runId,
      purpose: "runtime_history",
      operationKey: storedRunArtifactKey("runtime_history", snapshot.operationKey),
    });
    if (!artifact || artifact.payloadRef !== snapshot.payloadRef)
      throw new Error("LEGACY_SNAPSHOT_SCOPE_INVALID");
    const manifest = JSON.parse(await this.#text(snapshot.payloadRef)) as Record<string, unknown>;
    const entries = manifest["entries"];
    const covered = manifest["coveredRunIds"];
    if (
      manifest["version"] !== "pi-history.v1" ||
      !Array.isArray(entries) ||
      !entries.every(
        (entry) =>
          entry &&
          typeof entry === "object" &&
          nonEmpty((entry as Record<string, unknown>)["runId"]) &&
          nonEmpty((entry as Record<string, unknown>)["operationKey"]) &&
          ((entry as Record<string, unknown>)["operationKey"] as string).startsWith("message:"),
      ) ||
      !Array.isArray(covered) ||
      !covered.every(nonEmpty)
    )
      throw new Error("LEGACY_SNAPSHOT_INVALID");
    return {
      entries: (entries as Record<string, string>[]).map((entry) => ({
        runId: entry["runId"] as RunId,
        operationKey: entry["operationKey"] as string,
      })),
      coveredRunIds: covered as RunId[],
    };
  }

  async #text(ref: PayloadRef): Promise<string> {
    const payload = await this.#payloads.get(ref);
    if (!payload) throw new Error("LEGACY_PAYLOAD_MISSING");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await this.#protector.unprotect({
        ownerId: this.#ownerId,
        agentId: this.#agentId,
        payload,
      }),
    );
  }
}
