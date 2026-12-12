import {
  type ClockPort,
  type DataClassification,
  enforceableOwnerRule,
  highestClassification,
  isModelVisible,
  MEMORY_CHANGE_BATCH_MAX_ATTEMPTS,
  MEMORY_DERIVATION_MAX_BASIS,
  type MemoryBookStorePort,
  type MemoryCascadeRequest,
  type MemoryChangeBatch,
  type MemoryChangeBatchStorePort,
  type MemoryChangeFlag,
  type OwnerRuleParameters,
  type OwnerRuleStorePort,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProductMemoryRecord,
  type ProductMemoryStatePort,
  parseOwnerRuleParameters,
  RuleTypeError,
  type RuntimeRequest,
  ruleChangeNeedsOwner,
} from "@himawari-agent/application";
import {
  MEMORY_CASCADE,
  MEMORY_CASCADE_IMPORTED,
  MEMORY_CASCADE_NOW,
  MEMORY_CASCADE_RULES,
  RULE_REVIEW_INSTRUCTIONS_HEADER,
  renderPrompt,
  TOOL_RULE_SET,
  TRUSTED_PROMPT_TEXTS,
} from "@himawari-agent/prompt-catalog";
import {
  type EgressPlaceholderKind,
  placeholderTable,
  restorePlaceholders,
} from "@himawari-agent/sensitive-capture";
import {
  captureErrorCode,
  type MemoryCaptureCall,
  MemoryModelNotChargedError,
} from "./production-memory-candidates.js";
import type { ProductionMemoryWriter } from "./production-memory-write.js";

type MemoryId = ProductMemoryRecord["id"];

export const CASCADE_KIND = "cascade" as const;

const REFUSED_RETRY_INTERVAL_MS = 10 * 60_000;

export interface CascadeSettings {
  readonly enabled: boolean;
  readonly maximumDepth: number;
  readonly maximumDerived: number;
  readonly maximumRelated: number;
  readonly requestsPerPass: number;
  readonly maximumOutputTokens: number;
  readonly requestTimeoutMs: number;
}

export const DEFAULT_CASCADE_SETTINGS: CascadeSettings = Object.freeze({
  enabled: true,
  maximumDepth: 4,
  maximumDerived: 30,
  maximumRelated: 10,
  requestsPerPass: 5,
  maximumOutputTokens: 8192,
  requestTimeoutMs: 300_000,
});

export interface CascadeMemory {
  readonly number: number;
  readonly text: string;
}

export interface CascadeDerivedMemory extends CascadeMemory {
  readonly from: number;
}

export interface CascadeChanged {
  readonly number: number;
  readonly before: string | null;
  readonly after: string | null;
}

export interface CascadeRule {
  readonly id: string;
  readonly summary: string;
  readonly type: string;
  readonly params: unknown;
}

export function cascadePrompt(input: {
  readonly changed: CascadeChanged;
  readonly derived: readonly CascadeDerivedMemory[];
  readonly related: readonly CascadeMemory[];
  readonly rules?: readonly CascadeRule[];
  readonly now: string;
  readonly timeZone: string;
}): string {
  const rules = input.rules ?? [];
  return [
    MEMORY_CASCADE.text,
    ...(input.changed.before === null ? [MEMORY_CASCADE_IMPORTED.text] : []),
    ...(rules.length > 0
      ? [MEMORY_CASCADE_RULES.text, RULE_REVIEW_INSTRUCTIONS_HEADER.text, TOOL_RULE_SET.text]
      : []),
    JSON.stringify({
      changed: input.changed,
      derived: input.derived,
      related: input.related,
      ...(rules.length > 0 ? { rules } : {}),
    }),
    renderPrompt(MEMORY_CASCADE_NOW, { now: input.now, timeZone: input.timeZone }),
  ].join("\n");
}

export type CascadeChange =
  | { readonly action: "update"; readonly number: number; readonly text: string }
  | { readonly action: MemoryChangeFlag; readonly number: number };

export type CascadeRuleChange =
  | { readonly action: "update"; readonly rule: string; readonly proposal: unknown }
  | { readonly action: "unsure"; readonly rule: string };

export interface ParsedCascade {
  readonly changes: readonly CascadeChange[];
  readonly rules: readonly CascadeRuleChange[];
  readonly invalid: number;
}

