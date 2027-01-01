import type { AgentId, OwnerId, RunId } from "@himawari-agent/domain";
import { isDataClassification, storedClassification } from "@himawari-agent/domain";
import {
  BACKGROUND_JOB_FAILED,
  BACKGROUND_JOB_RESULT,
  BACKGROUND_JOB_STEP_RESULT,
  BACKGROUND_JOB_WAITING,
  BACKGROUND_JOB_WITHOUT_QUESTION,
  BACKGROUND_JOB_WORKING,
  BACKGROUND_JOBS_HEADER,
  CHAT_TASK_BOUNDARY,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { ApplicationPortError, PORT_ERROR_CODES } from "../ports/common.js";
import {
  BACKGROUND_JOBS_BLOCK_REF,
  contextArtifactOperationKey,
  isLateMark,
  isProductContextRunState,
  isProductContextSetAsides,
  type ProductContextBlock,
  type ProductContextEnvelopeV1,
  type ProductContextQuestion,
  type ProductContextRunState,
  type ProductContextSetAside,
  type StepLeftOpen,
} from "../ports/context-projection.js";
import { isMemoryDates } from "../ports/memory-dates.js";
import type { PayloadProtectorPort, PayloadStorePort } from "../ports/observability.js";
import { type RunArtifactKey, runArtifactKey } from "../ports/run-artifact-registry.js";
import type { RunCheckpointStore } from "../ports/run-checkpoints.js";
import type { RunPayloadArtifactPort } from "../ports/run-payload-artifacts.js";
import type { RuntimeHistoryState } from "../ports/runtime-history.js";
import type { ClockPort, IdGeneratorPort } from "../ports/system.js";
import type { ThreadRepositoryPort } from "../ports/threads.js";
import type {
  DataClassification,
  PayloadRef,
  RuntimeHistoryRecovery,
  RuntimeProjection,
  RuntimeProjectionContextBlock,
  RuntimeProjectionMessage,
  RuntimeProjectionPort,
  RuntimeProjectionRequest,
} from "../runtime-port.js";
import { type AttachmentImage, IMAGE_CONTENT_TYPE } from "./attachment-tags.js";
import { failureCause } from "./failure-cause.js";
import {
  classificationRank,
  highestClassification,
  modelVisibleCeiling,
  sameClassification,
} from "./model-visibility.js";
import { splitOwnSections } from "./own-sections.js";
import {
  expandOwnerMessages,
  type NamedSkillPort,
  type OwnerMessageSources,
  type QuotedMessage,
  quotedWords,
  readQuotableMessage,
} from "./owner-message-tags.js";
import type { RecallOnItsWay } from "./recall-on-its-way.js";
import type { RunEnding } from "./run-ending-words.js";
import { ownerMessageIdsIn } from "./run-execution-input-service.js";
import {
  isConversationHead,
  isRuntimeHistoryReference,
  RuntimeHistoryService,
} from "./runtime-history-service.js";
import { resultsOf, stepsWithoutResult } from "./steps-without-result.js";

const CURRENT_TASK_POLICY = CHAT_TASK_BOUNDARY.text;

const BACKGROUND_JOB_LINES = {
  working: BACKGROUND_JOB_WORKING,
  waiting: BACKGROUND_JOB_WAITING,
  failed: BACKGROUND_JOB_FAILED,
};

function backgroundJobState(
  status: ProductContextRunState["status"],
): keyof typeof BACKGROUND_JOB_LINES {
  if (status === "awaiting_approval") return "waiting";
  return status === "failed" ? "failed" : "working";
}

interface ChosenHistory {
  readonly native?: RuntimeHistoryState;
  readonly from?: NonNullable<ProductContextEnvelopeV1["runtimeHistory"]>;
  readonly recovery?: RuntimeHistoryRecovery;
}

export interface ContextProjectionServiceDependencies {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threads: Pick<
    ThreadRepositoryPort,
    "readCommittedMessagesByIds" | "readFoldedOwnerMessages" | "readRuntimeHistoryBefore"
  >;
  readonly checkpoints: Pick<RunCheckpointStore, "read">;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly artifacts: RunPayloadArtifactPort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly history?: RuntimeHistoryService;
  readonly skills?: NamedSkillPort;
  readonly recallOnItsWay?: RecallOnItsWay;
}

const GAVE_UP: ReadonlySet<ProductContextRunState["status"]> = new Set(["cancelled", "failed"]);
const STEP_RESULT_LIMIT = 8_000;

export class ContextProjectionService implements RuntimeProjectionPort {
  readonly #dependencies: ContextProjectionServiceDependencies;
  readonly #history: RuntimeHistoryService;

  constructor(dependencies: ContextProjectionServiceDependencies) {
    this.#dependencies = dependencies;
    this.#history = dependencies.history ?? new RuntimeHistoryService(dependencies);
  }

  async resolveProjection(input: RuntimeProjectionRequest): Promise<RuntimeProjection> {
    this.assertScope(input);
    const envelope = await this.readEnvelope(input);
    const chosen = await this.chooseHistory(input, envelope);
    const nativeHistory = chosen.native;
    const attachmentClassifications: DataClassification[] = [];
    const attachments = { count: 0 };
    const images: AttachmentImage[] = [];
    const recall = this.#dependencies.recallOnItsWay?.of(input.runId);
    const recalled = recall?.blocks.then((blocks) => this.readBlocks(input, blocks));
    recalled?.catch(() => undefined);
    const [history, prompt, policyTexts, { rest, own }, given, waiting] = await Promise.all([
      this.readHistory(
        input,
        envelope,
        attachmentClassifications,
        attachments,
        nativeHistory?.coveredRunIds,
      ),
      this.readText(input, envelope.prompt.payloadRef, "context prompt").then((text) =>
        this.expandOwnerText(
          input,
          text,
          attachmentClassifications,
          attachments,
          async (name) =>
            await this.#dependencies.skills?.readNamedSkill({ name, runId: input.runId }),
          images,
        ),
      ),
      Promise.all(
        envelope.systemPolicyRefs.map(({ payloadRef }) =>
          this.readText(input, payloadRef, "context system policy"),
        ),
      ),
      this.readText(input, input.systemInstructionRef, "system instruction").then(splitOwnSections),
      this.readContextBlocks(input, envelope),
      this.backgroundJobs(input, envelope.setAsides ?? []),
    ]);
    const systemInstruction = [
      rest,
      ...policyTexts,
      CURRENT_TASK_POLICY,
      ...own.map(({ text }) => text),
    ]
      .filter((text) => text.length > 0)
      .join("\n\n");
    const recallArrived = recall?.arrived === true && input.askedAhead !== true;
    const contextBlocks = [
      ...history.systemBlocks,
      ...given,
      ...((recallArrived && (await recalled)) || []),
      ...waiting,
    ];
    const answerLocale = envelope.systemPolicyRefs.find(({ kind }) => kind === "answer-locale");
    const contentClassification = highestClassification(input.dataClassification, [
      ...(chosen.from ? [chosen.from.reference.dataClassification] : []),
      ...envelope.history.map(({ dataClassification }) => dataClassification),
      ...contextBlocks.map(({ dataClassification }) => dataClassification),
      ...attachmentClassifications,
    ]);
    return Object.freeze({
      systemInstruction,
      contentClassification,
      ...(attachments.count > 0 ? { ownerAttachments: attachments.count } : {}),
      ...(answerLocale ? { answerLocaleRef: answerLocale.ref } : {}),
      ...(envelope.needsMoreThought ? { needsMoreThought: true as const } : {}),
      ...(nativeHistory ? { nativeHistory } : {}),
      coveredRunIds: [
        ...new Set([
          ...(nativeHistory?.coveredRunIds ?? []),
          ...envelope.history.flatMap((item) => (item.runState ? [item.runState.runId] : [])),
        ]),
      ],
      ...(chosen.from?.runState.status === "cancelled"
        ? { interruptedRunId: chosen.from.runState.runId }
        : {}),
      ...(chosen.from && !GAVE_UP.has(chosen.from.runState.status)
        ? { stepsGoOnAside: true as const }
        : {}),
      ...(chosen.recovery ? { historyRecovery: chosen.recovery } : {}),
      history: Object.freeze(history.messages),
      prompt: Object.freeze({
        id: envelope.prompt.id,
        content: prompt,
        occurredAt: envelope.prompt.occurredAt,
        ...(images.length ? { images: Object.freeze(images) } : {}),
        ...(envelope.prompt.sourceType === "external_event" ? { from: "outside" as const } : {}),
      }),
      contextBlocks: contextBlocks,
      ...(recalled && !recallArrived ? { recallOnItsWay: recalled } : {}),
    });
  }

  async captureHistory(input: Parameters<RuntimeHistoryService["save"]>[0]) {
    const joined = await this.#runsJoinedInto(input);
    return this.#history.save(
      joined.length === 0
        ? input
        : { ...input, coveredRunIds: [...(input.coveredRunIds ?? []), ...joined] },
    );
  }

  async #runsJoinedInto({
    runId,
    messages,
  }: Parameters<RuntimeHistoryService["save"]>[0]): Promise<readonly RunId[]> {
    const said = ownerMessageIdsIn(messages);
    if (said.size === 0) return [];
    const { ownerId, agentId, threads } = this.#dependencies;
    const folded = await threads.readFoldedOwnerMessages({ ownerId, agentId, runId });
    return folded.flatMap((message) => (said.has(message.messageId) ? [message.runId] : []));
  }

  async loadHistory(...input: Parameters<RuntimeHistoryService["load"]>) {
    return this.#history.load(...input);
  }

  async historyMessageRef(head: Parameters<RuntimeHistoryService["messageRef"]>[0]) {
    return this.#history.messageRef(head);
  }

  async captureFinalAnswer(input: {
    readonly runId: RunId;
    readonly text: string;
    readonly dataClassification: DataClassification;
  }): Promise<PayloadRef> {
    if (input.text.trim().length === 0) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "A final answer Payload cannot be empty",
      );
    }
    return this.commitTextArtifact(
      input.runId,
      "final_answer",
      runArtifactKey("final-answer", input.runId),
      input.text,
      input.dataClassification,
    );
  }

  async captureStoppedAnswer(input: {
    readonly runId: RunId;
    readonly ending?: RunEnding;
    readonly text: string;
    readonly dataClassification: DataClassification;
  }): Promise<PayloadRef> {
    if (input.text.trim().length === 0) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "A stopped answer Payload cannot be empty",
      );
    }
    return this.commitTextArtifact(
      input.runId,
      "final_answer",
      runArtifactKey(input.ending === "failed" ? "failed-answer" : "stopped-answer", input.runId),
      input.text,
      input.dataClassification,
    );
  }

  async proposeCompaction(input: {
    readonly runId: RunId;
    readonly sessionId: RuntimeProjectionRequest["sessionId"];
    readonly summary: string;
    readonly firstKeptEntryId: string;
    readonly tokensBefore: number;
    readonly dataClassification: DataClassification;
  }): Promise<PayloadRef> {
    if (
      input.summary.trim().length === 0 ||
      !Number.isSafeInteger(input.tokensBefore) ||
      input.tokensBefore < 0
    ) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "Compaction proposal is invalid",
      );
    }
    return this.commitTextArtifact(
      input.runId,
      "context",
      runArtifactKey("compaction", `${input.runId}:${input.firstKeptEntryId}`),
      input.summary,
      input.dataClassification,
    );
  }

  private async readEnvelope(input: RuntimeProjectionRequest): Promise<ProductContextEnvelopeV1> {
    const artifact = await this.#dependencies.artifacts.lookup({
      runId: input.runId,
      purpose: "context",
      operationKey: contextArtifactOperationKey(input.runId),
    });
    if (!artifact) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_FOUND,
        "The Run context artifact is missing",
        { runId: input.runId },
      );
    }
    if (
      artifact.payloadRef !== input.contextEnvelopeRef ||
      artifact.contentType !== "application/json" ||
      artifact.ownerId !== input.ownerId ||
      artifact.agentId !== input.agentId
    ) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "The context artifact is outside the requested Run scope",
        { runId: input.runId },
      );
    }
    const payload = await this.#dependencies.payloads.get(artifact.payloadRef);
    if (
      !payload ||
      payload.ref !== artifact.payloadRef ||
      payload.contentDigest !== artifact.contentDigest ||
      payload.contentType !== artifact.contentType ||
      !sameClassification(payload.dataClassification, artifact.dataClassification)
    ) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_FOUND,
        "The Run context Payload is missing or does not match its receipt",
        { runId: input.runId, payloadRef: artifact.payloadRef },
      );
    }
    const plaintext = await this.#dependencies.protector.unprotect({
      ownerId: input.ownerId,
      agentId: input.agentId,
      payload,
    });
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
    } catch {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "The Run context Payload is not valid JSON",
        { runId: input.runId },
      );
    }
    if (!isContextEnvelope(value)) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "The Run context Payload is not a context.v1 envelope",
        { runId: input.runId },
      );
    }
    if (
      value.ownerId !== input.ownerId ||
      value.agentId !== input.agentId ||
      value.sessionId !== input.sessionId ||
      value.threadId !== input.threadId ||
      value.runId !== input.runId
    ) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "The context envelope does not match the requested Run scope",
        { runId: input.runId },
      );
    }
    if (value.sourceWatermark !== null && !Number.isSafeInteger(value.sourceWatermark)) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "The context source watermark is invalid",
        { runId: input.runId },
      );
    }
    return value;
  }

  private async chooseHistory(
    input: RuntimeProjectionRequest,
    envelope: ProductContextEnvelopeV1,
  ): Promise<ChosenHistory> {
    let from = envelope.runtimeHistory;
    if (!from) return {};
    const reason = input.historyFallback === "previous_round" ? "refused" : "unreadable";
    let refused = reason === "refused";
    let causeCode: string | null = null;
    let roundsBack = 0;
    while (from) {
      const { reference } = from;
      const native = await this.#history
        .loadPrepared(input.runId, reference, modelVisibleCeiling())
        .catch((error: unknown) => {
          causeCode ??= failureCause(error);
          return undefined;
        });
      if (native && !refused)
        return {
          native,
          from,
          ...(roundsBack > 0
            ? { recovery: { reason, causeCode, roundsBack, continuedFrom: "earlier_round" } }
            : {}),
        };
      if (native) refused = false;
      roundsBack += 1;
      from = await this.#dependencies.threads.readRuntimeHistoryBefore(
        input.ownerId,
        input.agentId,
        reference.runId,
      );
    }
    return { recovery: { reason, causeCode, roundsBack, continuedFrom: "thread_messages" } };
  }

  private async readHistory(
    input: RuntimeProjectionRequest,
    envelope: ProductContextEnvelopeV1,
    attachmentClassifications: DataClassification[],
    attachments: { count: number },
    coveredRunIds: readonly RunId[] = [],
  ): Promise<{
    readonly messages: readonly RuntimeProjectionMessage[];
    readonly systemBlocks: readonly RuntimeProjectionContextBlock[];
  }> {
    if (envelope.history.length === 0) {
      return { messages: [], systemBlocks: [] };
    }
    if (input.threadId === null) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "A context history requires a Thread scope",
      );
    }
    const messageIds = envelope.history.map(({ messageId }) => messageId);
    if (new Set(messageIds).size !== messageIds.length) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "The context history contains duplicate message IDs",
      );
    }
    const messages = await this.#dependencies.threads.readCommittedMessagesByIds({
      ownerId: input.ownerId,
      agentId: input.agentId,
      threadId: input.threadId,
      messageIds,
    });
    if (messages.length !== envelope.history.length) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_FOUND,
        "The context history is missing a selected committed message",
      );
    }
    const byId = new Map(messages.map((message) => [message.id, message]));
    const covered = new Set(coveredRunIds);
    const lastCoveredAsk = Math.max(
      0,
      ...messages
        .filter(({ role, runId }) => role !== "agent" && runId !== null && covered.has(runId))
        .map(({ sequence }) => sequence),
    );
    const alreadyCarried = ({ runId, sequence }: (typeof messages)[number]) =>
      runId === null ? sequence < lastCoveredAsk : covered.has(runId);
    const projected: RuntimeProjectionMessage[] = [];
    const systemBlocks: RuntimeProjectionContextBlock[] = [];
    let previousSequence = 0;
    for (const item of envelope.history) {
      const message = byId.get(item.messageId);
      if (
        !message ||
        message.ownerId !== input.ownerId ||
        message.agentId !== input.agentId ||
        message.threadId !== input.threadId ||
        message.status !== "committed" ||
        message.role !== item.role ||
        message.contentRef !== item.contentRef ||
        !sameClassification(message.dataClassification, item.dataClassification) ||
        message.committedAt !== item.occurredAt ||
        (item.runState !== undefined && item.runState.runId !== message.runId)
      ) {
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          "The context history message does not match its selected identity",
          { messageId: item.messageId },
        );
      }
      if (message.sequence <= previousSequence) {
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          "The context history is not ordered by committed message sequence",
          { messageId: item.messageId },
        );
      }
      previousSequence = message.sequence;
      if (!item.late && alreadyCarried(message)) continue;
      const stored = await this.readText(
        input,
        item.contentRef,
        "context history",
        item.dataClassification,
        modelVisibleCeiling(),
      );
      const content =
        item.role === "owner"
          ? await this.expandOwnerText(
              input,
              stored,
              attachmentClassifications,
              attachments,
              "name-only",
            )
          : stored;
      if (item.late) {
        projected.push({
          id: item.messageId,
          role: "user",
          content: Object.freeze([
            {
              type: "text",
              text: renderPrompt(BACKGROUND_JOB_RESULT, {
                question: await this.askedBefore(input, item.late.question),
                result: `${content}${await this.stepResult(item.late.step)}`,
              }),
            },
          ]),
          occurredAt: item.occurredAt,
        });
      } else if (item.role === "owner" || item.role === "agent") {
        projected.push({
          id: item.messageId,
          role: item.role === "owner" ? "user" : "assistant",
          content: Object.freeze([
            {
              type: "text",
              text:
                item.role === "owner" && item.runState?.status === "cancelled"
                  ? "[Himawari 系统记录：此历史请求所属任务已取消，仅保留为背景，不要自动恢复。取消不代表任何工具执行成功，也不代表已撤销之前的副作用。]\n" +
                    content
                  : content,
            },
          ]),
          occurredAt: item.occurredAt,
        });
      } else {
        systemBlocks.push({
          authority: "non-authoritative",
          kind: "system-history",
          ref: item.messageId,
          content,
          dataClassification: item.dataClassification,
          productRole: "system",
        });
      }
    }
    return { messages: projected, systemBlocks };
  }

  private async stepResult(step: StepLeftOpen | undefined): Promise<string> {
    if (!step || !isConversationHead(step.leftAt) || !isConversationHead(step.doneAt)) return "";
    const ceiling = modelVisibleCeiling();
    if (
      [step.leftAt, step.doneAt].some(
        ({ dataClassification }) =>
          classificationRank(dataClassification) > classificationRank(ceiling),
      )
    )
      return "";
    const [left, done] = await Promise.all([
      this.#history.load(step.leftAt, ceiling),
      this.#history.load(step.doneAt, ceiling),
    ]);
    const found = resultsOf(stepsWithoutResult(left.messages), done.messages).join("\n");
    if (found === "") return "";
    return renderPrompt(BACKGROUND_JOB_STEP_RESULT, {
      result: JSON.stringify(found.slice(0, STEP_RESULT_LIMIT)),
    });
  }

  private async readContextBlocks(
    input: RuntimeProjectionRequest,
    envelope: ProductContextEnvelopeV1,
  ): Promise<readonly RuntimeProjectionContextBlock[]> {
    const refs = new Set<string>();
    for (const { ref } of envelope.contextBlocks) {
      if (refs.has(ref)) {
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          "The context envelope contains duplicate block references",
          { ref },
        );
      }
      refs.add(ref);
    }
    return this.readBlocks(input, envelope.contextBlocks);
  }

  private async readBlocks(
    input: RuntimeProjectionRequest,
    blocks: readonly ProductContextBlock[],
  ): Promise<readonly RuntimeProjectionContextBlock[]> {
    return Promise.all(
      blocks.map(async (block) => ({
        authority: "non-authoritative" as const,
        kind: block.kind,
        ref: block.ref,
        content: await this.readText(
          input,
          block.payloadRef,
          "context block",
          block.dataClassification,
          modelVisibleCeiling(),
        ),
        ...(block.sourceRef ? { sourceRef: block.sourceRef } : {}),
        dataClassification: block.dataClassification,
        ...(block.dates ? { dates: block.dates } : {}),
      })),
    );
  }

  private async askedBefore(
    input: RuntimeProjectionRequest,
    question: ProductContextQuestion | null,
  ): Promise<string> {
    if (question === null) return BACKGROUND_JOB_WITHOUT_QUESTION.text;
    return quotedWords(
      await this.readText(
        input,
        question.contentRef,
        "background job question",
        question.dataClassification,
        modelVisibleCeiling(),
      ),
    );
  }

  private async backgroundJobs(
    input: RuntimeProjectionRequest,
    setAsides: readonly ProductContextSetAside[],
  ): Promise<readonly RuntimeProjectionContextBlock[]> {
    if (setAsides.length === 0) return [];
    const lines = await Promise.all(
      setAsides.map(async ({ runState, question }) =>
        renderPrompt(BACKGROUND_JOB_LINES[backgroundJobState(runState.status)], {
          job: runState.runId,
          question: await this.askedBefore(input, question),
        }),
      ),
    );
    return [
      {
        authority: "non-authoritative",
        kind: "background-jobs",
        ref: BACKGROUND_JOBS_BLOCK_REF,
        content: [BACKGROUND_JOBS_HEADER.text, ...lines].join("\n"),
        dataClassification: highestClassification(
          "private",
          setAsides.flatMap(({ question }) => (question ? [question.dataClassification] : [])),
        ),
      },
    ];
  }

  private async readQuoted(
    input: RuntimeProjectionRequest,
    messageId: string,
    classifications: DataClassification[],
  ): Promise<QuotedMessage | undefined> {
    if (!input.threadId) return undefined;
    const original = await readQuotableMessage(this.#dependencies.threads, {
      ownerId: input.ownerId,
      agentId: input.agentId,
      threadId: input.threadId,
      messageId,
    });
    if (!original) return undefined;
    const text = await this.readText(
      input,
      original.contentRef as PayloadRef,
      "reply quote",
      undefined,
      modelVisibleCeiling(),
    ).catch((error: unknown) => {
      if (error instanceof ApplicationPortError) return undefined;
      throw error;
    });
    if (text === undefined) return undefined;
    classifications.push(storedClassification(original.dataClassification));
    return { role: original.role, text };
  }

  private async expandOwnerText(
    input: RuntimeProjectionRequest,
    text: string,
    classifications: DataClassification[],
    attachments: { count: number },
    skill: OwnerMessageSources["skill"],
    images?: AttachmentImage[],
  ): Promise<string> {
    const expanded = await expandOwnerMessages(
      text,
      {
        skill,
        quoted: (messageId) => this.readQuoted(input, messageId, classifications),
        attachment: async (ref, contentType) => {
          const payload = await this.#dependencies.payloads.get(ref as PayloadRef);
          if (payload?.contentType !== contentType) return null;
          try {
            const content = await this.readText(
              input,
              ref as PayloadRef,
              contentType === IMAGE_CONTENT_TYPE ? "image" : "attachment",
              undefined,
              modelVisibleCeiling(),
            );
            classifications.push(storedClassification(payload.dataClassification));
            return content;
          } catch (error) {
            if (error instanceof ApplicationPortError) return null;
            throw error;
          }
        },
      },
      images,
    );
    attachments.count += expanded.attachments;
    return expanded.text;
  }

  private async readText(
    input: RuntimeProjectionRequest,
    ref: PayloadRef,
    label: string,
    expectedClassification?: DataClassification,
    ceiling: DataClassification = input.dataClassification,
  ): Promise<string> {
    const payload = await this.#dependencies.payloads.get(ref);
    if (!payload) {
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, `${label} Payload is missing`, {
        payloadRef: ref,
      });
    }
    if (classificationRank(payload.dataClassification) > classificationRank(ceiling)) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        ceiling === input.dataClassification
          ? `${label} Payload exceeds the Run data classification`
          : `${label} Payload exceeds what the model may see`,
        { payloadRef: ref },
      );
    }
    if (
      expectedClassification !== undefined &&
      !sameClassification(payload.dataClassification, expectedClassification)
    ) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        `${label} Payload classification does not match the selected context item`,
        { payloadRef: ref },
      );
    }
    if (!payload.contentType.startsWith("text/")) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        `${label} Payload is not text content`,
        { payloadRef: ref },
      );
    }
    const plaintext = await this.#dependencies.protector.unprotect({
      ownerId: input.ownerId,
      agentId: input.agentId,
      payload,
    });
    const text = new TextDecoder().decode(plaintext);
    if (text.trim().length === 0) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        `${label} Payload is empty`,
        { payloadRef: ref },
      );
    }
    return text;
  }

  private async commitTextArtifact(
    runId: RunId,
    purpose: "trace" | "context" | "final_answer",
    operationKey: RunArtifactKey,
    text: string,
    dataClassification: DataClassification,
  ): Promise<PayloadRef> {
    const ref = this.#dependencies.ids.next("runtime-payload");
    const payload = await this.#dependencies.protector.protect({
      ownerId: this.#dependencies.ownerId,
      agentId: this.#dependencies.agentId,
      ref,
      dataClassification,
      contentType: "text/plain",
      plaintext: new TextEncoder().encode(text),
      createdAt: this.#dependencies.clock.now(),
    });
    const receipt = await this.#dependencies.artifacts.commit({
      runId,
      purpose,
      operationKey,
      payload,
    });
    return receipt.ref;
  }

  private assertScope(input: RuntimeProjectionRequest): void {
    if (
      input.ownerId !== this.#dependencies.ownerId ||
      input.agentId !== this.#dependencies.agentId
    ) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Runtime projection scope is outside the bound Owner and Agent",
      );
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isContextEnvelope(value: unknown): value is ProductContextEnvelopeV1 {
  if (!isRecord(value)) return false;
  if (
    value["schemaVersion"] !== "context.v1" ||
    !nonEmpty(value["ownerId"]) ||
    !nonEmpty(value["agentId"]) ||
    !nonEmpty(value["sessionId"]) ||
    !(value["threadId"] === null || nonEmpty(value["threadId"])) ||
    !nonEmpty(value["runId"]) ||
    !nonEmpty(value["formedAt"]) ||
    !(
      value["sourceWatermark"] === null ||
      (typeof value["sourceWatermark"] === "number" &&
        Number.isSafeInteger(value["sourceWatermark"]) &&
        value["sourceWatermark"] >= 0)
    ) ||
    !nonEmpty(value["policyVersion"]) ||
    !Array.isArray(value["history"]) ||
    (value["runtimeHistory"] !== undefined &&
      (!isRecord(value["runtimeHistory"]) ||
        !isRuntimeHistoryReference(value["runtimeHistory"]["reference"]) ||
        !isProductContextRunState(value["runtimeHistory"]["runState"]) ||
        value["runtimeHistory"]["reference"].runId !==
          value["runtimeHistory"]["runState"].runId)) ||
    !isProductContextSetAsides(value["setAsides"]) ||
    !isRecord(value["prompt"]) ||
    !Array.isArray(value["systemPolicyRefs"]) ||
    !Array.isArray(value["contextBlocks"]) ||
    (value["needsMoreThought"] !== undefined && value["needsMoreThought"] !== true)
  )
    return false;
  const prompt = value["prompt"];
  if (
    !nonEmpty(prompt["id"]) ||
    !(
      prompt["sourceType"] === "user_message" ||
      prompt["sourceType"] === "schedule" ||
      prompt["sourceType"] === "external_event"
    ) ||
    !nonEmpty(prompt["payloadRef"]) ||
    !nonEmpty(prompt["occurredAt"])
  )
    return false;
  if (
    !value["history"].every((item: unknown) => {
      if (!isRecord(item)) return false;
      return (
        nonEmpty(item["messageId"]) &&
        (item["role"] === "owner" || item["role"] === "agent" || item["role"] === "system") &&
        nonEmpty(item["contentRef"]) &&
        nonEmpty(item["occurredAt"]) &&
        isDataClassification(item["dataClassification"]) &&
        (item["runState"] === undefined || isProductContextRunState(item["runState"])) &&
        isLateMark(item["late"])
      );
    }) ||
    !value["systemPolicyRefs"].every((item: unknown) => {
      if (!isRecord(item)) return false;
      return (
        nonEmpty(item["ref"]) &&
        nonEmpty(item["payloadRef"]) &&
        (item["kind"] === "policy" || item["kind"] === "answer-locale")
      );
    }) ||
    !value["contextBlocks"].every((item: unknown) => {
      if (!isRecord(item)) return false;
      return (
        (item["kind"] === "memory" ||
          item["kind"] === "conversation-recall" ||
          item["kind"] === "owner-rules" ||
          item["kind"] === "memory-snapshot" ||
          item["kind"] === "owner-profile" ||
          item["kind"] === "owner-agenda" ||
          item["kind"] === "capability-summary" ||
          item["kind"] === "runtime-environment") &&
        nonEmpty(item["ref"]) &&
        nonEmpty(item["payloadRef"]) &&
        (item["sourceRef"] === undefined || nonEmpty(item["sourceRef"])) &&
        (item["dates"] === undefined ||
          (item["kind"] === "memory" && isMemoryDates(item["dates"]))) &&
        isDataClassification(item["dataClassification"])
      );
    })
  )
    return false;
  return true;
}
