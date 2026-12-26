import {
  classificationRank,
  type DataClassification,
  highestClassification,
  type MemoryProviderProjectionPort,
  type MemoryTimeScope,
  memoryOriginLabel,
  modelVisibleClassifications,
  nearDuplicateText,
  type OwnerTimeZoneReader,
  type ProductMemoryRecord,
  type ProductMemoryStatePort,
  type RuntimeRequest,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { isReferenceOrigin } from "@himawari-agent/gateway-contracts";
import { type MemoryEpisodeService, requestedTimeScope } from "@himawari-agent/memory-engine";
import {
  TOOL_RECALL,
  TOOL_RESULT_RECALL_EMPTY,
  TOOL_RESULT_RECALL_HISTORY,
  TOOL_RESULT_RECALL_REFERENCE,
} from "@himawari-agent/prompt-catalog";
import { carriesExternalContent } from "./context-external-content.js";

export const MEMORY_RECALL_CAPABILITY_REF = "memory.recall";
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const DEFAULT_LIMIT = 6;

export function memoryRecallDescriptor(): RuntimeToolDescriptor {
  return {
    name: "memory_search",
    capabilityRef: MEMORY_RECALL_CAPABILITY_REF,
    capabilityHandleRef: null,
    description: TOOL_RECALL.text,
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: 500 },
        from: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
        to: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
        includeHistory: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 10 },
      },
      required: ["query"],
      additionalProperties: false,
    },
  };
}

export interface ProductionMemoryRecallOptions {
  readonly ownerId: RuntimeRequest["ownerId"];
  readonly agentId: RuntimeRequest["agentId"];
  readonly provider: Pick<MemoryProviderProjectionPort, "search">;
  readonly state: Pick<ProductMemoryStatePort, "readMany" | "numbers">;
  readonly episodes?: Pick<MemoryEpisodeService, "search">;
  readonly readText: (memory: ProductMemoryRecord) => Promise<string | undefined>;
  readonly embedWithin: <T>(
    invocation: RuntimeToolInvocation,
    slot: string,
    operation: () => Promise<T>,
  ) => Promise<T>;
  readonly now: () => string;
  readonly timeZone: OwnerTimeZoneReader;
  readonly dedupeSameSource?: boolean;
}

function argumentsOf(args: RuntimeToolInvocation["arguments"]) {
  const query = typeof args["query"] === "string" ? args["query"].trim() : "";
  const from = args["from"];
  const to = args["to"];
  const limit = args["limit"] ?? DEFAULT_LIMIT;
  if (
    query.length === 0 ||
    query.length > 500 ||
    (from !== undefined && (typeof from !== "string" || !DATE.test(from))) ||
    (to !== undefined && (typeof to !== "string" || !DATE.test(to))) ||
    (args["includeHistory"] !== undefined && typeof args["includeHistory"] !== "boolean") ||
    typeof limit !== "number" ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 10 ||
    Object.keys(args).some(
      (name) => !["query", "from", "to", "includeHistory", "limit"].includes(name),
    )
  )
    throw new Error("MEMORY_RECALL_INPUT_INVALID");
  return {
    query,
    from: from as string | undefined,
    to: to as string | undefined,
    includeHistory: args["includeHistory"] === true,
    limit,
  };
}

export interface RecallResult {
  readonly output: Record<string, unknown>;
  readonly contentClassification: DataClassification;
  readonly memoryIds: readonly string[];
  readonly externalContent?: boolean;
}

export class ProductionMemoryRecall {
  readonly #options: ProductionMemoryRecallOptions;

  constructor(options: ProductionMemoryRecallOptions) {
    this.#options = options;
  }

  async recall(invocation: RuntimeToolInvocation): Promise<unknown> {
    return (await this.recallWithClassification(invocation)).output;
  }

