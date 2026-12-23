import { createHash } from "node:crypto";
import {
  type ActionUndoPlan,
  ApplicationPortError,
  type ClockPort,
  type DurableMemoryService,
  enforceableOwnerRule,
  foldText,
  type MemoryBookStorePort,
  OWNER_RULE_ID_PREFIX,
  OWNER_RULE_SUMMARY_LIMIT,
  type OwnerRuleReplayResult,
  type OwnerRuleStorePort,
  ownerRuleRecord,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type ProductConfiguration,
  type ProductMemoryRecord,
  type ProductMemoryStatePort,
  PUSH_QUIET_CLASS_LABELS,
  PUSH_QUIET_CLASSES,
  type PushQuietParameters,
  parseOwnerRuleParameters,
  pushQuietClassesOf,
  RULE_TYPES,
  type RuleRecord,
  type RuleReviewOwnerStorePort,
  RuleTypeError,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  ruleIsEnforced,
  type StoredOwnerRule,
  type ThreadRepositoryPort,
  validRuleSummary,
  writableRuleType,
} from "@himawari-agent/application";
import { EXTERNAL_CONTENT_SOURCE_REF_PREFIX } from "@himawari-agent/gateway-contracts";
import {
  TOOL_RESULT_RULE_ASK_OWNER,
  TOOL_RULE_LIST,
  TOOL_RULE_SET,
  TOOL_RULE_UNDO,
} from "@himawari-agent/prompt-catalog";
import { externalContentSourceRefs } from "./context-external-content.js";

export const RULE_SET_CAPABILITY_REF = "rule.set";
export const RULE_LIST_CAPABILITY_REF = "rule.list";
export const RULE_UNDO_CAPABILITY_REF = "rule.undo";
export const RULE_CAPABILITY_REFS: readonly string[] = [
  RULE_SET_CAPABILITY_REF,
  RULE_LIST_CAPABILITY_REF,
  RULE_UNDO_CAPABILITY_REF,
];

const SOFT_TYPE = "soft";
const RULE_POLICY_VERSION = "owner-rule:v1";
const RULE_IMPORTANCE = 900;
const QUOTE_LIMIT = 500;
const QUOTE_MINIMUM = 4;
const CLAUSE_BREAK = /[\n\r。！？!?；;，,、…：:]+/u;
const OWNER_MESSAGES_CHECKED = 6;
const MESSAGES_SCANNED = 200;
const SET_ARGUMENTS = ["quote", "inferred", "standing", "type", "params", "summary"];
const ACTIVE_RULE_LIMIT = 32;
const PROPOSAL_ID_PATTERN = /^rule-proposal:[0-9a-f]{32}$/u;

type MemoryId = ProductMemoryRecord["id"];
type ThreadId = Parameters<ThreadRepositoryPort["read"]>[2];
type GenerationId = Parameters<DurableMemoryService["archive"]>[1];

export type OwnerRuleErrorCode =
  | "RULE_INPUT_INVALID"
  | "RULE_TYPE_UNKNOWN"
  | "RULE_TYPE_UNTESTED"
  | "RULE_PARAMETERS_INVALID"
  | "RULE_NOT_FOUND"
  | "RULE_LIMIT_REACHED"
  | "RULE_NOT_EXPLICIT"
  | "RULE_UNAVAILABLE"
  | "RULE_CONFLICT";

export class OwnerRuleError extends Error {
  readonly code: OwnerRuleErrorCode;
  readonly detail: string;
  constructor(code: OwnerRuleErrorCode, detail = "") {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

export function ownerRuleToolDescriptors(
  types: readonly { readonly id: string; readonly tests: string | null }[] = RULE_TYPES,
): readonly RuntimeToolDescriptor[] {
  const list = {
    type: "array",
    items: { type: "string", minLength: 1, maxLength: 64 },
    maxItems: 32,
  };
  return [
    {
      name: "rule_create",
      capabilityRef: RULE_SET_CAPABILITY_REF,
      capabilityHandleRef: null,
      description: TOOL_RULE_SET.text,
      parameters: {
        type: "object",
        properties: {
          quote: { type: "string", minLength: 1, maxLength: QUOTE_LIMIT },
          inferred: { type: "boolean" },
          standing: { type: "boolean" },
          type: {
            type: "string",
            enum: [...types.filter(({ tests }) => tests).map(({ id }) => id), SOFT_TYPE],
          },
          params: {
            type: "object",
            properties: {
              senderDomains: list,
              senderAddresses: list,
              phrases: list,
              words: list,
              excludePhrases: list,
              periods: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    days: {
                      type: "array",
                      items: { type: "integer", minimum: 0, maximum: 6 },
                      minItems: 1,
                      maxItems: 7,
                    },
                    start: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
                    end: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
                  },
                  required: ["days", "start", "end"],
                  additionalProperties: false,
                },
                minItems: 1,
                maxItems: 8,
              },
              classes: {
                type: "array",
                items: { type: "string", enum: [...PUSH_QUIET_CLASSES] },
                minItems: 1,
                maxItems: PUSH_QUIET_CLASSES.length,
              },
            },
            additionalProperties: false,
          },
          summary: { type: "string", minLength: 1, maxLength: OWNER_RULE_SUMMARY_LIMIT },
        },
        required: ["quote", "inferred", "standing", "type", "summary"],
        additionalProperties: false,
      },
    },
    {
      name: "rule_list",
      capabilityRef: RULE_LIST_CAPABILITY_REF,
      capabilityHandleRef: null,
      description: TOOL_RULE_LIST.text,
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "rule_revoke",
      capabilityRef: RULE_UNDO_CAPABILITY_REF,
      capabilityHandleRef: null,
      description: TOOL_RULE_UNDO.text,
      parameters: {
        type: "object",
        properties: { ruleId: { type: "string", minLength: 1, maxLength: 64 } },
        required: ["ruleId"],
        additionalProperties: false,
      },
    },
  ];
}

