import type {
  AuditLedgerPort,
  AuthorityFence,
  ClockPort,
  OwnerIntentCheckConfiguration,
  PayloadProtectorPort,
  PayloadStorePort,
  ProductConfiguration,
  RunExecutionSource,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import { isModelVisible } from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  type DecisionGatewayOptions,
  type HostProviderSecretSource,
  OwnerIntentDecision,
} from "@himawari-agent/platform-node";
import { OwnerIntentGate } from "./owner-intent-gate.js";
import { looksLikeCredential } from "./production-memory-classification.js";
import { resolveConfiguredSecretRequirement } from "./production-model-composition.js";

const RECENT_OWNER_MESSAGES = 6;
const MAXIMUM_WORDS_CHARACTERS = 2000;
const WINDOW_MESSAGES = 30;
const MAXIMUM_WORDS_BYTES = 20_000;

export interface ProductionOwnerIntentOptions {
  readonly configuration: ProductConfiguration;
  readonly secretSource: HostProviderSecretSource;
  readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
  readonly audit: AuditLedgerPort;
  readonly authority: () => AuthorityFence;
  readonly clock: ClockPort;
  readonly threads: Pick<ThreadRepositoryPort, "listMessages" | "readCommittedMessagesByIds"> &
    Partial<Pick<ThreadRepositoryPort, "readFoldedOwnerMessages">>;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
  readonly fetch?: typeof globalThis.fetch;
  readonly baseUrl?: string;
}

export interface OwnerWordsDependencies {
  readonly ownerId: ProductConfiguration["ownerId"];
  readonly agentId: ProductConfiguration["agentId"];
  readonly threads: Pick<ThreadRepositoryPort, "listMessages" | "readCommittedMessagesByIds"> &
    Partial<Pick<ThreadRepositoryPort, "readFoldedOwnerMessages">>;
  readonly readText: (ref: string) => Promise<string | undefined>;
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
  if (source.sourceType !== "user_message" || !source.threadId) return undefined;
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
  return current && current.internal !== true ? ownerWordsUpTo(dependencies, source, current) : [];
}

async function ownerWordsUpTo(
  dependencies: OwnerWordsDependencies,
  source: RunExecutionSource,
  current: StartingMessage,
): Promise<readonly string[]> {
  const { ownerId, agentId, threads, readText } = dependencies;
  const { threadId } = current;
  const foldedIds = (
    (await threads.readFoldedOwnerMessages?.({ ownerId, agentId, runId: source.runId })) ?? []
  ).map(({ messageId }) => messageId);
  const folded =
    foldedIds.length === 0
      ? []
      : await threads.readCommittedMessagesByIds({
          ownerId,
          agentId,
          threadId,
          messageIds: foldedIds,
        });
  const lastSequence = Math.max(current.sequence, ...folded.map(({ sequence }) => sequence));
  const window = await threads.listMessages(
    ownerId,
    agentId,
    threadId,
    Math.max(0, lastSequence - WINDOW_MESSAGES - folded.length),
    WINDOW_MESSAGES + folded.length + 1,
  );
  const messages = window
    .filter(
      (message) =>
        message.role === "owner" &&
        message.status === "committed" &&
        message.sequence <= lastSequence &&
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

export function ownerWordsDependencies(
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

export function configuredDecision(
  options: Pick<
    ProductionOwnerIntentOptions,
    "configuration" | "secretSource" | "fetch" | "baseUrl"
  >,
):
  | { readonly settings: OwnerIntentCheckConfiguration; readonly decision: DecisionGatewayOptions }
  | undefined {
  const { configuration } = options;
  const settings = configuration.runPolicy?.ownerIntentCheck;
  if (!settings?.enabled) return undefined;
  const secret = resolveConfiguredSecretRequirement(configuration, settings.secretRef);
  if (!secret) throw new Error("OWNER_INTENT_SECRET_REQUIRED");
  if (!options.secretSource.productionSuitable)
    throw new TypeError("OWNER_INTENT_UNSAFE_SECRET_SOURCE");
  const baseUrl = options.baseUrl ?? settings.baseUrl;
  let apiKey: Promise<string> | undefined;
  return {
    settings,
    decision: {
      model: settings.model,
      apiKey: () => {
        apiKey ??= options.secretSource.resolve(secret.secretRef, secret.secretVersion).then(
          (value) => {
            if (value.trim().length === 0) throw new Error("OWNER_INTENT_SECRET_EMPTY");
            return value;
          },
          (error: unknown) => {
            apiKey = undefined;
            throw error;
          },
        );
        return apiKey;
      },
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(baseUrl ? { baseUrl } : {}),
    },
  };
}

export function productionOwnerIntentGate(
  options: ProductionOwnerIntentOptions,
): OwnerIntentGate | undefined {
  const { configuration } = options;
  const judge = configuredDecision(options);
  if (!judge) return undefined;
  const words = ownerWordsDependencies(options);
  return new OwnerIntentGate({
    configuration,
    settings: judge.settings,
    check: new OwnerIntentDecision(judge.decision),
    ownerWords: (source) => collectOwnerWords(words, source),
    state: options.state,
    audit: options.audit,
    authority: options.authority,
    clock: options.clock,
  });
}