  async recallWithClassification(invocation: RuntimeToolInvocation): Promise<RecallResult> {
    return this.#recall(invocation.arguments, invocation.dataClassification, (slot, operation) =>
      this.#options.embedWithin(invocation, slot, operation),
    );
  }

  recallOutsideRun(
    args: RuntimeToolInvocation["arguments"],
    within: <T>(slot: string, operation: () => Promise<T>) => Promise<T>,
    ceiling: DataClassification,
  ): Promise<RecallResult> {
    return this.#recall(args, "private", within, ceiling);
  }

  async #recall(
    args: RuntimeToolInvocation["arguments"],
    requestClassification: DataClassification,
    within: <T>(slot: string, operation: () => Promise<T>) => Promise<T>,
    ceiling?: DataClassification,
  ): Promise<RecallResult> {
    const input = argumentsOf(args);
    const timeZone = this.#options.timeZone.current();
    const now = this.#options.now();
    let scope: MemoryTimeScope;
    try {
      scope = requestedTimeScope(input, this.#options.timeZone);
    } catch (error) {
      if (error instanceof RangeError && error.message === "MEMORY_TIME_SCOPE_INVALID")
        throw new Error("MEMORY_RECALL_INPUT_INVALID");
      throw error;
    }
    const allowed = modelVisibleClassifications().filter(
      (classification) =>
        ceiling === undefined || classificationRank(classification) <= classificationRank(ceiling),
    );
    const shown: DataClassification[] = [];
    const shownIds: string[] = [];
    let externalContent = false;
    const referenceLimit = Math.floor(input.limit / 2);
    const [facts, referenceHits] = await Promise.all([
      within("memory-recall", () =>
        this.#options.provider.search({
          ownerId: this.#options.ownerId,
          agentId: this.#options.agentId,
          query: input.query,
          limit: input.limit * 3,
          scope,
          relevanceCutoff: true,
        }),
      ).then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      ),
      referenceLimit === 0
        ? Promise.resolve([])
        : within("memory-recall-reference", () =>
            this.#options.provider.search({
              ownerId: this.#options.ownerId,
              agentId: this.#options.agentId,
              query: input.query,
              limit: input.limit * 3,
              scope,
              relevanceCutoff: true,
              includeReference: true,
              referenceOnly: true,
            }),
          ).catch(() => []),
    ]);
    if (facts.status === "rejected") throw facts.reason;
    const hits = facts.value;
    const records = new Map(
      (
        await this.#options.state.readMany({
          ownerId: this.#options.ownerId,
          agentId: this.#options.agentId,
          memoryIds: [...hits, ...referenceHits].map(({ productMemoryId }) => productMemoryId),
        })
      ).map((record) => [record.id, record]),
    );
    type Shown = {
      readonly memory: ProductMemoryRecord;
      readonly text: string;
      readonly wanted: "fact" | "reference";
    };
    const dedupe = this.#options.dedupeSameSource !== false;
    const duplicateOf = (
      shownSoFar: readonly Shown[],
      memory: ProductMemoryRecord,
      text: string,
    ) =>
      dedupe
        ? shownSoFar.find(
            (earlier) =>
              earlier.memory.sourceRefs.some((source) => memory.sourceRefs.includes(source)) &&
              nearDuplicateText(earlier.text, text),
          )
        : undefined;
    const eligible = async (
      hit: (typeof hits)[number],
      wanted: "fact" | "reference",
    ): Promise<Shown | undefined> => {
      const memory = records.get(hit.productMemoryId);
      if (
        !memory ||
        memory.status !== "active" ||
        memory.providerRecordId !== hit.providerRecordId ||
        !allowed.includes(memory.dataClassification) ||
        isReferenceOrigin(memory.attributes?.origin ?? "unchecked") !== (wanted === "reference")
      )
        return undefined;
      const text = await this.#options.readText(memory).catch(() => undefined);
      return text ? { memory, text, wanted } : undefined;
    };
    const referenceKept: Shown[] = [];
    let nextReference = 0;
    const fillReference = async (): Promise<void> => {
      while (
        nextReference < referenceHits.length &&
        referenceKept.length < referenceLimit &&
        referenceKept.length + factsKept.length < input.limit
      ) {
        const hit = referenceHits[nextReference] as (typeof referenceHits)[number];
        nextReference += 1;
        const shownHit = await eligible(hit, "reference");
        if (
          shownHit &&
          !duplicateOf(referenceKept, shownHit.memory, shownHit.text) &&
          !duplicateOf(factsKept, shownHit.memory, shownHit.text)
        )
          referenceKept.push(shownHit);
      }
    };
    const factsKept: Shown[] = [];
    await fillReference();
    let replaced = false;
    for (const hit of hits) {
      const room = input.limit - referenceKept.length - factsKept.length;
      if (room <= 0 && (!dedupe || referenceKept.length === 0)) break;
      const shownHit = await eligible(hit, "fact");
      if (!shownHit || duplicateOf(factsKept, shownHit.memory, shownHit.text)) continue;
      const twin = duplicateOf(referenceKept, shownHit.memory, shownHit.text);
      if (twin) {
        referenceKept.splice(referenceKept.indexOf(twin), 1);
        replaced = true;
      } else if (room <= 0) continue;
      factsKept.push(shownHit);
    }
    if (replaced) await fillReference();
    const numbers = new Map(
      (
        await this.#options.state.numbers({
          ownerId: this.#options.ownerId,
          agentId: this.#options.agentId,
          memoryIds: [...factsKept, ...referenceKept].map(({ memory }) => memory.id),
        })
      ).map(({ memoryId, number }) => [memoryId as string, number]),
    );
    const present = ({ memory, text, wanted }: Shown): Record<string, unknown> => {
      shown.push(memory.dataClassification);
      shownIds.push(memory.id);
      if (carriesExternalContent(memory)) externalContent = true;
      const attributes = memory.attributes;
      const validTo = attributes?.validTo ?? null;
      return {
        number: numbers.get(memory.id) ?? null,
        text,
        source: memoryOriginLabel(attributes?.origin ?? "unchecked"),
        ...(wanted === "reference" ? { reference: true } : {}),
        current: validTo === null || validTo > now,
        ...(attributes?.supersededBy ? { correctedLater: true } : {}),
        recordedAt: memory.recordedAt ?? memory.updatedAt,
        validFrom: attributes?.validFrom ?? null,
        validTo,
      };
    };
    const factMemories = factsKept.map(present);
    const referenceMemories = referenceKept.map(present);
    const memories = [...factMemories, ...referenceMemories];
    const referenceCount = referenceMemories.length;
    const episodes = this.#options.episodes
      ? await within("memory-recall-episodes", () =>
          (this.#options.episodes as Pick<MemoryEpisodeService, "search">).search({
            ownerId: this.#options.ownerId,
            agentId: this.#options.agentId,
            query: input.query,
            scope,
            allowedClassifications: allowed,
            limit: Math.min(5, input.limit),
          }),
        )
      : [];
    const contentClassification = highestClassification(requestClassification, [
      ...shown,
      ...episodes.map(({ episode }) => episode.dataClassification),
    ]);
    const output = {
      query: input.query,
      window: scope.from || scope.to ? { from: scope.from, to: scope.to, timeZone } : null,
      memories,
      conversations: episodes.map(({ episode, text }) => ({
        day: episode.day,
        source: episode.source,
        summary: text,
      })),
      note:
        memories.length === 0 && episodes.length === 0
          ? TOOL_RESULT_RECALL_EMPTY.text
          : TOOL_RESULT_RECALL_HISTORY.text,
      ...(referenceCount > 0 ? { referenceNote: TOOL_RESULT_RECALL_REFERENCE.text } : {}),
    };
    return {
      output,
      contentClassification,
      memoryIds: shownIds,
      externalContent,
    };
  }
}