export interface RuleTrial {
  readonly from: string;
  readonly subject: string;
  readonly hit: boolean;
}

export type RuleReplay = OwnerRuleReplayResult;

export interface RuleReceipt {
  readonly status: "active" | "proposed" | "ask_owner" | "soft";
  readonly ruleId: string | null;
  readonly proposalId: string | null;
  readonly memoryId: string | null;
  readonly type: string;
  readonly summary: string;
  readonly quote: string;
  readonly trials: readonly RuleTrial[];
  readonly replay: RuleReplay | null;
  readonly replayed: boolean;
}

export interface ListedOwnerRule {
  readonly ruleId: string;
  readonly type: string;
  readonly summary: string;
  readonly status: StoredOwnerRule["status"];
  readonly enforced: boolean;
  readonly updatedAt: string;
  readonly revision: number;
  readonly sourceMemoryId: string | null;
}

interface Proposal {
  readonly key: string;
  readonly type: string;
  readonly params: unknown;
  readonly summary: string;
  readonly quote: string;
  readonly threadId: string | null;
  readonly source?: string;
  readonly trials?: readonly RuleTrial[];
  readonly replay?: RuleReplay | null;
  readonly externalOrigins?: readonly string[];
}

export interface RulePreview {
  readonly type: string;
  readonly params: unknown;
  readonly summary: string;
  readonly trials: readonly RuleTrial[];
  readonly replay: RuleReplay | null;
}

export interface ProductionOwnerRuleWriterOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly rules: OwnerRuleStorePort;
  readonly reviews: Pick<RuleReviewOwnerStorePort, "act">;
  readonly memory: Pick<DurableMemoryService, "applyProposal" | "archive" | "recover">;
  readonly memories: Pick<ProductMemoryStatePort, "read">;
  readonly book: Pick<MemoryBookStorePort, "directGeneration">;
  readonly threads: Pick<ThreadRepositoryPort, "read" | "listMessages">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly replay?: (rule: RuleRecord) => Promise<RuleReplay>;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

export function ruleKeyFor(runId: string, toolCallId: string): string {
  return hash(`${runId}\n${toolCallId}`).slice(0, 32);
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function evidenceOf(value: unknown): Proposal | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const { key, type, summary, quote, threadId, source, trials, replay } = record;
  if (
    typeof key !== "string" ||
    typeof type !== "string" ||
    typeof summary !== "string" ||
    typeof quote !== "string"
  )
    return undefined;
  const counts = replay as Record<string, unknown> | null | undefined;
  const replayed =
    typeof counts === "object" &&
    counts !== null &&
    ["days", "mailsChecked", "mailsHit", "changed"].every((name) =>
      Number.isSafeInteger(counts[name]),
    ) &&
    typeof counts["truncated"] === "boolean";
  return {
    key,
    type,
    params: record["params"],
    summary,
    quote,
    threadId: typeof threadId === "string" ? threadId : null,
    ...(typeof source === "string" ? { source } : {}),
    trials: Array.isArray(trials)
      ? trials.filter(
          (trial): trial is RuleTrial =>
            typeof trial === "object" &&
            trial !== null &&
            typeof (trial as RuleTrial).from === "string" &&
            typeof (trial as RuleTrial).subject === "string" &&
            typeof (trial as RuleTrial).hit === "boolean",
        )
      : [],
    replay: replayed ? (replay as RuleReplay) : null,
  };
}

const WEEKDAY_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function pushTrial(example: RuleRecord["examples"][number]): RuleTrial {
  const minutes = Number(example.facts["local_minutes"] ?? 0);
  const clock = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  return Object.freeze({
    from: String(example.facts["push_class"] ?? ""),
    subject: `${WEEKDAY_NAMES[Number(example.facts["local_weekday"] ?? 0)] ?? ""} ${clock}`,
    hit: example.hit,
  });
}

function trialsOf(rule: RuleRecord): readonly RuleTrial[] {
  if (rule.gate === "push_delivery") return rule.examples.map(pushTrial);
  return rule.examples.map((example) => {
    const text = String(example.facts["text"] ?? "");
    return Object.freeze({
      from: String(example.facts["sender_address"] ?? ""),
      subject: text.split("\n", 1)[0] ?? "",
      hit: example.hit,
    });
  });
}

