import type { AgentId, OwnerId, RunId } from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "../ports/common.js";
import type { PayloadProtectorPort, PayloadStorePort } from "../ports/observability.js";
import { runArtifactKey } from "../ports/run-artifact-registry.js";
import type { ConversationHead, RunPayloadArtifactPort } from "../ports/run-payload-artifacts.js";
import type {
  LegacyRuntimeHistoryReference,
  RuntimeHistoryPort,
  RuntimeHistoryReference,
  RuntimeHistoryState,
} from "../ports/runtime-history.js";
import type { ClockPort, IdGeneratorPort } from "../ports/system.js";
import {
  classificationRank,
  isDataClassification,
  sameClassification,
} from "./model-visibility.js";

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

const MESSAGES_PER_READ = 64;
const LOADED_LIMIT = 64;
const KEPT_TEXT_LIMIT = 16_000_000;
const PREPARED_LIMIT = 8;

function isClassification(value: unknown): value is DataClassification {
  return isDataClassification(value);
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
  private readonly texts = new Map<PayloadRef, string>();
  private keptText = 0;
  private readonly prepared = new Map<
    RunId,
    { readonly key: string; readonly state: Promise<RuntimeHistoryState> }
  >();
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
    const known = new Map<string, Entry | Promise<Entry>>(
      state.entries.map((entry) => [`${entry.dataClassification}:${entry.serialized}`, entry]),
    );
    const branches = state.segmentId !== undefined && shared > 0;
    const kept = branches ? shared : 0;
    const added = await Promise.all(
      serialized.slice(kept).map((text) => {
        const key = `${input.dataClassification}:${text}`;
        const entry =
          known.get(key) ?? this.writeMessage(input.runId, input.dataClassification, text);
        known.set(key, entry);
        return entry;
      }),
    );
    const entries: readonly Entry[] = [...state.entries.slice(0, kept), ...added];
    const items = added.map((entry, index) => ({
      position: kept + index + 1,
      messageRunId: entry.messageRunId,
      operationKey: entry.operationKey,
    }));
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
    if (classificationRank(reference.dataClassification) > classificationRank(classification))
      throw new Error("RUNTIME_HISTORY_CLASSIFICATION_DENIED");
    const head = isConversationHead(reference) ? reference : await this.recordedHead(reference);
    const loaded = await this.loadConversation(head, classification);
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

  prepare(
    runId: RunId,
    reference: RuntimeHistoryReference,
    classification: DataClassification,
  ): Promise<RuntimeHistoryState> {
    const state = this.load(reference, classification);
    state.catch(() => undefined);
    this.prepared.delete(runId);
    this.prepared.set(runId, { key: `${classification}:${referenceKey(reference)}`, state });
    if (this.prepared.size > PREPARED_LIMIT) {
      const oldest = this.prepared.keys().next().value;
      if (oldest !== undefined) this.prepared.delete(oldest);
    }
    return state;
  }

  async loadPrepared(
    runId: RunId,
    reference: RuntimeHistoryReference,
    classification: DataClassification,
  ): Promise<RuntimeHistoryState> {
    const prepared = this.prepared.get(runId);
    this.prepared.delete(runId);
    if (prepared?.key !== `${classification}:${referenceKey(reference)}`)
      return this.load(reference, classification);
    return prepared.state.catch(() => this.load(reference, classification));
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
    if (
      list.items.some(
        (item) => classificationRank(item.dataClassification) > classificationRank(classification),
      )
    )
      throw new Error("RUNTIME_HISTORY_CLASSIFICATION_DENIED");
    for (let start = 0; start < list.items.length; start += MESSAGES_PER_READ) {
      const page = list.items.slice(start, start + MESSAGES_PER_READ);
      const read = await Promise.all(page.map(({ payloadRef }) => this.messageText(payloadRef)));
      page.forEach((item, index) => {
        const serialized = read[index] as string;
        messages.push(JSON.parse(serialized));
        entries.push({
          serialized,
          dataClassification: item.dataClassification,
          messageRunId: item.messageRunId,
          operationKey: item.operationKey,
          payloadRef: item.payloadRef,
        });
      });
    }
    return { messages, entries, coveredRunIds: list.coveredRunIds };
  }

  private messageText(payloadRef: PayloadRef): string | Promise<string> {
    const kept = this.texts.get(payloadRef);
    if (kept === undefined) return this.readMessageText(payloadRef);
    this.keepText(payloadRef, kept);
    return kept;
  }

  private async readMessageText(payloadRef: PayloadRef): Promise<string> {
    const serialized = JSON.stringify(await this.readPayload(payloadRef));
    this.keepText(payloadRef, serialized);
    return serialized;
  }

  private keepText(payloadRef: PayloadRef, serialized: string): void {
    this.keptText += serialized.length - (this.texts.get(payloadRef)?.length ?? 0);
    this.texts.delete(payloadRef);
    this.texts.set(payloadRef, serialized);
    for (const [oldest, text] of this.texts) {
      if (this.keptText <= KEPT_TEXT_LIMIT) break;
      this.texts.delete(oldest);
      this.keptText -= text.length;
    }
  }

  private async recordedHead(reference: LegacyRuntimeHistoryReference): Promise<ConversationHead> {
    const head = await this.dependencies.artifacts.conversationHead(reference.runId);
    if (!head) throw new Error("RUNTIME_HISTORY_BASE_UNAVAILABLE");
    return head;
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
    this.keepText(receipt.ref, serialized);
    return {
      serialized,
      dataClassification,
      messageRunId: runId,
      operationKey,
      payloadRef: receipt.ref,
    };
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
