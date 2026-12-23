import type {
  ConversationAppendInput,
  ConversationHead,
  ConversationList,
  ConversationListItem,
  DataClassification,
  PayloadStorePort,
  RunPayloadArtifact,
  RunPayloadArtifactCommitInput,
  RunPayloadArtifactCommitResult,
  RunPayloadArtifactLookupInput,
  RunPayloadArtifactPort,
} from "@himawari-agent/application";
import {
  ApplicationPortError,
  PORT_ERROR_CODES,
  storedRunArtifactKey,
} from "@himawari-agent/application";
import type { AgentId, OwnerId, RunId } from "@himawari-agent/domain";
import { sameClassification, storedClassification } from "@himawari-agent/domain";
import { type FailureScheduler, NO_FAILURES } from "../deterministic.js";
import { frozenCopy } from "./helpers.js";

export class InMemoryRunPayloadArtifactStore implements RunPayloadArtifactPort {
  private readonly ownerId: OwnerId;
  private readonly agentId: AgentId;
  private readonly payloads: PayloadStorePort;
  private readonly failures: FailureScheduler;
  private readonly records = new Map<string, RunPayloadArtifact>();
  private readonly segments = new Map<
    string,
    {
      readonly runId: RunId;
      readonly parent?: { readonly segmentId: string; readonly length: number };
      readonly items: ConversationAppendInput["items"][number][];
    }
  >();
  private readonly heads = new Map<
    string,
    {
      baseRunId?: RunId;
      covered: Set<RunId>;
      current?: { segmentId: string; length: number; dataClassification: DataClassification };
    }
  >();

  constructor(
    ownerId: OwnerId,
    agentId: AgentId,
    payloads: PayloadStorePort,
    failures: FailureScheduler = NO_FAILURES,
  ) {
    this.ownerId = ownerId;
    this.agentId = agentId;
    this.payloads = payloads;
    this.failures = failures;
  }

