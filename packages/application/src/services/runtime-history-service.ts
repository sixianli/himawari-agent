import type { AgentId, OwnerId, RunId } from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "../ports/common.js";
import type { PayloadProtectorPort, PayloadStorePort } from "../ports/observability.js";
import { runArtifactKey, storedRunArtifactKey } from "../ports/run-artifact-registry.js";
import type { ConversationHead, RunPayloadArtifactPort } from "../ports/run-payload-artifacts.js";
import type {
  LegacyRuntimeHistoryReference,
  RuntimeHistoryPort,
  RuntimeHistoryReference,
  RuntimeHistoryState,
} from "../ports/runtime-history.js";
import type { ClockPort, IdGeneratorPort } from "../ports/system.js";
import { sameClassification } from "./model-visibility.js";

const rank = { public: 0, private: 1, sensitive: 2, restricted: 3 };
interface Dependencies {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly artifacts: RunPayloadArtifactPort;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
}

interface Entry {
  readonly serialized: string;
  readonly dataClassification: DataClassification;
  readonly messageRunId: RunId;
  readonly operationKey: string;
  readonly payloadRef: PayloadRef;
}

interface RunState {
  readonly segmentId?: string;
  readonly own: boolean;
  readonly entries: readonly Entry[];
  readonly baseRunId?: RunId;
  readonly covered: ReadonlySet<RunId>;
}

const LOADED_LIMIT = 64;

function isClassification(value: unknown): value is DataClassification {
  return typeof value === "string" && Object.hasOwn(rank, value);
}

export function isConversationHead(value: unknown): value is ConversationHead {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item["runId"] === "string" &&
    item["runId"].length > 0 &&
    typeof item["segmentId"] === "string" &&
    item["segmentId"].length > 0 &&
    typeof item["length"] === "number" &&
    Number.isSafeInteger(item["length"]) &&
    item["length"] >= 0 &&
    isClassification(item["dataClassification"])
  );
}

function isLegacyReference(value: unknown): value is LegacyRuntimeHistoryReference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    ["runId", "operationKey", "payloadRef"].every(
      (key) => typeof item[key] === "string" && (item[key] as string).length > 0,
    ) && isClassification(item["dataClassification"])
  );
}

export function isRuntimeHistoryReference(value: unknown): value is RuntimeHistoryReference {
  return isConversationHead(value) || isLegacyReference(value);
}

function referenceKey(reference: RuntimeHistoryReference): string {
  return isConversationHead(reference)
    ? `head:${reference.segmentId}:${reference.length}`
    : `legacy:${reference.runId}:${reference.operationKey}`;
}

export class RuntimeHistoryService implements RuntimeHistoryPort {
  private readonly runs = new Map<RunId, RunState>();
  private readonly loaded = new Map<
    string,
    { readonly entries: readonly Entry[]; readonly covered: readonly RunId[] }
  >();
  private readonly lastMessages = new Map<string, PayloadRef>();
  private readonly dependencies: Dependencies;
  constructor(dependencies: Dependencies) {
    this.dependencies = dependencies;
  }

