import { createIdempotencyKey, highestClassification } from "@himawari-agent/domain";
import {
  CHAT_CALL_TALK_NOTE,
  CHAT_OWNER_CALL_TURN,
  CHAT_OWNER_SPOKEN_TURN,
  CHAT_ROUND_TRIED_AGAIN,
  OWNER_WORDS_MOVED_HERE,
  OWNER_WORDS_ON_THEIR_OWN,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type {
  AuthorityFence,
  ClockPort,
  IdGeneratorPort,
  PayloadProtectorPort,
  PayloadStorePort,
  RunDispatchCandidate,
  RunDispatchPort,
  RunExecutionLease,
  RunExecutionSource,
  RunExecutionSourcePort,
  RunPayloadArtifactPort,
  ThreadRepositoryPort,
} from "../ports/index.js";
import {
  ApplicationPortError,
  claimFromRunExecutionLease,
  PORT_ERROR_CODES,
} from "../ports/index.js";
import { runArtifactKey } from "../ports/run-artifact-registry.js";
import {
  type CallOwnerNotes,
  type CallSpeechReader,
  type CallTalk,
  readOwnerMessageCallParts,
} from "./call-speech.js";
import type { ExecuteCoordinatedRunInput, RunCoordinatorCommands } from "./run-coordinator.js";
import { threadCommandFingerprint } from "./thread-command-service.js";

export interface RunExecutionPolicy {
  readonly thinkingLevel?: import("../ports/run-execution-source.js").RunThinkingLevel;
  readonly modelRef: string;
  readonly systemInstructionRef: string;
  readonly policyVersion: string;
  readonly policies: ExecuteCoordinatedRunInput["context"]["policies"];
  readonly answerLocalePolicy?: ExecuteCoordinatedRunInput["context"]["answerLocalePolicy"];
  readonly capabilities: ExecuteCoordinatedRunInput["context"]["capabilities"];
  readonly runtimeEnvironmentRef?: string;
  readonly capabilityHandleRefs: readonly string[];
  readonly memoryLimit: number;
  readonly ownThreadOnly?: true;
}

interface FrozenRunInput {
  readonly version: "run-execution-input.v2";
  readonly startedAt: string;
  readonly deadlineAt: string;
  readonly source: RunExecutionSource;
  readonly policy: RunExecutionPolicy;
  readonly foldedPrompt?: {
    readonly ref: string;
    readonly dataClassification: RunExecutionSource["dataClassification"];
  };
  readonly memoryQueryText?: string;
}

export const PHONE_VOICE_SOURCE_ATTRIBUTE = 'source="phone-voice"';
export const OPTION_CHOICE_MESSAGE_PREFIX = "message:option:";

export function tappedOption(messageId: string): boolean {
  return messageId.startsWith(OPTION_CHOICE_MESSAGE_PREFIX);
}

export const VOICE_CALL_SOURCE_ATTRIBUTE = 'source="voice-call"';

export interface OwnerMessagePart {
  readonly id: string;
  readonly text: string;
  readonly viaPhoneVoice?: boolean;
  readonly chatApp?: string;
  readonly viaTalk?: boolean;
  readonly viaCall?: boolean;
  readonly notes?: CallOwnerNotes | null;
  readonly talkBefore?: readonly CallTalk[];
}

function enclosed(tag: string, attributes: string, text: string): string {
  return `<${tag}${attributes}>\n${text.replaceAll(`</${tag}>`, `‹/${tag}›`)}\n</${tag}>`;
}

function ownerMessageBlocks(message: OwnerMessagePart): string[] {
  const { id, text, viaPhoneVoice, chatApp, viaCall, notes, talkBefore } = message;
  const source = tappedOption(id)
    ? ' source="tapped-option"'
    : viaCall
      ? ` ${VOICE_CALL_SOURCE_ATTRIBUTE}`
      : viaPhoneVoice
        ? ` ${PHONE_VOICE_SOURCE_ATTRIBUTE}`
        : chatApp
          ? ` source="chat-app" app="${chatApp}"`
          : "";
  return [
    ...(talkBefore?.length
      ? [
          enclosed(
            "voice-chat",
            "",
            [
              CHAT_CALL_TALK_NOTE.text,
              ...talkBefore.map(
                (line) =>
                  `${line.role === "owner" ? "用户" : "你"}：${line.text.replace(/\s+/gu, " ").trim()}`,
              ),
            ].join("\n"),
          ),
        ]
      : []),
    enclosed("owner-message", ` id="${id}"${source}`, text),
    ...(notes?.alsoHeard ?? []).map((heard) => enclosed("also-heard", ` of="${id}"`, heard)),
    ...(notes?.frontClaimed
      ? [enclosed("said-in-call", ` after="${id}"`, notes.frontClaimed)]
      : []),
  ];
}

export function ownerMessagesPrompt(messages: readonly OwnerMessagePart[]): string {
  const blocks = messages.flatMap(ownerMessageBlocks);
  if (messages.some(({ viaCall }) => viaCall)) blocks.push(CHAT_OWNER_CALL_TURN.text);
  else if (messages.some(({ viaTalk }) => viaTalk)) blocks.push(CHAT_OWNER_SPOKEN_TURN.text);
  return blocks.join("\n\n");
}

const OWNER_MESSAGE_ID = /<owner-message id="([^"]+)"/gu;