function clausesOf(text: string): readonly string[] {
  return foldText(text)
    .split(CLAUSE_BREAK)
    .map((clause) => clause.replace(/\s+/gu, ""))
    .filter((clause) => clause.length > 0);
}

export function quotesWholeClauses(text: string, quote: string): boolean {
  const wanted = clausesOf(quote);
  return Array.from(wanted.join("")).length >= QUOTE_MINIMUM && saysWholeClauses(text, wanted);
}

function saysWholeClauses(text: string, quote: readonly string[]): boolean {
  const clauses = clausesOf(text);
  for (let start = 0; start + quote.length <= clauses.length; start += 1)
    if (quote.every((clause, index) => clauses[start + index] === clause)) return true;
  return false;
}

const RULE_SOURCE_LIMIT = 256;
const RULE_SOURCE_DIGEST = 16;

function ruleSource(proposal: Proposal): string {
  const base = proposal.source ?? `chat:${proposal.threadId ?? "none"}`;
  const origins = [...new Set(proposal.externalOrigins ?? [])]
    .sort((left, right) => left.localeCompare(right, "en"))
    .join(",");
  if (origins.length === 0) return base.slice(0, RULE_SOURCE_LIMIT);
  const tail = `|${base}`;
  const room = RULE_SOURCE_LIMIT - EXTERNAL_CONTENT_SOURCE_REF_PREFIX.length - tail.length;
  const kept =
    origins.length <= room || room <= RULE_SOURCE_DIGEST + 1
      ? origins
      : `${origins.slice(0, room - RULE_SOURCE_DIGEST - 1)}~${hash(origins).slice(0, RULE_SOURCE_DIGEST)}`;
  return `${EXTERNAL_CONTENT_SOURCE_REF_PREFIX}${kept}${tail}`.slice(0, RULE_SOURCE_LIMIT);
}

function sameRule(parameters: unknown, type: string, params: unknown): boolean {
  const record = (parameters ?? {}) as Record<string, unknown>;
  return record["type"] === type && JSON.stringify(record["params"]) === JSON.stringify(params);
}

function summaryOf(parameters: unknown): { readonly type: string; readonly summary: string } {
  const record = (parameters ?? {}) as Record<string, unknown>;
  return {
    type: typeof record["type"] === "string" ? record["type"] : "",
    summary: typeof record["summary"] === "string" ? record["summary"] : "",
  };
}

export const QUIET_HOURS_RULE_TYPE = "push_quiet_hours";
const QUIET_HOURS_SOURCE = "settings:notifications";
const QUIET_HOURS_DAYS = Object.freeze([0, 1, 2, 3, 4, 5, 6]);
const CLOCK = /^([01][0-9]|2[0-3]):[0-5][0-9]$/u;

export interface QuietHoursState {
  readonly version: string;
  readonly editable: boolean;
  readonly enabled: boolean;
  readonly start: string | null;
  readonly end: string | null;
  readonly classes: readonly string[];
  readonly rules: readonly { readonly ruleId: string; readonly summary: string }[];
}

function quietParams(parameters: unknown): PushQuietParameters | undefined {
  try {
    const parsed = parseOwnerRuleParameters(parameters);
    return parsed.type === QUIET_HOURS_RULE_TYPE
      ? (parsed.params as PushQuietParameters)
      : undefined;
  } catch (error) {
    if (error instanceof RuleTypeError) return undefined;
    throw error;
  }
}

function everyDay(days: unknown): boolean {
  return (
    Array.isArray(days) &&
    days.length === QUIET_HOURS_DAYS.length &&
    QUIET_HOURS_DAYS.every((day) => days.includes(day))
  );
}

export class ProductionOwnerRuleWriter {
  readonly #options: ProductionOwnerRuleWriterOptions;
  #quietHoursWrites: Promise<void> = Promise.resolve();

  constructor(options: ProductionOwnerRuleWriterOptions) {
    this.#options = options;
  }