  async save(input: {
    readonly runId: RunId;
    readonly dataClassification: DataClassification;
    readonly coveredRunIds?: readonly RunId[];
    readonly messages: readonly unknown[];
    readonly base?: RuntimeHistoryReference;
  }): Promise<ConversationHead> {
    const serialized = input.messages.map((message) => {
      const text = JSON.stringify(message);
      if (text === undefined) throw new Error("RUNTIME_HISTORY_MESSAGE_INVALID");
      return text;
    });
    const state = this.runs.get(input.runId) ?? (await this.startRun(input));
    let shared = 0;
    while (
      shared < state.entries.length &&
      shared < serialized.length &&
      state.entries[shared]?.serialized === serialized[shared] &&
      sameClassification(state.entries[shared]?.dataClassification, input.dataClassification)
    )
      shared += 1;
    const known = new Map(
      state.entries.map((entry) => [`${entry.dataClassification}:${entry.serialized}`, entry]),
    );
    const branches = state.segmentId !== undefined && shared > 0;
    const entries: Entry[] = branches ? state.entries.slice(0, shared) : [];
    const items: { position: number; messageRunId: RunId; operationKey: string }[] = [];
    for (let index = entries.length; index < serialized.length; index += 1) {
      const text = serialized[index] as string;
      const entry =
        known.get(`${input.dataClassification}:${text}`) ??
        (await this.writeMessage(input.runId, input.dataClassification, text));
      entries.push(entry);
      known.set(`${input.dataClassification}:${text}`, entry);
      items.push({
        position: index + 1,
        messageRunId: entry.messageRunId,
        operationKey: entry.operationKey,
      });
    }
    const continues = branches && state.own && shared === state.entries.length;
    const segmentId = continues
      ? (state.segmentId as string)
      : this.dependencies.ids.next("conversation-segment");
    const parent =
      !continues && branches ? { segmentId: state.segmentId as string, length: shared } : undefined;
    const newlyCovered = [...new Set([...(input.coveredRunIds ?? []), input.runId])].filter(
      (runId) => !state.covered.has(runId),
    );
    const head = await this.dependencies.artifacts.appendConversation({
      runId: input.runId,
      segmentId,
      ...(parent ? { parent } : {}),
      items,
      length: entries.length,
      dataClassification: input.dataClassification,
      ...(state.baseRunId ? { baseRunId: state.baseRunId } : {}),
      coveredRunIds: newlyCovered,
    });
    this.runs.set(input.runId, {
      segmentId,
      own: true,
      entries,
      ...(state.baseRunId ? { baseRunId: state.baseRunId } : {}),
      covered: new Set([...state.covered, ...newlyCovered]),
    });
    if (this.runs.size > LOADED_LIMIT) {
      const oldest = this.runs.keys().next().value;
      if (oldest !== undefined && oldest !== input.runId) this.runs.delete(oldest);
    }
    const last = entries.at(-1);
    if (last) {
      this.lastMessages.set(`${head.segmentId}:${head.length}`, last.payloadRef);
      if (this.lastMessages.size > LOADED_LIMIT * 4) {
        const oldest = this.lastMessages.keys().next().value;
        if (oldest !== undefined) this.lastMessages.delete(oldest);
      }
    }
    return head;
  }

  async messageRef(head: ConversationHead): Promise<PayloadRef> {
    if (!isConversationHead(head) || head.length === 0)
      throw new Error("RUNTIME_HISTORY_REFERENCE_INVALID");
    const known = this.lastMessages.get(`${head.segmentId}:${head.length}`);
    if (known) return known;
    const last = (await this.dependencies.artifacts.readConversation(head)).items.at(-1);
    if (!last || last.position !== head.length) throw new Error("RUNTIME_HISTORY_MESSAGE_MISSING");
    return last.payloadRef;
  }

  async load(
    reference: RuntimeHistoryReference,
    classification: DataClassification,
  ): Promise<RuntimeHistoryState> {
    if (!isRuntimeHistoryReference(reference)) throw new Error("RUNTIME_HISTORY_REFERENCE_INVALID");
    if (rank[reference.dataClassification] > rank[classification])
      throw new Error("RUNTIME_HISTORY_CLASSIFICATION_DENIED");
    const loaded = isConversationHead(reference)
      ? await this.loadConversation(reference, classification)
      : await this.loadLegacy(reference, classification);
    this.remember(referenceKey(reference), {
      entries: loaded.entries,
      covered: loaded.coveredRunIds,
    });
    return {
      messages: loaded.messages,
      coveredRunIds: loaded.coveredRunIds,
      reference,
    };
  }

  private async startRun(input: {
    readonly runId: RunId;
    readonly base?: RuntimeHistoryReference;
  }): Promise<RunState> {
    if (!input.base) return { own: false, entries: [], covered: new Set() };
    const key = referenceKey(input.base);
    const loaded =
      this.loaded.get(key) ??
      (await this.load(input.base, "restricted").then(() => this.loaded.get(key)));
    if (!loaded) throw new Error("RUNTIME_HISTORY_BASE_UNAVAILABLE");
    const head = isConversationHead(input.base) ? input.base : undefined;
    return {
      ...(head ? { segmentId: head.segmentId } : {}),
      own: false,
      entries: loaded.entries,
      ...(head && head.runId !== input.runId ? { baseRunId: head.runId } : {}),
      covered: new Set(head ? loaded.covered : []),
    };
  }

  private async loadConversation(head: ConversationHead, classification: DataClassification) {
    const list = await this.dependencies.artifacts.readConversation(head);
    const messages: unknown[] = [];
    const entries: Entry[] = [];
    for (const item of list.items) {
      if (rank[item.dataClassification] > rank[classification])
        throw new Error("RUNTIME_HISTORY_CLASSIFICATION_DENIED");
      const message = await this.readPayload(item.payloadRef);
      messages.push(message);
      entries.push({
        serialized: JSON.stringify(message),
        dataClassification: item.dataClassification,
        messageRunId: item.messageRunId,
        operationKey: item.operationKey,
        payloadRef: item.payloadRef,
      });
    }
    return { messages, entries, coveredRunIds: list.coveredRunIds };
  }