export function ownerMessageIdsIn(messages: readonly unknown[]): ReadonlySet<string> {
  const ids = new Set<string>();
  const read = (text: unknown) => {
    if (typeof text !== "string") return;
    for (const [, id] of text.matchAll(OWNER_MESSAGE_ID)) if (id !== undefined) ids.add(id);
  };
  for (const message of messages) {
    const { role, content } = (message ?? {}) as { role?: unknown; content?: unknown };
    if (role !== "user" && role !== "custom") continue;
    if (Array.isArray(content))
      for (const part of content) read((part as { text?: unknown } | null)?.text);
    else read(content);
  }
  return ids;
}

const OPERATION_KEY = runArtifactKey("run-execution-input", "v1");

export interface RunExecutionInputServiceOptions {
  readonly roundMs: number;
  readonly runsUntilDone?: (source: RunExecutionSource) => Promise<boolean>;
  readonly source: RunExecutionSourcePort;
  readonly artifacts: RunPayloadArtifactPort;
  readonly payloads: Pick<PayloadStorePort, "get"> & Partial<Pick<PayloadStorePort, "put">>;
  readonly protector: PayloadProtectorPort;
  readonly folds?: Pick<ThreadRepositoryPort, "readFoldedOwnerMessages"> & CallSpeechReader;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly dispatch: Pick<RunDispatchPort, "assertHeld">;
  readonly policy: (source: RunExecutionSource) => Promise<RunExecutionPolicy>;
  readonly searchText?: (source: RunExecutionSource) => string | undefined;
}

function invalid(message: string): never {
  throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, message);
}

function assertPolicy(policy: RunExecutionPolicy): void {
  if (
    !policy ||
    !policy.modelRef ||
    !policy.systemInstructionRef ||
    !policy.policyVersion ||
    !Number.isSafeInteger(policy.memoryLimit) ||
    policy.memoryLimit < 1 ||
    policy.memoryLimit > 1000 ||
    !Array.isArray(policy.capabilityHandleRefs) ||
    policy.capabilityHandleRefs.some((ref) => typeof ref !== "string" || !ref) ||
    new Set(policy.capabilityHandleRefs).size !== policy.capabilityHandleRefs.length ||
    !Array.isArray(policy.policies) ||
    !Array.isArray(policy.capabilities) ||
    (policy.runtimeEnvironmentRef !== undefined &&
      (typeof policy.runtimeEnvironmentRef !== "string" || !policy.runtimeEnvironmentRef))
  ) {
    invalid("Run execution policy is invalid");
  }
}

export class RunExecutionInputService {
  readonly #options: RunExecutionInputServiceOptions;

  constructor(options: RunExecutionInputServiceOptions) {
    if (
      !Number.isSafeInteger(options.roundMs) ||
      options.roundMs < 1 ||
      options.roundMs > 86_400_000
    )
      invalid("Run round length must be between 1 and 86400000 milliseconds");
    this.#options = options;
  }