  #scope() {
    const { ownerId, agentId } = this.#options.configuration;
    return { ownerId, agentId };
  }

  async #readText(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref);
    if (!payload) return undefined;
    const text = new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#options.protector.unprotect({ ...this.#scope(), payload }),
    );
    if (payload.contentType === "text/plain") return text;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (typeof parsed === "string") return parsed;
      if (parsed && typeof parsed === "object") {
        const value = (parsed as Record<string, unknown>)["text"];
        if (typeof value === "string") return value;
      }
    } catch {
      return text;
    }
    return undefined;
  }

  async #ownerSaid(threadId: string | null, quote: string): Promise<boolean> {
    if (threadId === null) return false;
    const { ownerId, agentId } = this.#scope();
    const thread = await this.#options.threads.read(ownerId, agentId, threadId as ThreadId);
    if (!thread) return false;
    const messages = await this.#options.threads.listMessages(
      ownerId,
      agentId,
      threadId as ThreadId,
      Math.max(0, thread.messageWatermark - MESSAGES_SCANNED),
      MESSAGES_SCANNED,
    );
    const owners = messages
      .filter(({ role, status }) => role === "owner" && status === "committed")
      .slice(-OWNER_MESSAGES_CHECKED);
    for (const message of owners) {
      const text = await this.#readText(message.contentRef);
      if (text !== undefined && quotesWholeClauses(text, quote)) return true;
    }
    return false;
  }

  async #writeText(ref: string, text: string): Promise<string> {
    const now = this.#options.clock.now();
    if (!(await this.#options.payloads.get(ref)))
      await this.#options.payloads.put(
        await this.#options.protector.protect({
          ...this.#scope(),
          ref,
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(text),
          createdAt: now,
        }),
      );
    const payload = await this.#options.payloads.get(ref);
    if (!payload) throw new OwnerRuleError("RULE_UNAVAILABLE");
    return payload.dataClassification;
  }

  async #writeMemory(input: {
    readonly key: string;
    readonly text: string;
    readonly category: "rule" | "preference";
    readonly threadId: string | null;
    readonly externalOrigins?: readonly string[];
  }): Promise<MemoryId> {
    const generation: GenerationId = await this.#options.book.directGeneration(this.#scope());
    const memoryId = `memory:rule:${input.key}` as MemoryId;
    const contentRef = `memory-content:rule:${input.key}`;
    if (await this.#options.memories.read(memoryId)) {
      await this.#reviveMemory(memoryId);
      return memoryId;
    }
    const classification = await this.#writeText(contentRef, input.text);
    await this.#options.memory.applyProposal(
      {
        decision: "create",
        memory: {
          id: memoryId,
          ...this.#scope(),
          contentRef,
          dataClassification: classification as ProductMemoryRecord["dataClassification"],
          sourceThreadId: input.threadId as ProductMemoryRecord["sourceThreadId"],
          sourceRefs: [
            contentRef,
            ...externalContentSourceRefs(memoryId, input.externalOrigins ?? []),
          ],
          inference: false,
          confidencePermille: 1000,
          policyVersion: RULE_POLICY_VERSION,
          attributes: {
            category: input.category,
            importancePermille: RULE_IMPORTANCE,
            entities: [],
            validFrom: null,
            validTo: null,
            supersededBy: null,
            evidenceVerified: false,
          },
        },
      },
      generation,
    );
    return memoryId;
  }

  #draft(type: string, params: unknown, summary: string): RuleRecord {
    try {
      writableRuleType(type);
      return ownerRuleRecord({
        ruleId: `${OWNER_RULE_ID_PREFIX}draft`,
        revision: 1,
        status: "active",
        source: "draft",
        parameters: { type, params, summary },
      });
    } catch (error) {
      if (error instanceof RuleTypeError)
        throw new OwnerRuleError(
          error.code === "RULE_ID_INVALID" ? "RULE_INPUT_INVALID" : error.code,
          error.message,
        );
      throw error;
    }
  }

  async #replay(rule: RuleRecord): Promise<RuleReplay | null> {
    if (!this.#options.replay || rule.gate !== "mail_item") return null;
    try {
      return await this.#options.replay(rule);
    } catch {
      return null;
    }
  }

  async #activate(proposal: Proposal, replayed: RuleReplay | null): Promise<RuleReceipt> {
    const draft = this.#draft(proposal.type, proposal.params, proposal.summary);
    const parsed = parseOwnerRuleParameters({
      type: proposal.type,
      params: proposal.params,
      summary: proposal.summary,
    });
    const ruleId = `${OWNER_RULE_ID_PREFIX}${hash(proposal.key).slice(0, 24)}`;
    const existing = await this.#options.rules.list({ ...this.#scope(), includeRetired: false });
    const same = existing.find(
      (row) => row.ruleId !== ruleId && sameRule(row.parameters, parsed.type, parsed.params),
    );
    if (same) {
      await this.reconfirm(same.ruleId);
      return Object.freeze({
        status: "active",
        ruleId: same.ruleId,
        proposalId: null,
        memoryId: same.sourceMemoryId,
        type: parsed.type,
        summary: summaryOf(same.parameters).summary,
        quote: proposal.quote,
        trials: trialsOf(draft),
        replay: replayed,
        replayed: true,
      });
    }
    if (!existing.some((row) => row.ruleId === ruleId) && existing.length >= ACTIVE_RULE_LIMIT)
      throw new OwnerRuleError("RULE_LIMIT_REACHED", String(ACTIVE_RULE_LIMIT));
    const prior = await this.#options.rules.read({ ...this.#scope(), ruleId });
    if (prior?.sourceMemoryId) await this.#reviveMemory(prior.sourceMemoryId as MemoryId);
    const memoryId = await this.#writeMemory({
      key: proposal.key,
      text: `${proposal.quote}\n${parsed.summary}`,
      category: "rule",
      threadId: proposal.threadId,
      ...(proposal.externalOrigins?.length ? { externalOrigins: proposal.externalOrigins } : {}),
    });
    const outcome = await this.#options.rules
      .create({
        ...this.#scope(),
        ruleId,
        parameters: { type: parsed.type, params: parsed.params, summary: parsed.summary },
        source: ruleSource(proposal),
        sourceMemoryId: memoryId,
        now: this.#options.clock.now(),
      })
      .catch(async (error: unknown) => {
        await this.#archiveMemory(memoryId);
        throw error;
      });
    const stored =
      outcome === "replayed"
        ? await this.#options.rules.read({ ...this.#scope(), ruleId })
        : undefined;
    if (stored && stored.status !== "active") {
      const revived = await this.#options.rules.setStatus({
        ...this.#scope(),
        ruleId,
        status: "active",
        expectedRevision: stored.revision,
        reason: "owner_confirmed",
        now: this.#options.clock.now(),
      });
      if (!revived) {
        await this.#archiveMemory(memoryId);
        throw new OwnerRuleError("RULE_UNAVAILABLE");
      }
    }
    return Object.freeze({
      status: "active",
      ruleId,
      proposalId: null,
      memoryId,
      type: parsed.type,
      summary: parsed.summary,
      quote: proposal.quote,
      trials: trialsOf(draft),
      replay: replayed,
      replayed: outcome === "replayed",
    });
  }

  async preview(input: {
    readonly type: string;
    readonly params: unknown;
    readonly summary: string;
  }): Promise<RulePreview> {
    const draft = this.#draft(input.type, input.params, input.summary);
    const parsed = parseOwnerRuleParameters({
      type: input.type,
      params: input.params,
      summary: input.summary.trim(),
    });
    return Object.freeze({
      type: parsed.type,
      params: parsed.params,
      summary: parsed.summary,
      trials: trialsOf(draft),
      replay: await this.#replay(draft),
    });
  }

  async create(input: {
    readonly key: string;
    readonly quote: string;
    readonly inferred: boolean;
    readonly standing?: boolean;
    readonly type: string;
    readonly params: unknown;
    readonly summary: string;
    readonly threadId: string | null;
    readonly source?: string;
    readonly listed?: boolean;
    readonly ownerChose?: boolean;
    readonly externalOrigins?: readonly string[];
  }): Promise<RuleReceipt> {
    const quote = input.quote.trim();
    const summary = input.summary.trim();
    if (quote.length === 0 || quote.length > QUOTE_LIMIT || /\p{Surrogate}/u.test(quote))
      throw new OwnerRuleError("RULE_INPUT_INVALID", "quote");
    if (input.type === SOFT_TYPE) {
      if (!validRuleSummary(summary)) throw new OwnerRuleError("RULE_INPUT_INVALID", "summary");
      if (
        input.ownerChose !== true &&
        (input.inferred || !(await this.#ownerSaid(input.threadId, quote)))
      )
        throw new OwnerRuleError("RULE_NOT_EXPLICIT", "偏好只记主人的原话");
      const memoryId = await this.#writeMemory({
        key: input.key,
        text: `${quote}\n${summary}`,
        category: "preference",
        threadId: input.threadId,
        ...(input.externalOrigins?.length ? { externalOrigins: input.externalOrigins } : {}),
      });
      return Object.freeze({
        status: "soft",
        ruleId: null,
        proposalId: null,
        memoryId,
        type: SOFT_TYPE,
        summary,
        quote,
        trials: [],
        replay: null,
        replayed: false,
      });
    }
    const draft = this.#draft(input.type, input.params, input.summary);
    const replayed = await this.#replay(draft);
    const proposal: Proposal = {
      key: input.key,
      type: input.type,
      params: input.params ?? {},
      summary,
      quote,
      threadId: input.threadId,
      ...(input.source === undefined ? {} : { source: input.source }),
      ...(input.externalOrigins?.length ? { externalOrigins: input.externalOrigins } : {}),
    };
    if (input.ownerChose === true) return this.#activate(proposal, replayed);
    const ownerSaid = !input.inferred && (await this.#ownerSaid(input.threadId, quote));
    if (ownerSaid && input.standing === true) return this.#activate(proposal, replayed);
    const normalized = parseOwnerRuleParameters({
      type: input.type,
      params: input.params,
      summary,
    });
    const trials = trialsOf(draft);
    const listed = input.listed !== false;
    if (listed) {
      const live = await this.#options.rules.list({ ...this.#scope(), includeRetired: false });
      if (live.some((row) => sameRule(row.parameters, normalized.type, normalized.params)))
        return this.#activate(proposal, replayed);
    }
    const proposalId = listed
      ? null
      : `rule-proposal:${hash(
          canonicalJson([
            this.#scope().ownerId,
            this.#scope().agentId,
            normalized.type,
            normalized.params,
            normalized.summary,
            quote,
          ]),
        ).slice(0, 32)}`;
    if (proposalId)
      await this.#writeText(proposalId, JSON.stringify({ ...proposal, trials, replay: replayed }));
    return Object.freeze({
      status: listed ? "ask_owner" : "proposed",
      ruleId: null,
      proposalId,
      memoryId: null,
      type: input.type,
      summary,
      quote,
      trials,
      replay: replayed,
      replayed: false,
    });
  }

  async #readProposal(ref: string): Promise<Proposal | undefined> {
    const text = await this.#readText(ref);
    if (text === undefined) return undefined;
    try {
      return evidenceOf(JSON.parse(text));
    } catch {
      return undefined;
    }
  }

  async confirm(proposalId: string): Promise<RuleReceipt> {
    if (!PROPOSAL_ID_PATTERN.test(proposalId)) throw new OwnerRuleError("RULE_NOT_FOUND");
    const stored = await this.#readProposal(proposalId);
    if (!stored) throw new OwnerRuleError("RULE_NOT_FOUND");
    return this.#activate(stored, stored.replay ?? null);
  }

  async storedFor(key: string): Promise<boolean> {
    const ruleId = `${OWNER_RULE_ID_PREFIX}${hash(key).slice(0, 24)}`;
    return (await this.#options.rules.read({ ...this.#scope(), ruleId })) !== undefined;
  }

  async list(): Promise<readonly ListedOwnerRule[]> {
    const rows = await this.#options.rules.list({ ...this.#scope(), includeRetired: false });
    return rows.map((row) => {
      const { type, summary } = summaryOf(row.parameters);
      return Object.freeze({
        ruleId: row.ruleId,
        type,
        summary,
        status: row.status,
        enforced: enforceableOwnerRule(row) !== undefined,
        updatedAt: row.updatedAt,
        revision: row.revision,
        sourceMemoryId: row.sourceMemoryId,
      });
    });
  }

  async reconfirm(ruleId: string): Promise<ListedOwnerRule> {
    if (!ruleId.startsWith(OWNER_RULE_ID_PREFIX) || ruleId.length > 64)
      throw new OwnerRuleError("RULE_NOT_FOUND");
    const current = await this.#options.rules.read({ ...this.#scope(), ruleId });
    if (!current || current.status === "retired") throw new OwnerRuleError("RULE_NOT_FOUND");
    if (enforceableOwnerRule({ ...current, status: "active" }) === undefined)
      throw new OwnerRuleError("RULE_UNAVAILABLE");
    const revivedMemory = current.sourceMemoryId
      ? await this.#reviveMemory(current.sourceMemoryId as MemoryId)
      : false;
    const latest = revivedMemory
      ? await this.#options.rules.read({ ...this.#scope(), ruleId })
      : current;
    const restored =
      latest && latest.status !== "active" && latest.status !== "retired"
        ? await this.#options.reviews.act({
            ...this.#scope(),
            ruleId,
            expectedRevision: latest.revision,
            action: "restore",
            now: this.#options.clock.now(),
          })
        : latest?.status === "active";
    const changed = restored
      ? await this.#options.rules.read({ ...this.#scope(), ruleId })
      : undefined;
    if (!changed || changed.status !== "active") {
      if (revivedMemory) await this.#archiveMemory(current.sourceMemoryId as MemoryId);
      throw new OwnerRuleError("RULE_UNAVAILABLE");
    }
    const { type, summary } = summaryOf(changed.parameters);
    return Object.freeze({
      ruleId,
      type,
      summary,
      status: changed.status,
      enforced: true,
      updatedAt: changed.updatedAt,
      revision: changed.revision,
      sourceMemoryId: changed.sourceMemoryId,
    });
  }

  async #reviveMemory(memoryId: MemoryId): Promise<boolean> {
    const record = await this.#options.memories.read(memoryId);
    if (record?.status === "active") return false;
    if (record?.status !== "archived" && record?.status !== "trashed")
      throw new OwnerRuleError("RULE_UNAVAILABLE", "这条规则的出处记忆已删除，请重新说一遍");
    const generation = await this.#options.book.directGeneration(this.#scope());
    await this.#options.memory.recover(memoryId, generation);
    return true;
  }

  async #archiveMemory(memoryId: MemoryId): Promise<void> {
    const generation = await this.#options.book.directGeneration(this.#scope());
    try {
      await this.#options.memory.archive(memoryId, generation);
    } catch (error) {
      if (
        error instanceof ApplicationPortError &&
        (error.code === PORT_ERROR_CODES.INVALID_OPERATION ||
          error.code === PORT_ERROR_CODES.NOT_FOUND)
      )
        return;
      throw new OwnerRuleError("RULE_UNAVAILABLE", "规则记忆没能归档，请再撤销一次");
    }
  }

  async quietHours(): Promise<QuietHoursState> {
    return (await this.#quietHoursState()).state;
  }

  async #quietHoursState(): Promise<{
    readonly state: QuietHoursState;
    readonly params: PushQuietParameters | undefined;
  }> {
    const rows = (await this.#options.rules.list({ ...this.#scope(), includeRetired: false }))
      .filter((row) => summaryOf(row.parameters).type === QUIET_HOURS_RULE_TYPE)
      .sort((left, right) => left.ruleId.localeCompare(right.ruleId, "en"));
    const version = hash(
      canonicalJson(rows.map(({ ruleId, revision, status }) => [ruleId, revision, status])),
    ).slice(0, 32);
    const rules = rows.map((row) => ({
      ruleId: row.ruleId,
      summary: summaryOf(row.parameters).summary,
    }));
    const enforced = rows.filter((row) => ruleIsEnforced(row.status));
    const [only] = enforced;
    if (!only)
      return {
        state: Object.freeze({
          version,
          editable: true,
          enabled: false,
          start: null,
          end: null,
          classes: [],
          rules,
        }),
        params: undefined,
      };
    const params = quietParams(only.parameters);
    const periods = params?.periods ?? [];
    const [period] = periods;
    const single =
      enforced.length === 1 &&
      periods.length === 1 &&
      period !== undefined &&
      everyDay(period.days);
    const classes = enforced.length === 1 && params ? pushQuietClassesOf(params) : [];
    return {
      state: Object.freeze({
        version,
        editable: single,
        enabled: true,
        start: single ? period.start : null,
        end: single ? period.end : null,
        classes,
        rules,
      }),
      params,
    };
  }

  setQuietHours(input: {
    readonly enabled: boolean;
    readonly start: string;
    readonly end: string;
    readonly expectedVersion: string;
  }): Promise<QuietHoursState> {
    const run = this.#quietHoursWrites.then(() => this.#writeQuietHours(input));
    this.#quietHoursWrites = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async #writeQuietHours(input: {
    readonly enabled: boolean;
    readonly start: string;
    readonly end: string;
    readonly expectedVersion: string;
  }): Promise<QuietHoursState> {
    const { state: current, params } = await this.#quietHoursState();
    if (current.version !== input.expectedVersion)
      throw new OwnerRuleError("RULE_CONFLICT", "安静时段已经在别处改过，请刷新再改");
    if (!current.editable)
      throw new OwnerRuleError("RULE_UNAVAILABLE", "现在有不止一段安静时段，只能在聊天里改");
    if (input.enabled) {
      if (!CLOCK.test(input.start) || !CLOCK.test(input.end) || input.start === input.end)
        throw new OwnerRuleError("RULE_INPUT_INVALID", "start/end");
      const named = params ? params.classes : PUSH_QUIET_CLASSES;
      const covered = pushQuietClassesOf({ periods: [], ...(named ? { classes: named } : {}) });
      const summary =
        covered.length === PUSH_QUIET_CLASSES.length
          ? `每天 ${input.start} 到 ${input.end} 不推送，要你同意的事照常推送`
          : `每天 ${input.start} 到 ${input.end} 不推送${covered.map((name) => PUSH_QUIET_CLASS_LABELS[name]).join("、")}`;
      const receipt = await this.#activate(
        {
          key: `${QUIET_HOURS_SOURCE}:${input.start}-${input.end}:${named?.join(",") ?? "default"}`,
          type: QUIET_HOURS_RULE_TYPE,
          params: {
            periods: [{ days: [...QUIET_HOURS_DAYS], start: input.start, end: input.end }],
            ...(named ? { classes: [...named] } : {}),
          },
          summary,
          quote: `在通知设置里设定：${summary}`,
          threadId: null,
          source: QUIET_HOURS_SOURCE,
        },
        null,
      );
      for (const { ruleId } of current.rules)
        if (ruleId !== receipt.ruleId) await this.undo(ruleId);
    } else for (const { ruleId } of current.rules) await this.undo(ruleId);
    return this.quietHours();
  }

  async describeAction(input: {
    readonly key?: string;
    readonly ruleId?: string;
  }): Promise<{ readonly text: string; readonly live: boolean } | undefined> {
    const ruleId =
      input.ruleId ??
      (input.key === undefined
        ? undefined
        : `${OWNER_RULE_ID_PREFIX}${hash(input.key).slice(0, 24)}`);
    if (ruleId === undefined || !ruleId.startsWith(OWNER_RULE_ID_PREFIX) || ruleId.length > 64)
      return undefined;
    const rule = await this.#options.rules.read({ ...this.#scope(), ruleId });
    if (rule) {
      const { summary } = summaryOf(rule.parameters);
      return summary.length > 0 ? { text: summary, live: rule.status !== "retired" } : undefined;
    }
    if (input.key === undefined) return undefined;
    const memory = await this.#options.memories.read(`memory:rule:${input.key}` as MemoryId);
    if (!memory) return undefined;
    const text = await this.#readText(memory.contentRef);
    return text === undefined ? undefined : { text, live: memory.status === "active" };
  }

  async planUndoCreate(key: string, settledAt: string): Promise<ActionUndoPlan> {
    const ruleId = `${OWNER_RULE_ID_PREFIX}${hash(key).slice(0, 24)}`;
    const rule = await this.#options.rules.read({ ...this.#scope(), ruleId });
    if (rule) {
      if (rule.status === "retired") return "gone";
      if (rule.updatedAt > settledAt) return "changed";
      return {
        apply: async () => {
          await this.undo(ruleId);
          return "undone";
        },
      };
    }
    const memoryId = `memory:rule:${key}` as MemoryId;
    const memory = await this.#options.memories.read(memoryId);
    if (memory?.status !== "active") return "gone";
    if (memory.updatedAt > settledAt) return "changed";
    return {
      apply: async () => {
        await this.#archiveMemory(memoryId);
        return "undone";
      },
    };
  }

  async planUndoRevoke(ruleId: string, settledAt: string): Promise<ActionUndoPlan> {
    if (!ruleId.startsWith(OWNER_RULE_ID_PREFIX) || ruleId.length > 64) return "gone";
    const current = await this.#options.rules.read({ ...this.#scope(), ruleId });
    if (!current) return "gone";
    if (current.status !== "retired" || current.updatedAt > settledAt) return "changed";
    if (enforceableOwnerRule({ ...current, status: "active" }) === undefined) return "gone";
    const memoryId = current.sourceMemoryId as MemoryId | null;
    const source = memoryId ? await this.#options.memories.read(memoryId) : undefined;
    if (
      memoryId &&
      source?.status !== "active" &&
      source?.status !== "archived" &&
      source?.status !== "trashed"
    )
      return "gone";
    return {
      apply: async () => {
        const live = await this.#options.rules.list({ ...this.#scope(), includeRetired: false });
        if (live.length >= ACTIVE_RULE_LIMIT)
          throw new OwnerRuleError("RULE_LIMIT_REACHED", String(ACTIVE_RULE_LIMIT));
        const revived = memoryId ? await this.#reviveMemory(memoryId) : false;
        const restored = await this.#options.rules.setStatus({
          ...this.#scope(),
          ruleId,
          status: "active",
          expectedRevision: current.revision,
          reason: "owner_confirmed",
          now: this.#options.clock.now(),
        });
        if (restored) return "undone";
        if (revived && memoryId) await this.#archiveMemory(memoryId);
        return "changed";
      },
    };
  }

  async undo(ruleId: string): Promise<ListedOwnerRule> {
    if (!ruleId.startsWith(OWNER_RULE_ID_PREFIX) || ruleId.length > 64)
      throw new OwnerRuleError("RULE_NOT_FOUND");
    const current = await this.#options.rules.read({ ...this.#scope(), ruleId });
    if (!current) throw new OwnerRuleError("RULE_NOT_FOUND");
    const { type, summary } = summaryOf(current.parameters);
    if (current.sourceMemoryId) await this.#archiveMemory(current.sourceMemoryId as MemoryId);
    const latest = await this.#options.rules.read({ ...this.#scope(), ruleId });
    if (!latest) throw new OwnerRuleError("RULE_UNAVAILABLE");
    if (latest.status !== "retired") {
      const changed = await this.#options.rules.setStatus({
        ...this.#scope(),
        ruleId,
        status: "retired",
        expectedRevision: latest.revision,
        reason: "owner_undo",
        now: this.#options.clock.now(),
      });
      if (!changed) throw new OwnerRuleError("RULE_UNAVAILABLE");
    }
    return Object.freeze({
      ruleId,
      type,
      summary,
      status: "retired",
      enforced: false,
      updatedAt: this.#options.clock.now(),
      revision: latest.revision,
      sourceMemoryId: latest.sourceMemoryId,
    });
  }
}

