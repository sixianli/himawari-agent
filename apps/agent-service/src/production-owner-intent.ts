import type {
  AuditLedgerPort,
  AuthorityFence,
  ClockPort,
  JudgmentPort,
  PayloadProtectorPort,
  PayloadStorePort,
  ProductConfiguration,
  RunExecutionSource,
  RunExecutionSourcePort,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import {
  isModelVisible,
  OutboundContentJudgment,
  OwnerIntentJudgment,
  SubmissionJudgment,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import type { BrowserSubmissionCheck } from "./browser-submission.js";
import {
  OutboundContentGate,
  type OutboundContentGateOptions,
  type OutboundContext,
} from "./outbound-content-gate.js";
import { OwnerIntentGate } from "./owner-intent-gate.js";
import { looksLikeCredential } from "./production-memory-classification.js";

const RECENT_OWNER_MESSAGES = 6;
const MAXIMUM_WORDS_CHARACTERS = 2000;
const WINDOW_MESSAGES = 30;
const MAXIMUM_WORDS_BYTES = 20_000;

export interface ProductionOwnerIntentOptions {
  readonly configuration: ProductConfiguration;
  readonly judge: JudgmentPort | undefined;
  readonly now: () => string;
  readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
  readonly audit: AuditLedgerPort;
  readonly authority: () => AuthorityFence;
  readonly clock: ClockPort;
  readonly threads: Pick<
    ThreadRepositoryPort,
    "listMessages" | "readCommittedMessagesByIds" | "readRunOwnerMessages"
  >;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
}

export interface OwnerWordsDependencies {
  readonly ownerId: ProductConfiguration["ownerId"];
  readonly agentId: ProductConfiguration["agentId"];
  readonly threads: Pick<
    ThreadRepositoryPort,
    "listMessages" | "readCommittedMessagesByIds" | "readRunOwnerMessages"
  >;
  readonly readText: (ref: string) => Promise<string | undefined>;
}

const sendable = (classification: string) => isModelVisible(classification);

function wireBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text), "utf8") - 2;
}

function withinBytes(text: string, limit: number): string {
  let bytes = 0;
  let kept = "";
  for (const character of text) {
    bytes += wireBytes(character);
    if (bytes > limit) break;
    kept += character;
  }
  return kept;
}

type StartingMessage = Awaited<
  ReturnType<OwnerWordsDependencies["threads"]["readCommittedMessagesByIds"]>
>[number];

async function startingMessage(
  { ownerId, agentId, threads }: OwnerWordsDependencies,
  source: RunExecutionSource,
): Promise<StartingMessage | undefined> {
  if (source.sourceType !== "user_message" || !source.threadId || source.chatApp) return undefined;
  const [current] = await threads.readCommittedMessagesByIds({
    ownerId,
    agentId,
    threadId: source.threadId,
    messageIds: [source.sourceId as never],
  });
  return current?.role === "owner" && current.contentRef === source.payloadRef
    ? current
    : undefined;
}

export async function collectOwnerWords(
  dependencies: OwnerWordsDependencies,
  source: RunExecutionSource,
): Promise<readonly string[]> {
  const current = await startingMessage(dependencies, source);
  return ownerWordsUpTo(dependencies, source, current, 0);
}

export async function readOutboundContext(
  dependencies: OwnerWordsDependencies,
  source: RunExecutionSource,
): Promise<OutboundContext> {
  const current = await startingMessage(dependencies, source);
  const assigned = current
    ? current.internal === true && !source.retryOf
    : source.sourceType === "schedule";
  const task = assigned
    ? (await dependencies.readText(source.payloadRef).catch(() => undefined))?.trim()
    : undefined;
  return {
    ownerWords: await ownerWordsUpTo(dependencies, source, current, current?.sequence ?? 0),
    task: task ? withinBytes(task.slice(0, MAXIMUM_WORDS_CHARACTERS), MAXIMUM_WORDS_BYTES) : null,
  };
}