  async create(input: {
    readonly candidate: RunDispatchCandidate;
    readonly lease: RunExecutionLease;
  }): Promise<ExecuteCoordinatedRunInput> {
    const { candidate } = input;
    const lease = await this.#options.dispatch.assertHeld({
      runId: input.lease.runId,
      expectedLeaseRevision: input.lease.revision,
      executionLeaseId: input.lease.executionLeaseId,
    });
    if (
      candidate.ownerId !== lease.ownerId ||
      candidate.agentId !== lease.agentId ||
      candidate.runId !== lease.runId ||
      lease.releasedAt !== null
    ) {
      invalid("Run execution input requires the current scoped execution lease");
    }
    const source = await this.#options.source.read(candidate.runId);
    if (
      !source ||
      source.ownerId !== candidate.ownerId ||
      source.agentId !== candidate.agentId ||
      source.runId !== candidate.runId ||
      source.sessionId !== candidate.sessionId ||
      source.threadId !== candidate.threadId ||
      source.triggerId !== candidate.triggerId
    ) {
      invalid("Run execution source does not match the claimed candidate");
    }
    const frozen = await this.#freeze(source, candidate.action !== "deliver_completed");
    const { policy } = frozen;
    const promptRef = (frozen.foldedPrompt?.ref ?? source.payloadRef) as typeof source.payloadRef;
    const dataClassification = frozen.foldedPrompt?.dataClassification ?? source.dataClassification;
    const scope = {
      ownerId: source.ownerId,
      agentId: source.agentId,
      runId: source.runId,
      sessionId: source.sessionId,
      threadId: source.threadId,
    };
    const authority: AuthorityFence = {
      leaseId: lease.authorityLeaseId,
      fencingToken: lease.fencingToken,
    };
    const correlationId = `run:${source.runId}`;
    const transition = (phase: keyof RunCoordinatorCommands) => ({
      idempotencyKey: createIdempotencyKey(`run-execution:${source.runId}:${phase}`),
      commandFingerprint: threadCommandFingerprint({ runId: source.runId, phase, version: 1 }),
      payloadRef: promptRef,
    });
    const commands: RunCoordinatorCommands = {
      buildingContext: transition("buildingContext"),
      running: transition("running"),
      reconcilingExternalResult: transition("reconcilingExternalResult"),
      completed: transition("completed"),
      failed: transition("failed"),
      cancelled: transition("cancelled"),
    };
    return {
      ...scope,
      authority,
      executionLease: claimFromRunExecutionLease(lease),
      ...((await this.#options.runsUntilDone?.(source)) ? {} : { roundMs: this.#options.roundMs }),
      context: {
        ...scope,
        executionLease: claimFromRunExecutionLease(lease),
        trigger: {
          id: source.triggerId,
          sourceType: source.sourceType,
          payloadRef: promptRef,
          occurredAt: source.occurredAt,
        },
        threadMessages: [],
        sourceWatermark: null,
        policyVersion: policy.policyVersion,
        policies: policy.policies,
        ...(policy.answerLocalePolicy ? { answerLocalePolicy: policy.answerLocalePolicy } : {}),
        memoryQueryRef: promptRef,
        ...(frozen.memoryQueryText === undefined
          ? {}
          : { memoryQueryText: frozen.memoryQueryText }),
        memoryQueryTerms: [],
        memoryLimit: policy.memoryLimit,
        ...(policy.ownThreadOnly ? { ownThreadOnly: true as const } : {}),
        capabilities: policy.capabilities,
        ...(policy.runtimeEnvironmentRef
          ? { runtimeEnvironmentRef: policy.runtimeEnvironmentRef }
          : {}),
        correlationId,
        causationId: source.triggerId,
        parentEventId: null,
        actorId: "agent-service",
        dataClassification,
      },
      runtime: {
        ...scope,
        modelRef: policy.modelRef,
        ...(policy.thinkingLevel ? { thinkingLevel: policy.thinkingLevel } : {}),
        systemInstructionRef: policy.systemInstructionRef,
        capabilityHandleRefs: policy.capabilityHandleRefs,
        budget: {},
        correlationId,
        dataClassification,
      },
      workers: [],
      delegableCapabilityHandleRefs: policy.capabilityHandleRefs,
      delegableContextRefs: [],
      commands,
    };
  }

  async #freeze(source: RunExecutionSource, allowCreate = true): Promise<FrozenRunInput> {
    const key = { runId: source.runId, purpose: "context" as const, operationKey: OPERATION_KEY };
    const existing = await this.#options.artifacts.lookup(key);
    if (existing) {
      const payload = await this.#options.payloads.get(existing.payloadRef);
      if (!payload || payload.contentType !== "application/json")
        invalid("Run execution snapshot is unavailable");
      const plaintext = await this.#options.protector.unprotect({
        ownerId: source.ownerId,
        agentId: source.agentId,
        payload,
      });
      const frozen = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(plaintext),
      ) as FrozenRunInput;
      if (
        frozen.version !== "run-execution-input.v2" ||
        !Number.isFinite(Date.parse(frozen.startedAt)) ||
        !Number.isFinite(Date.parse(frozen.deadlineAt)) ||
        Date.parse(frozen.deadlineAt) <= Date.parse(frozen.startedAt) ||
        Date.parse(frozen.deadlineAt) - Date.parse(frozen.startedAt) > 86_400_000 ||
        threadCommandFingerprint(frozen.source) !== threadCommandFingerprint(source)
      ) {
        invalid("Run execution snapshot source changed");
      }
      assertPolicy(frozen.policy);
      return frozen;
    }
    if (!allowCreate) invalid("Completion recovery requires the original Run execution snapshot");
    const startedAt = this.#options.clock.now();
    if (!Number.isFinite(Date.parse(startedAt))) invalid("Run clock is invalid");
    const deadlineAt = new Date(Date.parse(startedAt) + this.#options.roundMs).toISOString();
    const policy = await this.#options.policy(source);
    assertPolicy(policy);
    const folded = await this.#foldedMessages(source);
    const memoryQueryText = folded?.ownerWords ?? this.#options.searchText?.(source);
    const frozen: FrozenRunInput = {
      version: "run-execution-input.v2",
      startedAt,
      deadlineAt,
      source,
      policy,
      ...(folded ? { foldedPrompt: folded.prompt } : {}),
      ...(memoryQueryText?.trim() ? { memoryQueryText } : {}),
    };
    const payload = await this.#options.protector.protect({
      ownerId: source.ownerId,
      agentId: source.agentId,
      ref: this.#options.ids.next("run-input"),
      dataClassification: folded?.prompt.dataClassification ?? source.dataClassification,
      contentType: "application/json",
      plaintext: new TextEncoder().encode(JSON.stringify(frozen)),
      createdAt: this.#options.clock.now(),
    });
    await this.#options.artifacts.commit({ ...key, payload });
    return this.#freeze(source);
  }

  async #whyAgain(
    { moved }: NonNullable<RunExecutionSource["retryOf"]>,
    read: (ref: string) => Promise<string>,
  ): Promise<string> {
    if (!moved) return CHAT_ROUND_TRIED_AGAIN.text;
    if (moved.to === "own" || moved.askedRef === null) return OWNER_WORDS_ON_THEIR_OWN.text;
    return renderPrompt(OWNER_WORDS_MOVED_HERE, { asked: await read(moved.askedRef) });
  }

  async #foldedMessages(source: RunExecutionSource): Promise<
    | {
        readonly prompt: NonNullable<FrozenRunInput["foldedPrompt"]>;
        readonly ownerWords: string;
      }
    | undefined
  > {
    const { folds, payloads, protector, clock } = this.#options;
    if (!folds || !payloads.put || source.sourceType !== "user_message" || !source.threadId)
      return undefined;
    const folded = await folds.readFoldedOwnerMessages({
      ownerId: source.ownerId,
      agentId: source.agentId,
      runId: source.runId,
    });
    const read = async (ref: string) => {
      const payload = await payloads.get(ref as never);
      if (!payload) invalid("Folded owner message is unavailable");
      return new TextDecoder("utf-8", { fatal: false }).decode(
        await protector.unprotect({ ownerId: source.ownerId, agentId: source.agentId, payload }),
      );
    };
    const askedId = source.retryOf?.messageId ?? source.sourceId;
    const calls = await readOwnerMessageCallParts({
      reader: folds,
      ownerId: source.ownerId,
      agentId: source.agentId,
      messageIds: [askedId, ...folded.map(({ messageId }) => messageId)],
      readText: read,
    });
    if (
      folded.length === 0 &&
      calls.size === 0 &&
      !source.viaPhoneVoice &&
      !source.viaTalk &&
      !source.viaCall &&
      !source.chatApp &&
      !source.retryOf &&
      !tappedOption(source.sourceId)
    )
      return undefined;
    const parts: OwnerMessagePart[] = [
      {
        id: askedId,
        text: await read(source.payloadRef),
        viaPhoneVoice: source.viaPhoneVoice === true,
        ...(source.chatApp ? { chatApp: source.chatApp } : {}),
        viaTalk: source.viaTalk === true,
        viaCall: source.viaCall === true,
        ...calls.get(askedId),
      },
    ];
    for (const message of folded)
      parts.push({
        id: message.messageId,
        text: await read(message.contentRef),
        viaPhoneVoice: message.viaPhoneVoice === true,
        ...(message.chatApp ? { chatApp: message.chatApp } : {}),
        viaTalk: message.viaTalk === true,
        viaCall: message.viaCall === true,
        ...calls.get(message.messageId),
      });
    const text = [
      ownerMessagesPrompt(parts),
      ...(source.retryOf ? [await this.#whyAgain(source.retryOf, read)] : []),
    ].join("\n\n");
    const dataClassification = highestClassification(source.dataClassification, [
      ...folded.map(({ dataClassification }) => dataClassification),
      ...[...calls.values()].flatMap(({ classifications }) => classifications),
    ]);
    const ref = `fold-prompt:${source.runId}`;
    if (!(await payloads.get(ref as never)))
      await payloads.put(
        await protector.protect({
          ownerId: source.ownerId,
          agentId: source.agentId,
          ref: ref as never,
          contentType: "text/plain",
          dataClassification,
          plaintext: new TextEncoder().encode(text),
          createdAt: clock.now(),
        }),
      );
    return {
      prompt: { ref, dataClassification },
      ownerWords: parts.map(({ text: words }) => words).join("\n\n"),
    };
  }
}