  async lookup(input: RunPayloadArtifactLookupInput): Promise<RunPayloadArtifact | undefined> {
    const record = this.records.get(this.key(input));
    if (!record) return undefined;
    if (!(await this.payloads.get(record.payloadRef))) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "Run Payload artifact references a missing Payload",
        { payloadRef: record.payloadRef },
      );
    }
    return frozenCopy(record);
  }

  async commit(input: RunPayloadArtifactCommitInput): Promise<RunPayloadArtifactCommitResult> {
    this.failures.checkpoint("runPayloadArtifact.commit");
    const identity = this.key(input);
    const existing = this.records.get(identity);
    if (existing) {
      if (!this.sameIdentity(existing, input)) {
        throw new ApplicationPortError(
          PORT_ERROR_CODES.CONFLICT,
          "Run Payload artifact operation identity conflicts with its existing receipt",
        );
      }
      return { ref: existing.payloadRef, replayed: true, artifact: frozenCopy(existing) };
    }
    const prior = await this.payloads.get(input.payload.ref);
    if (prior) {
      if (
        prior.contentDigest !== input.payload.contentDigest ||
        prior.contentType !== input.payload.contentType ||
        !sameClassification(prior.dataClassification, input.payload.dataClassification)
      ) {
        throw new ApplicationPortError(
          PORT_ERROR_CODES.CONFLICT,
          "Payload reference conflicts with existing content",
          { payloadRef: input.payload.ref },
        );
      }
    } else {
      await this.payloads.put(input.payload);
    }
    const artifact = frozenCopy({
      ownerId: this.ownerId,
      agentId: this.agentId,
      runId: input.runId,
      purpose: input.purpose,
      operationKey: input.operationKey,
      payloadRef: input.payload.ref,
      contentDigest: input.payload.contentDigest,
      contentType: input.payload.contentType,
      dataClassification: storedClassification(input.payload.dataClassification),
      createdAt: input.payload.createdAt,
    });
    this.records.set(identity, artifact);
    return { ref: artifact.payloadRef, replayed: false, artifact };
  }

  async appendConversation(input: ConversationAppendInput): Promise<ConversationHead> {
    this.failures.checkpoint("runPayloadArtifact.appendConversation");
    let segment = this.segments.get(input.segmentId);
    if (segment && segment.runId !== input.runId)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.CONFLICT,
        "Conversation segment belongs to another Run",
      );
    if (!segment) {
      if (input.parent && !this.segments.has(input.parent.segmentId))
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          "Conversation parent segment is missing",
        );
      segment = {
        runId: input.runId,
        ...(input.parent ? { parent: input.parent } : {}),
        items: [],
      };
      this.segments.set(input.segmentId, segment);
    }
    let last = segment.items.at(-1)?.position ?? segment.parent?.length ?? 0;
    for (const item of input.items) {
      if (item.position !== last + 1)
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          "Conversation items must follow the last position",
        );
      if (
        !this.records.has(
          this.key({
            runId: item.messageRunId,
            purpose: "runtime_history",
            operationKey: storedRunArtifactKey("runtime_history", item.operationKey),
          }),
        )
      )
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          "Conversation item names a missing message",
        );
      segment.items.push({ ...item });
      last = item.position;
    }
    if (input.length !== last)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "Conversation length does not match its items",
      );
    const head = this.heads.get(input.runId) ?? {
      ...(input.baseRunId ? { baseRunId: input.baseRunId } : {}),
      covered: new Set<RunId>(),
    };
    for (const covered of input.coveredRunIds) head.covered.add(covered);
    head.current = {
      segmentId: input.segmentId,
      length: input.length,
      dataClassification: input.dataClassification,
    };
    this.heads.set(input.runId, head);
    return Object.freeze({
      runId: input.runId,
      segmentId: input.segmentId,
      length: input.length,
      dataClassification: input.dataClassification,
    });
  }

  async conversationHead(runId: RunId): Promise<ConversationHead | undefined> {
    const current = this.heads.get(runId)?.current;
    return current ? Object.freeze({ runId, ...current }) : undefined;
  }

  async readConversation(head: ConversationHead): Promise<ConversationList> {
    const items: ConversationListItem[] = [];
    let segmentId: string | undefined = head.segmentId;
    let upto = head.length;
    while (segmentId) {
      const segment = this.segments.get(segmentId);
      if (!segment) break;
      const floor = segment.parent?.length ?? 0;
      for (const item of segment.items) {
        if (item.position <= floor || item.position > upto) continue;
        const artifact = this.records.get(
          this.key({
            runId: item.messageRunId,
            purpose: "runtime_history",
            operationKey: storedRunArtifactKey("runtime_history", item.operationKey),
          }),
        );
        if (!artifact) continue;
        items.push(
          Object.freeze({
            ...item,
            payloadRef: artifact.payloadRef,
            dataClassification: artifact.dataClassification,
          }),
        );
      }
      upto = Math.min(upto, floor);
      segmentId = segment.parent?.segmentId;
    }
    items.sort((left, right) => left.position - right.position);
    if (items.length !== head.length || items.some((item, index) => item.position !== index + 1))
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "Conversation record is incomplete",
      );
    const covered = new Set<RunId>();
    const seen = new Set<RunId>();
    let runId: RunId | undefined = head.runId;
    while (runId && !seen.has(runId)) {
      seen.add(runId);
      const entry = this.heads.get(runId);
      if (!entry) break;
      for (const id of entry.covered) covered.add(id);
      runId = entry.baseRunId;
    }
    return Object.freeze({
      items: Object.freeze(items),
      coveredRunIds: Object.freeze([...covered].sort()),
    });
  }

  private key(input: RunPayloadArtifactLookupInput): string {
    return `${input.runId}\u0000${input.purpose}\u0000${input.operationKey}`;
  }

  private sameIdentity(
    existing: RunPayloadArtifact,
    input: RunPayloadArtifactCommitInput,
  ): boolean {
    return (
      existing.contentDigest === input.payload.contentDigest &&
      existing.contentType === input.payload.contentType &&
      sameClassification(existing.dataClassification, input.payload.dataClassification)
    );
  }
}