function jsonObject(output: string): unknown {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(output.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

function restoreStrings(value: unknown, restore: (text: string) => string): unknown {
  if (typeof value === "string") return restore(value);
  if (Array.isArray(value)) return value.map((item) => restoreStrings(item, restore));
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, restoreStrings(item, restore)]),
    );
  return value;
}

export function parseCascade(input: {
  readonly output: string;
  readonly derived: ReadonlySet<number>;
  readonly related: ReadonlySet<number>;
  readonly rules?: ReadonlySet<string>;
  readonly restore?: (text: string) => string;
}): ParsedCascade {
  const restore = input.restore ?? ((text: string) => text);
  const parsed = jsonObject(input.output) as { changes?: unknown } | undefined;
  if (!parsed || !Array.isArray(parsed.changes)) throw new Error("MEMORY_CASCADE_RESPONSE_INVALID");
  const changes: CascadeChange[] = [];
  const rules: CascadeRuleChange[] = [];
  const touched = new Set<number>();
  const touchedRules = new Set<string>();
  let invalid = 0;
  for (const raw of parsed.changes) {
    const change = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const rule = change["rule"];
    if (rule !== undefined) {
      const action = change["action"];
      if (typeof rule !== "string" || !input.rules?.has(rule) || touchedRules.has(rule)) {
        invalid += 1;
        continue;
      }
      if (action === "update") {
        touchedRules.add(rule);
        rules.push({
          action,
          rule,
          proposal: restoreStrings(
            { type: change["type"], params: change["params"], summary: change["summary"] },
            restore,
          ),
        });
        continue;
      }
      if (action === "unsure") {
        touchedRules.add(rule);
        rules.push({ action, rule });
        continue;
      }
      invalid += 1;
      continue;
    }
    const number = change["number"];
    const action = change["action"];
    const derived = typeof number === "number" && input.derived.has(number);
    const related = typeof number === "number" && input.related.has(number);
    if (typeof number !== "number" || (!derived && !related) || touched.has(number)) {
      invalid += 1;
      continue;
    }
    if (action === "update") {
      const text = typeof change["text"] === "string" ? change["text"].trim() : "";
      if (text.length === 0) {
        invalid += 1;
        continue;
      }
      touched.add(number);
      changes.push({ action, number, text: restore(text) });
      continue;
    }
    if ((action === "stale" && derived) || (action === "unsure" && related)) {
      touched.add(number);
      changes.push({ action, number });
      continue;
    }
    invalid += 1;
  }
  return { changes, rules, invalid };
}

export interface CascadeResult {
  readonly batchId: string;
  readonly updated: number;
  readonly stale: number;
  readonly unsure: number;
  readonly rulesUpdated: number;
  readonly rulesSuspended: number;
  readonly rulesUnsure: number;
  readonly skipped: Readonly<Record<string, number>>;
}

export interface ProductionMemoryCascadeOptions {
  readonly settings: () => CascadeSettings;
  readonly store: MemoryChangeBatchStorePort;
  readonly state: Pick<
    ProductMemoryStatePort,
    "read" | "numbers" | "byNumber" | "downstreamOf" | "upstreamOf"
  >;
  readonly writer: Pick<ProductionMemoryWriter, "update">;
  readonly rules?: Pick<OwnerRuleStorePort, "list">;
  readonly search: (
    request: RuntimeRequest,
    query: string,
    limit: number,
  ) => Promise<readonly { readonly productMemoryId: MemoryId }[]>;
  readonly book: Pick<MemoryBookStorePort, "readSettings">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly timeZone?: string;
  readonly assertActive: () => Promise<void>;
  readonly externalTag: () => Promise<(kind: EgressPlaceholderKind, value: string) => string>;
  readonly generate: (
    request: RuntimeRequest,
    prompt: string,
    onAdmitted: () => void,
    call: MemoryCaptureCall,
  ) => Promise<string>;
  readonly onResult?: (result: CascadeResult) => void;
  readonly onFailure: (error: unknown) => void;
}

interface Candidate {
  readonly record: ProductMemoryRecord;
  readonly number: number;
  readonly text: string;
}

interface DerivedCandidate extends Candidate {
  readonly depth: number;
  readonly via: MemoryId;
  readonly viaNumber: number;
}