  private async loadLegacy(ref: LegacyRuntimeHistoryReference, classification: DataClassification) {
    if (!ref.operationKey.startsWith("snapshot:"))
      throw new Error("RUNTIME_HISTORY_REFERENCE_INVALID");
    const manifest = (await this.readArtifact(ref, classification)) as {
      version?: unknown;
      entries?: unknown;
      coveredRunIds?: unknown;
    };
    if (
      !manifest ||
      manifest.version !== "pi-history.v1" ||
      !Array.isArray(manifest.entries) ||
      !manifest.entries.every(isLegacyReference) ||
      !Array.isArray(manifest.coveredRunIds) ||
      !manifest.coveredRunIds.every((id) => typeof id === "string" && id.length > 0)
    )
      throw new Error("RUNTIME_HISTORY_SNAPSHOT_INVALID");
    const messages: unknown[] = [];
    const entries: Entry[] = [];
    for (const item of manifest.entries as LegacyRuntimeHistoryReference[]) {
      if (!item.operationKey.startsWith("message:"))
        throw new Error("RUNTIME_HISTORY_MESSAGE_REFERENCE_INVALID");
      const message = await this.readArtifact(item, classification);
      messages.push(message);
      entries.push({
        serialized: JSON.stringify(message),
        dataClassification: item.dataClassification,
        messageRunId: item.runId,
        operationKey: item.operationKey,
        payloadRef: item.payloadRef,
      });
    }
    return { messages, entries, coveredRunIds: manifest.coveredRunIds as RunId[] };
  }

  private remember(
    key: string,
    value: { readonly entries: readonly Entry[]; readonly covered: readonly RunId[] },
  ): void {
    this.loaded.delete(key);
    this.loaded.set(key, value);
    if (this.loaded.size > LOADED_LIMIT) {
      const oldest = this.loaded.keys().next().value;
      if (oldest !== undefined) this.loaded.delete(oldest);
    }
  }

  private async writeMessage(
    runId: RunId,
    dataClassification: DataClassification,
    serialized: string,
  ): Promise<Entry> {
    const ref = this.dependencies.ids.next("runtime-history");
    const payload = await this.dependencies.protector.protect({
      ownerId: this.dependencies.ownerId,
      agentId: this.dependencies.agentId,
      ref,
      dataClassification,
      contentType: "application/json",
      plaintext: new TextEncoder().encode(serialized),
      createdAt: this.dependencies.clock.now(),
    });
    const operationKey = runArtifactKey(
      "conversation-message",
      `${dataClassification}:${payload.contentDigest}`,
    );
    const receipt = await this.dependencies.artifacts.commit({
      runId,
      purpose: "runtime_history",
      operationKey,
      payload,
    });
    return {
      serialized,
      dataClassification,
      messageRunId: runId,
      operationKey,
      payloadRef: receipt.ref,
    };
  }

  private async readArtifact(
    ref: LegacyRuntimeHistoryReference,
    classification: DataClassification,
  ): Promise<unknown> {
    if (rank[ref.dataClassification] > rank[classification])
      throw new Error("RUNTIME_HISTORY_CLASSIFICATION_DENIED");
    const artifact = await this.dependencies.artifacts.lookup({
      runId: ref.runId,
      purpose: "runtime_history",
      operationKey: storedRunArtifactKey("runtime_history", ref.operationKey),
    });
    if (
      !artifact ||
      artifact.ownerId !== this.dependencies.ownerId ||
      artifact.agentId !== this.dependencies.agentId ||
      artifact.payloadRef !== ref.payloadRef ||
      !sameClassification(artifact.dataClassification, ref.dataClassification)
    )
      throw new Error("RUNTIME_HISTORY_SCOPE_INVALID");
    return this.readPayload(ref.payloadRef);
  }

  private async readPayload(payloadRef: PayloadRef): Promise<unknown> {
    const payload = await this.dependencies.payloads.get(payloadRef);
    if (!payload || payload.contentType !== "application/json")
      throw new Error("RUNTIME_HISTORY_PAYLOAD_INVALID");
    const bytes = await this.dependencies.protector.unprotect({
      ownerId: this.dependencies.ownerId,
      agentId: this.dependencies.agentId,
      payload,
    });
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  }
}
