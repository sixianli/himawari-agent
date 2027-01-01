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
  ATTACHMENT_CONTENT_TYPE,
  expandAttachmentTags,
  isModelVisible,
  OutboundContentJudgment,
  OwnerIntentJudgment,
  PurchaseJudgment,
  type SubmissionCheckAnswer,
  SubmissionJudgment,
  TaskBriefJudgment,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import type { BrowserPurchaseCheck } from "./browser-payment.js";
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
  readonly readFile?: (ref: string) => Promise<string | undefined>;
}

const sendable = (classification: string) => isModelVisible(classification);

function wireBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text), "utf8") - 2;
}

export function withinBytes(text: string, limit: number): string {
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

export async function startingMessage(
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
  return wordsForJudge(await ownerMessagesUpTo(dependencies, source, current, 0)).words;
}

export async function readRunRequest(
  { ownerId, agentId, threads, readText }: OwnerWordsDependencies,
  { runId, threadId }: Pick<RunExecutionSource, "runId" | "threadId">,
): Promise<readonly string[]> {
  if (!threadId) return [];
  const said = await threads.readRunOwnerMessages({ ownerId, agentId, runId });
  const messages = await threads.readCommittedMessagesByIds({
    ownerId,
    agentId,
    threadId,
    messageIds: said.map(({ messageId }) => messageId),
  });
  const words = await Promise.all(
    messages
      .filter(({ role, dataClassification }) => role === "owner" && sendable(dataClassification))
      .toSorted((left, right) => left.sequence - right.sequence)
      .map(async ({ contentRef }) => (await readText(contentRef))?.trim() ?? ""),
  );
  return words.filter((word) => word !== "" && !looksLikeCredential(word));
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
  const messages = await ownerMessagesUpTo(dependencies, source, current, current?.sequence ?? 0);
  const readFile = async (ref: string) =>
    (await dependencies.readFile?.(ref).catch(() => undefined)) ?? null;
  const given = await Promise.all(
    messages.map(async ({ text }) => (await expandAttachmentTags(text, readFile)).text),
  );
  return {
    ownerWords: wordsForJudge(messages).words,
    given,
    task: task ? withinBytes(task.slice(0, MAXIMUM_WORDS_CHARACTERS), MAXIMUM_WORDS_BYTES) : null,
  };
}

export interface OwnerWordsUpToNow {
  readonly words: readonly string[];
  readonly newestIncluded: boolean;
}

const NOTHING_SAID: OwnerWordsUpToNow = Object.freeze({ words: [], newestIncluded: false });

export async function collectOwnerWordsUpToNow(
  dependencies: OwnerWordsDependencies,
  source: RunExecutionSource,
): Promise<OwnerWordsUpToNow> {
  const current = await startingMessage(dependencies, source);
  return current && current.internal !== true
    ? wordsForJudge(await ownerMessagesUpTo(dependencies, source, current, 0))
    : NOTHING_SAID;
}

interface SaidMessage {
  readonly text: string;
  readonly newest: boolean;
}

async function ownerMessagesUpTo(
  dependencies: OwnerWordsDependencies,
  source: RunExecutionSource,
  current: StartingMessage | undefined,
  assignedAt: number,
): Promise<readonly SaidMessage[]> {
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
  const readable = await Promise.all(
    messages.map(async ({ contentRef, sequence }) => ({
      text: (await readText(contentRef).catch(() => undefined))?.trim() ?? "",
      newest: sequence === lastSequence,
    })),
  );
  return readable.filter(({ text }) => text !== "" && !looksLikeCredential(text));
}

function wordsForJudge(messages: readonly SaidMessage[]): OwnerWordsUpToNow {
  const words: string[] = [];
  let newestIncluded = false;
  let remainingBytes = MAXIMUM_WORDS_BYTES;
  for (const { text, newest } of messages.toReversed()) {
    if (remainingBytes <= 0) break;
    const kept = withinBytes(text.slice(0, MAXIMUM_WORDS_CHARACTERS), remainingBytes);
    remainingBytes -= wireBytes(kept);
    words.unshift(kept);
    newestIncluded ||= newest;
  }
  return { words, newestIncluded };
}

export type OwnerWordsSources = Pick<
  ProductionOwnerIntentOptions,
  "configuration" | "threads" | "payloads" | "protector"
>;

export function ownerWordsDependencies(options: OwnerWordsSources): OwnerWordsDependencies {
  const { ownerId, agentId } = options.configuration;
  const readAs = (contentType: string) => async (ref: string) => {
    const payload = await options.payloads.get(ref);
    if (!payload || payload.contentType !== contentType) return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await options.protector.unprotect({ ownerId, agentId, payload }),
    );
  };
  return {
    ownerId,
    agentId,
    threads: options.threads,
    readText: readAs("text/plain"),
    readFile: readAs(ATTACHMENT_CONTENT_TYPE),
  };
}

export function productionOutboundContentGate(
  options: Omit<ProductionOwnerIntentOptions, "state" | "audit" | "authority" | "clock" | "now"> & {
    readonly source: RunExecutionSourcePort;
    readonly readLocale: OutboundContentGateOptions["readLocale"];
  },
): OutboundContentGate {
  const { judge } = options;
  const web = judge?.settings("outboundContent");
  const brief = judge?.settings("taskBrief");
  const words = ownerWordsDependencies(options);
  return new OutboundContentGate({
    ...(judge && web
      ? {
          judge: {
            check: new OutboundContentJudgment(judge),
            minConfidence: web.minConfidence,
          },
        }
      : {}),
    ...(judge && brief
      ? {
          briefJudge: {
            check: new TaskBriefJudgment(judge),
            minConfidence: brief.minConfidence,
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
  onAnswer: (answer: SubmissionCheckAnswer) => void,
): BrowserSubmissionCheck | undefined {
  const settings = judge?.settings("browserSubmission");
  if (!judge || !settings) return undefined;
  const submission = new SubmissionJudgment(judge);
  return {
    check: {
      check: async (request, signal) => {
        const answer = await submission.check(request, signal);
        onAnswer(answer);
        return answer;
      },
    },
    minConfidence: settings.minConfidence,
  };
}

export function productionPurchaseCheck(
  judge: JudgmentPort | undefined,
): BrowserPurchaseCheck | undefined {
  const settings = judge?.settings("purchase");
  if (!judge || !settings) return undefined;
  return { check: new PurchaseJudgment(judge), minConfidence: settings.minConfidence };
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