async function ownerWordsUpTo(
  dependencies: OwnerWordsDependencies,
  source: RunExecutionSource,
  current: StartingMessage | undefined,
  assignedAt: number,
): Promise<readonly string[]> {
  const { ownerId, agentId, threads, readText } = dependencies;
  const { threadId } = source;
  if (!threadId || (source.sourceType === "user_message" && !current)) return [];
  const said = (
    await threads.readRunOwnerMessages({ ownerId, agentId, runId: source.runId })
  ).filter(({ came }) => came !== "asked" || current !== undefined);
  if (said.length === 0 && assignedAt === 0) return [];
  const heard = await threads.readCommittedMessagesByIds({
    ownerId,
    agentId,
    threadId,
    messageIds: said.map(({ messageId }) => messageId),
  });
  const passedOn = new Set<string>(
    said.flatMap(({ messageId, came }) => (came === "passed_on" ? [messageId] : [])),
  );
  const lastSequence = Math.max(
    assignedAt,
    ...heard.filter(({ id }) => !passedOn.has(id)).map(({ sequence }) => sequence),
  );
  const window = await threads.listMessages(
    ownerId,
    agentId,
    threadId,
    Math.max(0, lastSequence - WINDOW_MESSAGES - said.length),
    WINDOW_MESSAGES + said.length + 1,
  );
  const messages = [
    ...window.filter(({ sequence }) => sequence <= lastSequence),
    ...heard.filter(({ id }) => passedOn.has(id)),
  ]
    .filter(
      (message) =>
        message.role === "owner" &&
        message.status === "committed" &&
        message.fromChatApp === undefined &&
        sendable(message.dataClassification),
    )
    .toSorted((left, right) => left.sequence - right.sequence)
    .slice(-RECENT_OWNER_MESSAGES);
  const words: string[] = [];
  let remainingBytes = MAXIMUM_WORDS_BYTES;
  for (const message of messages.toReversed()) {
    if (remainingBytes <= 0) break;
    const text = (await readText(message.contentRef).catch(() => undefined))?.trim();
    if (!text || looksLikeCredential(text)) continue;
    const kept = withinBytes(text.slice(0, MAXIMUM_WORDS_CHARACTERS), remainingBytes);
    remainingBytes -= wireBytes(kept);
    words.unshift(kept);
  }
  return words;
}

function ownerWordsDependencies(
  options: Pick<
    ProductionOwnerIntentOptions,
    "configuration" | "threads" | "payloads" | "protector"
  >,
): OwnerWordsDependencies {
  const { ownerId, agentId } = options.configuration;
  return {
    ownerId,
    agentId,
    threads: options.threads,
    readText: async (ref) => {
      const payload = await options.payloads.get(ref);
      if (!payload || payload.contentType !== "text/plain") return undefined;
      return new TextDecoder("utf-8", { fatal: true }).decode(
        await options.protector.unprotect({ ownerId, agentId, payload }),
      );
    },
  };
}

export function productionOutboundContentGate(
  options: Omit<ProductionOwnerIntentOptions, "state" | "audit" | "authority" | "clock" | "now"> & {
    readonly source: RunExecutionSourcePort;
    readonly readLocale: OutboundContentGateOptions["readLocale"];
  },
): OutboundContentGate {
  const { judge } = options;
  const settings = judge?.settings("outboundContent");
  const words = ownerWordsDependencies(options);
  return new OutboundContentGate({
    ...(judge && settings
      ? {
          judge: {
            check: new OutboundContentJudgment(judge),
            minConfidence: settings.minConfidence,
          },
        }
      : {}),
    context: async (runId) => {
      const source = await options.source.read(runId);
      return source ? readOutboundContext(words, source) : { ownerWords: [], task: null };
    },
    readLocale: options.readLocale,
  });
}

export function productionSubmissionCheck(
  judge: JudgmentPort | undefined,
): BrowserSubmissionCheck | undefined {
  const settings = judge?.settings("browserSubmission");
  if (!judge || !settings) return undefined;
  return { check: new SubmissionJudgment(judge), minConfidence: settings.minConfidence };
}

export function productionOwnerIntentGate(
  options: ProductionOwnerIntentOptions,
): OwnerIntentGate | undefined {
  const { configuration, judge } = options;
  const intent = judge?.settings("ownerIntent");
  const effect = judge?.settings("outsideEffect");
  if (!judge || !intent || !effect) return undefined;
  const words = ownerWordsDependencies(options);
  return new OwnerIntentGate({
    configuration,
    settings: {
      modelRef: intent.modelRef,
      minConfidence: intent.minConfidence,
      outsideEffectMinConfidence: effect.minConfidence,
    },
    check: new OwnerIntentJudgment(judge),
    now: options.now,
    ownerWords: (source) => collectOwnerWords(words, source),
    state: options.state,
    audit: options.audit,
    authority: options.authority,
    clock: options.clock,
  });
}