interface RuleCandidate {
  readonly key: string;
  readonly ruleId: string;
  readonly revision: number;
  readonly current: OwnerRuleParameters;
}

interface CascadePlan {
  readonly request: RuntimeRequest;
  readonly changed: ProductMemoryRecord;
  readonly changedNumber: number;
  readonly trashed: boolean;
  readonly imported: boolean;
  readonly derived: readonly DerivedCandidate[];
  readonly related: readonly Candidate[];
  readonly rules: readonly RuleCandidate[];
  readonly prompt: string;
}

function sameParameters(left: OwnerRuleParameters, right: OwnerRuleParameters): boolean {
  return (
    left.type === right.type &&
    JSON.stringify(left.params) === JSON.stringify(right.params) &&
    left.summary === right.summary
  );
}

function oneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

export class ProductionMemoryCascade {
  readonly #options: ProductionMemoryCascadeOptions;
  #pending: Promise<void> | undefined;
  #refusedAt = Number.NEGATIVE_INFINITY;
  #stopping = false;

  constructor(options: ProductionMemoryCascadeOptions) {
    this.#options = options;
  }

  start(request: RuntimeRequest): Promise<void> {
    if (
      this.#stopping ||
      !this.#options.settings().enabled ||
      request.continuationRef ||
      request.knownToolResult ||
      this.#pending ||
      Date.parse(this.#options.clock.now()) - this.#refusedAt < REFUSED_RETRY_INTERVAL_MS
    )
      return Promise.resolve();
    let onAdmitted = () => {};
    const admitted = new Promise<void>((resolve) => {
      onAdmitted = resolve;
    });
    this.#pending = this.runPending(request, onAdmitted)
      .then(() => undefined)
      .catch(this.#options.onFailure)
      .finally(() => {
        onAdmitted();
        this.#pending = undefined;
      });
    return admitted;
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    await this.#pending;
  }

  async runPending(
    request: RuntimeRequest,
    onAdmitted: () => void = () => {},
  ): Promise<readonly CascadeResult[]> {
    const settings = this.#options.settings();
    if (!settings.enabled || this.#stopping) return [];
    const { ownerId, agentId } = request;
    if ((await this.#options.book.readSettings({ ownerId, agentId })).capturePaused) return [];
    const pending = await this.#options.store.pendingCascades({
      ownerId,
      agentId,
      limit: settings.requestsPerPass,
    });
    const results: CascadeResult[] = [];
    for (const item of pending) {
      if (this.#stopping) break;
      const result = await this.#follow(request, item, settings, onAdmitted);
      if (result) {
        results.push(result);
        this.#options.onResult?.(result);
      }
    }
    return results;
  }

  async #skip(item: MemoryCascadeRequest): Promise<undefined> {
    await this.#options.store.finishCascade({
      id: item.id,
      batchId: null,
      outcome: "skipped",
      doneAt: this.#options.clock.now(),
    });
    return undefined;
  }

  async #follow(
    request: RuntimeRequest,
    item: MemoryCascadeRequest,
    settings: CascadeSettings,
    onAdmitted: () => void,
  ): Promise<CascadeResult | undefined> {
    if (
      await this.#options.store.writtenByBatch({
        memoryId: item.memoryId,
        revision: item.afterRevision,
      })
    )
      return this.#skip(item);
    await this.#options.assertActive();
    const plan = await this.#plan(request, item, settings);
    if (!plan) return this.#skip(item);
    const batch = await this.#options.store.begin({
      ownerId: request.ownerId,
      agentId: request.agentId,
      kind: CASCADE_KIND,
      id: `cascade:${item.id}`,
      startedAt: this.#options.clock.now(),
      ...(request.threadId ? { sourceThreadId: request.threadId } : {}),
      sourceRunId: request.runId,
    });
    const done = async (outcome: "cascaded" | "skipped") =>
      this.#options.store.finishCascade({
        id: item.id,
        batchId: batch.id,
        outcome,
        doneAt: this.#options.clock.now(),
      });
    if (batch.status === "completed" || batch.status === "gave_up") {
      await done("cascaded");
      return undefined;
    }
    if (batch.chargedAttempts >= MEMORY_CHANGE_BATCH_MAX_ATTEMPTS) {
      await this.#finish(batch, "gave_up", batch.errorCode, false);
      await done("skipped");
      return undefined;
    }
    try {
      const result = await this.#cascade(plan, batch, settings, onAdmitted);
      await this.#finish(batch, "completed", null, false);
      await done("cascaded");
      return result;
    } catch (error) {
      const charged = !(error instanceof MemoryModelNotChargedError);
      if (!charged) this.#refusedAt = Date.parse(this.#options.clock.now());
      const gaveUp = charged && batch.chargedAttempts + 1 >= MEMORY_CHANGE_BATCH_MAX_ATTEMPTS;
      await this.#finish(
        batch,
        gaveUp ? "gave_up" : "failed",
        captureErrorCode(error),
        charged,
      ).catch(this.#options.onFailure);
      if (gaveUp) await done("skipped").catch(this.#options.onFailure);
      throw error;
    }
  }

  async #finish(
    batch: MemoryChangeBatch,
    status: "completed" | "failed" | "gave_up",
    errorCode: string | null,
    charged: boolean,
  ): Promise<void> {
    await this.#options.store.finish({
      id: batch.id,
      status,
      sourceThrough: null,
      errorCode,
      finishedAt: this.#options.clock.now(),
      charged,
    });
  }

  #timeZone(): string {
    return this.#options.timeZone ?? "UTC";
  }

  async #readText(request: RuntimeRequest, ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref);
    if (!payload || payload.contentType !== "text/plain") return undefined;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await this.#options.protector.unprotect({
        ownerId: request.ownerId,
        agentId: request.agentId,
        payload,
      }),
    );
    const single = oneLine(text);
    return single.length === 0 ? undefined : single;
  }

  async #numbers(
    request: RuntimeRequest,
    ids: readonly MemoryId[],
  ): Promise<Map<MemoryId, number>> {
    const numbers = new Map<MemoryId, number>();
    if (ids.length === 0) return numbers;
    for (const { memoryId, number } of await this.#options.state.numbers({
      ownerId: request.ownerId,
      agentId: request.agentId,
      memoryIds: [...new Set(ids)],
    }))
      numbers.set(memoryId, number);
    return numbers;
  }

  #usable(request: RuntimeRequest, record: ProductMemoryRecord | undefined): boolean {
    return (
      record !== undefined &&
      record.status === "active" &&
      record.ownerId === request.ownerId &&
      record.agentId === request.agentId &&
      record.attributes?.category !== "rule" &&
      (record.attributes?.supersededBy ?? null) === null &&
      isModelVisible(record.dataClassification)
    );
  }

  async #ruleCandidates(request: RuntimeRequest): Promise<readonly RuleCandidate[]> {
    if (!this.#options.rules) return [];
    const stored = await this.#options.rules.list({
      ownerId: request.ownerId,
      agentId: request.agentId,
      includeRetired: false,
    });
    const candidates: RuleCandidate[] = [];
    for (const rule of stored) {
      if (rule.status !== "active" || !enforceableOwnerRule(rule)) continue;
      const parsed = parseOwnerRuleParameters(rule.parameters);
      candidates.push({
        key: `R${candidates.length + 1}`,
        ruleId: rule.ruleId,
        revision: rule.revision,
        current: { type: parsed.type, params: parsed.params, summary: parsed.summary },
      });
    }
    return candidates;
  }

  async #plan(
    request: RuntimeRequest,
    item: MemoryCascadeRequest,
    settings: CascadeSettings,
  ): Promise<CascadePlan | undefined> {
    const changed = await this.#options.state.read(item.memoryId);
    if (
      !changed ||
      changed.revision !== item.afterRevision ||
      changed.ownerId !== request.ownerId ||
      changed.agentId !== request.agentId ||
      !isModelVisible(changed.dataClassification)
    )
      return undefined;
    const imported = item.beforeContentRef === null;
    const before =
      item.beforeContentRef === null
        ? null
        : await this.#readText(request, item.beforeContentRef).catch(() => undefined);
    const after = item.trashed
      ? null
      : await this.#readText(request, changed.contentRef).catch(() => undefined);
    if (before === undefined || after === undefined || before === after) return undefined;
    const tree = await this.#options.state.downstreamOf({
      ownerId: request.ownerId,
      agentId: request.agentId,
      memoryId: changed.id,
      maxDepth: settings.maximumDepth,
      maxNodes: settings.maximumDerived,
    });
    const derivedRecords = new Map<MemoryId, ProductMemoryRecord>();
    for (const node of tree.nodes) {
      const record = await this.#options.state.read(node.memoryId);
      if (this.#usable(request, record) && record) derivedRecords.set(record.id, record);
    }
    const hits = [
      ...(await this.#options.search(request, after ?? before ?? "", settings.maximumRelated * 2)),
      ...(after !== null && before !== null
        ? await this.#options.search(request, before, settings.maximumRelated * 2)
        : []),
    ];
    const relatedRecords: ProductMemoryRecord[] = [];
    for (const hit of hits) {
      if (relatedRecords.length >= settings.maximumRelated) break;
      const id = hit.productMemoryId;
      if (
        id === changed.id ||
        derivedRecords.has(id) ||
        relatedRecords.some((record) => record.id === id)
      )
        continue;
      const record = await this.#options.state.read(id);
      if (this.#usable(request, record) && record) relatedRecords.push(record);
    }
    const numbers = await this.#numbers(request, [
      changed.id,
      ...tree.nodes.map(({ via }) => via),
      ...derivedRecords.keys(),
      ...relatedRecords.map(({ id }) => id),
    ]);
    const changedNumber = numbers.get(changed.id);
    if (changedNumber === undefined) return undefined;
    const derived: DerivedCandidate[] = [];
    for (const node of tree.nodes) {
      const record = derivedRecords.get(node.memoryId);
      const number = numbers.get(node.memoryId);
      const viaNumber = numbers.get(node.via);
      if (!record || number === undefined || viaNumber === undefined) continue;
      const text = await this.#readText(request, record.contentRef).catch(() => undefined);
      if (text === undefined) continue;
      derived.push({ record, number, text, depth: node.depth, via: node.via, viaNumber });
    }
    const related: Candidate[] = [];
    for (const record of relatedRecords) {
      const number = numbers.get(record.id);
      const text = await this.#readText(request, record.contentRef).catch(() => undefined);
      if (number === undefined || text === undefined) continue;
      related.push({ record, number, text });
    }
    const rules = imported ? [] : await this.#ruleCandidates(request);
    if (derived.length === 0 && related.length === 0 && rules.length === 0) return undefined;
    const dataClassification = highestClassification("private", [
      changed.dataClassification,
      ...derived.map(({ record }) => record.dataClassification),
      ...related.map(({ record }) => record.dataClassification),
    ] as DataClassification[]);
    return {
      request: { ...request, dataClassification },
      changed,
      changedNumber,
      trashed: item.trashed,
      imported,
      derived,
      related,
      rules,
      prompt: cascadePrompt({
        changed: { number: changedNumber, before, after },
        derived: derived.map(({ number, text, viaNumber }) => ({ number, text, from: viaNumber })),
        related: related.map(({ number, text }) => ({ number, text })),
        rules: rules.map(({ key, current }) => ({
          id: key,
          summary: current.summary,
          type: current.type,
          params: current.params,
        })),
        now: this.#options.clock.now(),
        timeZone: this.#timeZone(),
      }),
    };
  }

  async #output(
    plan: CascadePlan,
    batch: MemoryChangeBatch,
    settings: CascadeSettings,
    onAdmitted: () => void,
  ): Promise<{ readonly text: string; readonly fresh: boolean }> {
    if (batch.outputRef) {
      const payload = await this.#options.payloads.get(batch.outputRef);
      if (payload && payload.contentType === "text/plain")
        return {
          text: new TextDecoder("utf-8", { fatal: true }).decode(
            await this.#options.protector.unprotect({
              ownerId: plan.request.ownerId,
              agentId: plan.request.agentId,
              payload,
            }),
          ),
          fresh: false,
        };
    }
    if (this.#stopping) throw new Error("MEMORY_CASCADE_STOPPING");
    await this.#options.assertActive();
    const text = await this.#options.generate(plan.request, plan.prompt, onAdmitted, {
      invocationId: `${batch.id}:${batch.attempts}`,
      retryToolCall: false,
      maxOutputTokens: settings.maximumOutputTokens,
      requestTimeoutMs: settings.requestTimeoutMs,
    });
    return { text, fresh: true };
  }

  async #keep(plan: CascadePlan, batch: MemoryChangeBatch, output: string): Promise<void> {
    const ref = `memory-cascade-output:${batch.id}:${batch.attempts}`;
    await this.#options.payloads.put(
      await this.#options.protector.protect({
        ownerId: plan.request.ownerId,
        agentId: plan.request.agentId,
        ref,
        contentType: "text/plain",
        dataClassification: plan.request.dataClassification,
        plaintext: new TextEncoder().encode(output),
        createdAt: this.#options.clock.now(),
      }),
    );
    await this.#options.store.attachOutput({ id: batch.id, outputRef: ref });
  }

  async #cascade(
    plan: CascadePlan,
    batch: MemoryChangeBatch,
    settings: CascadeSettings,
    onAdmitted: () => void,
  ): Promise<CascadeResult> {
    const output = await this.#output(plan, batch, settings, onAdmitted);
    const table = placeholderTable(plan.prompt, await this.#options.externalTag(), {
      trusted: TRUSTED_PROMPT_TEXTS,
      jsonEmbedded: true,
    });
    const derivedByNumber = new Map(plan.derived.map((item) => [item.number, item]));
    const relatedByNumber = new Map(plan.related.map((item) => [item.number, item]));
    const rulesByKey = new Map(plan.rules.map((rule) => [rule.key, rule]));
    const parsed = parseCascade({
      output: output.text,
      derived: new Set(derivedByNumber.keys()),
      related: new Set(relatedByNumber.keys()),
      rules: new Set(rulesByKey.keys()),
      restore: (text) => restorePlaceholders(text, table),
    });
    if (output.fresh) await this.#keep(plan, batch, output.text);
    const ordered = parsed.changes.toSorted(
      (left, right) =>
        (derivedByNumber.get(left.number)?.depth ?? Number.MAX_SAFE_INTEGER) -
        (derivedByNumber.get(right.number)?.depth ?? Number.MAX_SAFE_INTEGER),
    );
    const counts = { updated: 0, stale: 0, unsure: 0 };
    const skipped: Record<string, number> = parsed.invalid > 0 ? { INVALID: parsed.invalid } : {};
    for (const [ordinal, change] of ordered.entries()) {
      if (this.#stopping) throw new Error("MEMORY_CASCADE_STOPPING");
      const derived = derivedByNumber.get(change.number);
      const candidate = derived ?? relatedByNumber.get(change.number);
      if (!candidate) continue;
      try {
        const flag = await this.#apply(plan, batch, ordinal, change, candidate, derived);
        counts[flag] += 1;
      } catch (error) {
        const code = captureErrorCode(error);
        skipped[code] = (skipped[code] ?? 0) + 1;
      }
    }
    const ruleCounts = { rulesUpdated: 0, rulesSuspended: 0, rulesUnsure: 0 };
    for (const change of parsed.rules) {
      if (this.#stopping) throw new Error("MEMORY_CASCADE_STOPPING");
      const rule = rulesByKey.get(change.rule);
      if (!rule) continue;
      try {
        const action = await this.#applyRule(batch, change, rule);
        if (action === "updated") ruleCounts.rulesUpdated += 1;
        if (action === "suspended") ruleCounts.rulesSuspended += 1;
        if (action === "unsure") ruleCounts.rulesUnsure += 1;
        if (action === undefined) skipped["RULE_UNCHANGED"] = (skipped["RULE_UNCHANGED"] ?? 0) + 1;
      } catch (error) {
        const code = error instanceof RuleTypeError ? error.code : captureErrorCode(error);
        skipped[code] = (skipped[code] ?? 0) + 1;
      }
    }
    return { batchId: batch.id, ...counts, ...ruleCounts, skipped };
  }

  async #applyRule(
    batch: MemoryChangeBatch,
    change: CascadeRuleChange,
    rule: RuleCandidate,
  ): Promise<"updated" | "suspended" | "unsure" | undefined> {
    const now = this.#options.clock.now();
    if (change.action === "unsure") {
      const kept = await this.#options.store.changeRule({
        batchId: batch.id,
        ruleId: rule.ruleId,
        expectedRevision: rule.revision,
        action: "unsure",
        parameters: null,
        now,
      });
      if (!kept) throw new Error("MEMORY_CASCADE_RULE_CHANGED");
      return kept.action;
    }
    const parsed = parseOwnerRuleParameters(change.proposal);
    if (parsed.type !== rule.current.type) throw new Error("MEMORY_CASCADE_RULE_TYPE_CHANGED");
    const proposal: OwnerRuleParameters = {
      type: parsed.type,
      params: parsed.params,
      summary: parsed.summary,
    };
    if (
      !enforceableOwnerRule({
        ruleId: rule.ruleId,
        revision: rule.revision,
        status: "active",
        source: "cascade",
        parameters: proposal,
      })
    )
      throw new Error("MEMORY_CASCADE_RULE_UNENFORCEABLE");
    if (sameParameters(proposal, rule.current)) return undefined;
    const kept = await this.#options.store.changeRule({
      batchId: batch.id,
      ruleId: rule.ruleId,
      expectedRevision: rule.revision,
      action: ruleChangeNeedsOwner([proposal.type]) ? "suspended" : "updated",
      parameters: { type: proposal.type, params: proposal.params, summary: proposal.summary },
      now,
    });
    if (!kept) throw new Error("MEMORY_CASCADE_RULE_CHANGED");
    return kept.action;
  }

  async #flag(
    batch: MemoryChangeBatch,
    memoryId: MemoryId,
    flag: MemoryChangeFlag,
  ): Promise<MemoryChangeFlag> {
    await this.#options.store.recordFlag({
      batchId: batch.id,
      memoryId,
      flag,
      flaggedAt: this.#options.clock.now(),
    });
    return flag;
  }

  async #basis(
    request: RuntimeRequest,
    memoryId: MemoryId,
    basisId: MemoryId,
  ): Promise<readonly number[]> {
    const upstream = await this.#options.state.upstreamOf({
      ownerId: request.ownerId,
      agentId: request.agentId,
      memoryId,
      maxDepth: 1,
      maxNodes: MEMORY_DERIVATION_MAX_BASIS,
    });
    const ids: MemoryId[] = [basisId];
    for (const node of upstream.nodes) {
      if (node.depth !== 1 || ids.includes(node.memoryId)) continue;
      const record = await this.#options.state.read(node.memoryId);
      if (record?.status === "active" && ids.length < MEMORY_DERIVATION_MAX_BASIS)
        ids.push(node.memoryId);
    }
    const numbers = await this.#numbers(request, ids);
    return ids.flatMap((id) => {
      const number = numbers.get(id);
      return number === undefined ? [] : [number];
    });
  }

  async #apply(
    plan: CascadePlan,
    batch: MemoryChangeBatch,
    ordinal: number,
    change: CascadeChange,
    candidate: Candidate,
    derived: DerivedCandidate | undefined,
  ): Promise<"updated" | MemoryChangeFlag> {
    const fallback: MemoryChangeFlag = derived ? "stale" : "unsure";
    if (change.action !== "update") return this.#flag(batch, candidate.record.id, change.action);
    if (plan.imported && !derived) return this.#flag(batch, candidate.record.id, "unsure");
    const basisId = derived ? derived.via : plan.changed.id;
    const basis = await this.#options.state.read(basisId);
    if (!basis || basis.status !== "active")
      return this.#flag(batch, candidate.record.id, fallback);
    const basisNumbers = await this.#basis(plan.request, candidate.record.id, basisId);
    const before = await this.#options.state.read(candidate.record.id);
    if (!before || before.status !== "active" || before.revision !== candidate.record.revision)
      throw new Error("MEMORY_WRITE_CHANGED");
    const updated = await this.#options.writer.update({
      key: `${batch.id}:${ordinal}`,
      runId: batch.id,
      threadId: null,
      number: candidate.number,
      text: change.text,
      basedOn: basisNumbers,
      batchId: batch.id,
      source: "inferred",
      mayReplaceOwnerWords: true,
    });
    if (updated.replayed) return "updated";
    const after = await this.#options.state.read(updated.memoryId);
    if (!after) throw new Error("MEMORY_CASCADE_RECORD_MISSING");
    await this.#options.store.recordItem({
      batchId: batch.id,
      ordinal,
      memoryId: updated.memoryId,
      action: "updated",
      beforeRevision: before.revision,
      beforeContentRef: before.contentRef,
      beforeStance: before.attributes?.stance ?? null,
      afterRevision: after.revision,
    });
    return "updated";
  }
}