const modelVisibleRule = ({
  revision: _revision,
  sourceMemoryId: _sourceMemoryId,
  ...rule
}: ListedOwnerRule) => rule;

export class ProductionOwnerRuleTools {
  readonly #writer: Pick<ProductionOwnerRuleWriter, "create" | "list" | "undo">;
  readonly #ownerChose: ((invocation: RuntimeToolInvocation) => Promise<boolean>) | undefined;

  constructor(
    writer: Pick<ProductionOwnerRuleWriter, "create" | "list" | "undo">,
    ownerChose?: (invocation: RuntimeToolInvocation) => Promise<boolean>,
  ) {
    this.#writer = writer;
    this.#ownerChose = ownerChose;
  }

  async run(
    invocation: RuntimeToolInvocation,
    provenance: { readonly externalOrigins?: readonly string[] } = {},
  ): Promise<unknown> {
    const args = invocation.arguments;
    const names = Object.keys(args);
    if (invocation.capabilityRef === RULE_LIST_CAPABILITY_REF) {
      if (names.length > 0) throw new OwnerRuleError("RULE_INPUT_INVALID");
      return { rules: (await this.#writer.list()).map(modelVisibleRule) };
    }
    if (invocation.capabilityRef === RULE_UNDO_CAPABILITY_REF) {
      const ruleId = args["ruleId"];
      if (typeof ruleId !== "string" || names.some((name) => name !== "ruleId"))
        throw new OwnerRuleError("RULE_INPUT_INVALID");
      return { undone: modelVisibleRule(await this.#writer.undo(ruleId)) };
    }
    if (invocation.capabilityRef !== RULE_SET_CAPABILITY_REF)
      throw new OwnerRuleError("RULE_INPUT_INVALID");
    const { quote, inferred, standing, type, params, summary } = args;
    if (
      typeof quote !== "string" ||
      typeof inferred !== "boolean" ||
      typeof standing !== "boolean" ||
      typeof type !== "string" ||
      typeof summary !== "string" ||
      names.some((name) => !SET_ARGUMENTS.includes(name))
    )
      throw new OwnerRuleError("RULE_INPUT_INVALID");
    const receipt = await this.#writer.create({
      key: ruleKeyFor(invocation.runId, invocation.toolCallId),
      quote,
      inferred,
      standing,
      type,
      params,
      summary,
      threadId: invocation.context?.threadId ?? null,
      ...((await this.#ownerChose?.(invocation)) ? { ownerChose: true } : {}),
      ...(provenance.externalOrigins?.length
        ? { externalOrigins: provenance.externalOrigins }
        : {}),
    });
    return receipt.status === "ask_owner"
      ? { ...receipt, note: TOOL_RESULT_RULE_ASK_OWNER.text }
      : receipt;
  }
}
