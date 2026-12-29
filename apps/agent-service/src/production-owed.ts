import { createHash } from "node:crypto";
import {
  type ActionUndoPlan,
  type ClockPort,
  OPEN_OWED_STATUSES,
  OWED_STATUSES,
  type OwedAsk,
  type OwedChangeState,
  type OwedRequest,
  type OwedStatus,
  type OwedStorePort,
  type OwedThing,
  type OwnerTimeZoneReader,
  ownerLocalDay,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type RunEndingReview,
  type RunEndingReviewPort,
  type RunEndingVerdict,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { conversationSpeaker } from "@himawari-agent/memory-engine";
import {
  OWED_ABILITY_EVENT,
  OWED_BOARD_EMPTY,
  OWED_BOARD_HEADER,
  OWED_BOARD_LINE,
  OWED_LOOKBACK_EVENT,
  OWED_MORE,
  OWED_RECHECK_LINE,
  OWED_RECHECK_NO_WORDS,
  OWED_RECHECK_WORDS,
  OWED_REVIEW,
  OWED_REVIEW_BACKFILL,
  OWED_REVIEW_CHANGED,
  OWED_REVIEW_CLOSED,
  OWED_REVIEW_MISSED,
  OWED_REVIEW_OTHERS,
  OWED_REVIEW_RECHECK,
  OWED_REVIEW_UNSETTLED,
  OWED_STATE_AGREED,
  OWED_STATE_ASKED,
  OWED_STATE_DOING,
  OWED_STATE_DONE,
  OWED_STATE_DROPPED,
  OWED_STATE_OUTDATED,
  OWED_STATE_RESUMED,
  renderPrompt,
  TOOL_ABILITY_LIST,
  TOOL_OWED_RECORD,
  TOOL_OWED_REVIEW_DONE,
  TOOL_OWED_UPDATE,
} from "@himawari-agent/prompt-catalog";
import { messageText } from "./owner-quotes.js";
import type { PresentAbility, ProductionAbilities } from "./production-abilities.js";
import {
  type ArgumentProblem,
  type NamedProblems,
  unknownArguments,
  wrongField,
} from "./production-action-arguments.js";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";
import type { InboxRunEvent, InboxRunRegistry } from "./production-inbox-delivery.js";
import { REVIEW_EVENT_KIND, stepsDone } from "./production-reviews.js";
import { localTime } from "./production-subthreads.js";

export const OWED_EVENT_KIND = "owed";
export const OWED_LOOKBACK_EVENT_KIND = "owed_lookback";
export const ABILITY_LIST_TOOL = "ability_list";
export const OWED_RECORD_TOOL = "owed_record";
export const OWED_UPDATE_TOOL = "owed_update";
export const OWED_REVIEW_DONE_TOOL = "owed_review_done";
export const ABILITY_LIST_CAPABILITY_REF = "owner.ability.list";
export const OWED_RECORD_CAPABILITY_REF = "owner.owed.record";
export const OWED_UPDATE_CAPABILITY_REF = "owner.owed.update";
export const OWED_REVIEW_DONE_CAPABILITY_REF = "owner.owed.review-done";
export const OWED_ID_PATTERN = /^o-[0-9a-f]{10}$/u;
const OWED_PRIORITY = 8;
const DEFAULT_INTERVAL_MS = 30_000;
const FIRST_RETRY_MS = 60_000;
const LONGEST_RETRY_MS = 6 * 60 * 60_000;
const OPEN_LIMIT = 500;
const WHAT_LIMIT = 500;
const MISSING_LIMIT = 60;
const PROGRESS_LIMIT = 1000;
const NOTE_LIMIT = 500;
const MESSAGES_LIMIT = 20;
const MESSAGE_ID_LIMIT = 256;
const LISTED_CHARACTERS = 12_000;
const REASON_LIMIT = 500;
const CLOSEST_LIMIT = 5;
const ABILITY_KEY_LIMIT = 300;
const COMMAND_KEY = "command:";
const RECORD_ARGUMENTS = [
  "what",
  "missing",
  "progress",
  "owner_messages",
  "closest",
  "why_not",
  "still_wanted",
  "item",
];
const UPDATE_ARGUMENTS = ["item", "status", "what", "missing", "progress", "note", "owner_message"];
const REVIEW_DONE_ARGUMENTS = ["recorded", "already", "kept", "note"];
const KEPT_ARGUMENTS = ["item", "why"];
const WORDS_LIMIT = 300;
const REVIEW_NOTE_LIMIT = 2000;
const LOOKBACK_REF = "past-conversations";
const FIRST_LOOKBACK = "first";
const CLOSED_OWED_STATUSES = OWED_STATUSES.filter(
  (status) => !OPEN_OWED_STATUSES.includes(status as never),
);
const UPDATE_STATUSES = ["owed", "doing", "done", "outdated", "dropped"] as const;

type Scope = Parameters<OwedStorePort["readReview"]>[0];
type Listed = OwedThing & { readonly content: OwedContent };

export interface OwedResume {
  readonly ability: string;
  readonly approvalId: string;
}

export interface OwedContent {
  readonly what: string;
  readonly missing: string;
  readonly progress: string;
  readonly note: string | null;
  readonly resume?: OwedResume;
}

export interface AgreedWait extends OwedResume {
  readonly what: string;
  readonly missing: string;
  readonly progress: string;
}

export interface OwedBack {
  readonly approvalId: string;
  readonly item: string;
  readonly times: number;
}

export type ResumeOwed = (back: OwedBack) => Promise<boolean>;

export interface OwedState extends OwedContent {
  readonly status: OwedStatus;
}

export interface OwedSaid {
  readonly text: string;
  readonly day: string;
}

export class OwedInputError extends Error {
  readonly code:
    | "OWED_INPUT_INVALID"
    | "OWED_ITEM_NOT_FOUND"
    | "OWED_MESSAGE_NOT_OWNERS"
    | "OWED_OWNER_MESSAGE_REQUIRED"
    | "OWED_REASON_REQUIRED"
    | "OWED_ABILITY_UNKNOWN"
    | "OWED_NOT_WAITING"
    | "OWED_NOT_RECORDED"
    | "OWED_NOT_CHECKED"
    | "OWED_NO_REVIEW_OPEN"
    | "OWED_ALREADY_ASKED"
    | "OWED_NOT_AGREED";

  readonly problems: readonly ArgumentProblem[];

  constructor(code: Exclude<OwedInputError["code"], "OWED_INPUT_INVALID">);
  constructor(code: "OWED_INPUT_INVALID", problems: NamedProblems);
  constructor(code: OwedInputError["code"], problems: readonly ArgumentProblem[] = []) {
    super(code);
    this.name = "OwedInputError";
    this.code = code;
    this.problems = problems;
  }
}

const wrong = (field: string, value: unknown) =>
  new OwedInputError("OWED_INPUT_INVALID", [wrongField(field, value)]);

function onlyKnown(args: Readonly<Record<string, unknown>>, known: readonly string[]): void {
  const [unknown, ...others] = unknownArguments(args, known);
  if (unknown) throw new OwedInputError("OWED_INPUT_INVALID", [unknown, ...others]);
}

export function owedToolDescriptors(): RuntimeToolDescriptor[] {
  const item = { type: "string", pattern: OWED_ID_PATTERN.source };
  const what = { type: "string", minLength: 1, maxLength: WHAT_LIMIT };
  const missing = { type: "string", minLength: 1, maxLength: MISSING_LIMIT };
  const progress = { type: "string", minLength: 1, maxLength: PROGRESS_LIMIT };
  const message = { type: "string", minLength: 1, maxLength: MESSAGE_ID_LIMIT };
  const reason = { type: "string", minLength: 1, maxLength: REASON_LIMIT };
  return [
    {
      name: ABILITY_LIST_TOOL,
      capabilityRef: ABILITY_LIST_CAPABILITY_REF,
      description: TOOL_ABILITY_LIST.text,
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: OWED_RECORD_TOOL,
      capabilityRef: OWED_RECORD_CAPABILITY_REF,
      description: TOOL_OWED_RECORD.text,
      parameters: {
        type: "object",
        properties: {
          what,
          missing,
          progress,
          owner_messages: {
            type: "array",
            items: message,
            minItems: 1,
            maxItems: MESSAGES_LIMIT,
            uniqueItems: true,
          },
          closest: {
            type: "array",
            items: { type: "string", minLength: 1, maxLength: ABILITY_KEY_LIMIT },
            minItems: 1,
            maxItems: CLOSEST_LIMIT,
            uniqueItems: true,
          },
          why_not: reason,
          still_wanted: reason,
          item,
        },
        required: [
          "what",
          "missing",
          "progress",
          "owner_messages",
          "closest",
          "why_not",
          "still_wanted",
        ],
        additionalProperties: false,
      },
    },
    {
      name: OWED_UPDATE_TOOL,
      capabilityRef: OWED_UPDATE_CAPABILITY_REF,
      description: TOOL_OWED_UPDATE.text,
      parameters: {
        type: "object",
        properties: {
          item,
          status: { type: "string", enum: [...UPDATE_STATUSES] },
          what,
          missing,
          progress,
          note: { type: "string", minLength: 1, maxLength: NOTE_LIMIT },
          owner_message: message,
        },
        required: ["item"],
        additionalProperties: false,
      },
    },
    {
      name: OWED_REVIEW_DONE_TOOL,
      capabilityRef: OWED_REVIEW_DONE_CAPABILITY_REF,
      description: TOOL_OWED_REVIEW_DONE.text,
      parameters: {
        type: "object",
        properties: {
          recorded: { type: "array", items: item, maxItems: OPEN_LIMIT, uniqueItems: true },
          already: { type: "array", items: item, maxItems: OPEN_LIMIT, uniqueItems: true },
          kept: {
            type: "array",
            items: {
              type: "object",
              properties: { item, why: reason },
              required: [...KEPT_ARGUMENTS],
              additionalProperties: false,
            },
            maxItems: OPEN_LIMIT,
          },
          note: { type: "string", minLength: 1, maxLength: REVIEW_NOTE_LIMIT },
        },
        required: ["recorded", "already", "kept", "note"],
        additionalProperties: false,
      },
    },
  ];
}

export interface ProductionOwedOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly store: OwedStorePort;
  readonly abilities: Pick<ProductionAbilities, "present">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly timeZone: OwnerTimeZoneReader;
  readonly mainThread: { readonly read: () => Promise<string | undefined> };
  readonly runs: Pick<InboxRunRegistry, "get">;
  readonly intervalMs?: number;
  readonly onFailure?: (error: unknown) => void;
}

export interface OwedOption {
  readonly item: string;
  readonly because: string;
}

function digest(value: unknown, length = 32): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);
}

function changeKey(runId: string, toolCallId: string): string {
  return `call:${digest([runId, toolCallId])}`;
}

function oneLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function textArgument(field: string, value: unknown, limit: number): string {
  if (typeof value !== "string") throw wrong(field, value);
  const trimmed = oneLine(value);
  if (trimmed.length === 0 || [...trimmed].length > limit) throw wrong(field, trimmed);
  return trimmed;
}

function itemArgument(field: string, value: unknown): string {
  if (typeof value !== "string" || !OWED_ID_PATTERN.test(value)) throw wrong(field, value);
  return value;
}

function listArgument(field: string, value: unknown): readonly unknown[] {
  if (!Array.isArray(value))
    throw new OwedInputError("OWED_INPUT_INVALID", [
      { field, problem: value === undefined ? "missing" : "not_allowed_value" },
    ]);
  if (value.length > OPEN_LIMIT) throw wrong(field, value);
  return value;
}

function itemsArgument(field: string, value: unknown): readonly string[] {
  return listArgument(field, value).map((entry) => itemArgument(field, entry));
}

function keptArgument(value: unknown): readonly string[] {
  return listArgument("kept", value).map((entry) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      Object.keys(entry).some((name) => !KEPT_ARGUMENTS.includes(name))
    )
      throw wrong("kept", value);
    const { item, why } = entry as Record<string, unknown>;
    textArgument("kept.why", why, REASON_LIMIT);
    return itemArgument("kept.item", item);
  });
}

function messageArgument(field: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MESSAGE_ID_LIMIT)
    throw wrong(field, value);
  return value;
}

function agreedItem(approvalId: string): string {
  return `o-${digest(["agreed", approvalId], 10)}`;
}

function retryDelay(revision: number): number {
  return revision <= 1
    ? 0
    : Math.min(FIRST_RETRY_MS * 2 ** Math.min(revision - 2, 20), LONGEST_RETRY_MS);
}

function listedWithin(lines: readonly string[]): string {
  const shown: string[] = [];
  let used = 0;
  for (const line of lines) {
    if (shown.length > 0 && used + line.length > LISTED_CHARACTERS) break;
    used += line.length;
    shown.push(line);
  }
  return [
    ...shown,
    ...(shown.length < lines.length
      ? [renderPrompt(OWED_MORE, { count: String(lines.length - shown.length) })]
      : []),
  ].join("\n");
}

function abilityLines(abilities: readonly PresentAbility[]): string {
  return listedWithin(abilities.map(({ key, label }) => `- ${key}：${label}`));
}

function abilityCatalog(abilities: readonly PresentAbility[]): string {
  const commands = abilities.filter(({ key }) => key.startsWith(COMMAND_KEY));
  return [
    ...abilities
      .filter(({ key }) => !key.startsWith(COMMAND_KEY))
      .map(({ key, label }) => `- ${key}：${label}`),
    ...(commands.length === 0
      ? []
      : [`- 电脑里的命令：${commands.map(({ key }) => key).join("、")}`]),
  ].join("\n");
}

function latestChange(present: readonly PresentAbility[]): number {
  return Math.max(0, ...present.map(({ changedSeq }) => changedSeq));
}

const STOP: RunEndingVerdict = Object.freeze({ goOn: null, showReply: false });

export class ProductionOwed {
  readonly #options: ProductionOwedOptions;
  #inbox: Pick<ProductionInbox, "submit"> | undefined;
  #resumeOwed: ResumeOwed | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running: Promise<unknown> | undefined;
  #stopped = true;
  #lookbackSettled = false;
  readonly #offeredSeq = new Map<string, number>();

  constructor(options: ProductionOwedOptions) {
    this.#options = options;
  }

  get #scope(): Scope {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId } as Scope;
  }

  registerSource(registry: InboxSourceRegistry): void {
    registry.register({
      kind: OWED_EVENT_KIND,
      describe: "你多了新本事，还有欠着的事",
      externalContent: false,
      fromOwner: false,
      priority: OWED_PRIORITY,
      verbatim: true,
    });
    registry.register({
      kind: OWED_LOOKBACK_EVENT_KIND,
      describe: "以前的对话还没过一遍，补上漏记的欠着的事",
      label: {
        zh: "回头看以前的对话时记下的",
        en: "Noted while looking back over past chats",
        ja: "過去の会話を見直したときに記録",
      },
      externalContent: false,
      fromOwner: false,
      priority: OWED_PRIORITY,
      verbatim: true,
    });
  }

  attach(inbox: Pick<ProductionInbox, "submit">): void {
    this.#inbox = inbox;
  }

  attachResume(resume: ResumeOwed): void {
    this.#resumeOwed = resume;
  }

  async keep({
    approvalId,
    ability,
    what,
    missing,
    progress,
  }: AgreedWait): Promise<{ readonly resumed: boolean }> {
    const id = agreedItem(approvalId);
    const key = `agreed:${digest(approvalId)}`;
    const present = new Set((await this.#options.abilities.present()).map((one) => one.key));
    const content: OwedContent = {
      what: textArgument("what", what, WHAT_LIMIT),
      missing: textArgument("missing", missing, MISSING_LIMIT),
      progress: textArgument("progress", progress, PROGRESS_LIMIT),
      note: null,
      resume: { ability, approvalId },
    };
    const kept = await this.#options.store.keep({
      ...this.#scope,
      id,
      approvalId,
      changeKey: key,
      runId: null,
      contentRef: await this.#write(key, id, content),
      now: this.#options.clock.now(),
    });
    if (kept.outcome !== "written") throw new OwedInputError("OWED_NOT_AGREED");
    return { resumed: (await this.#resume([{ ...kept.thing, content }], present)) > 0 };
  }

  async again(approvalId: string): Promise<void> {
    const thing = await this.#options.store.read({ ...this.#scope, id: agreedItem(approvalId) });
    if (thing?.status !== "doing") return;
    await this.#move(thing, "owed", "again");
  }

  async #resume(waiting: readonly Listed[], present: ReadonlySet<string>): Promise<number> {
    const now = Date.parse(this.#options.clock.now());
    let resumed = 0;
    for (const thing of waiting) {
      const { resume } = thing.content;
      if (!resume || thing.status !== "owed" || !present.has(resume.ability)) continue;
      if (now - Date.parse(thing.updatedAt) < retryDelay(thing.revision)) continue;
      if (!this.#resumeOwed) throw new Error("OWED_RESUME_NOT_READY");
      const going = await this.#resumeOwed({
        approvalId: resume.approvalId,
        item: thing.id,
        times: thing.revision,
      });
      await this.#move(thing, going ? "doing" : "outdated", "resume");
      if (going) resumed += 1;
    }
    return resumed;
  }

  async #move(thing: OwedThing, to: OwedStatus, why: "again" | "resume"): Promise<void> {
    await this.#options.store.change({
      ...this.#scope,
      id: thing.id,
      to,
      changeKey: `${why}:${thing.revision}`,
      runId: null,
      contentRef: thing.contentRef,
      ownerMessageId: null,
      now: this.#options.clock.now(),
    });
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#schedule(0);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    await this.#running?.catch(() => undefined);
  }

  #schedule(delay: number): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#running = this.lookBack()
        .then(() => this.tick())
        .catch((error: unknown) => this.#fail(error))
        .finally(() => {
          this.#running = undefined;
          this.#schedule(this.#options.intervalMs ?? DEFAULT_INTERVAL_MS);
        });
    }, delay);
    this.#timer.unref?.();
  }

  #fail(error: unknown): void {
    try {
      this.#options.onFailure?.(error);
    } catch {}
  }

  async tick(): Promise<number> {
    const { store, clock, abilities } = this.#options;
    if ((await store.list({ ...this.#scope, statuses: ["asked"], limit: 1 })).length > 0)
      await store.releaseUnsaid({ ...this.#scope, now: clock.now() });
    const present = await abilities.present();
    const inbox = this.#inbox;
    if (!inbox || present.length === 0) return 0;
    const waiting = await this.#listed(["owed"]);
    const resumed = await this.#resume(waiting, new Set(present.map(({ key }) => key)));
    const unseen = waiting.filter(
      ({ seenSeq, content }) => !content.resume && present.some(({ seq }) => seq > seenSeq),
    );
    if (unseen.length === 0) return resumed;
    const oldest = Math.min(...unseen.map(({ seenSeq }) => seenSeq));
    const fresh = present.filter(({ seq }) => seq > oldest);
    const latest = Math.max(...fresh.map(({ seq }) => seq));
    const result = await inbox.submit({
      sourceKind: OWED_EVENT_KIND,
      sourceRef: "abilities",
      sourceVersion: digest([latest, unseen.map(({ id, seenSeq }) => [id, seenSeq])]),
      summary: renderPrompt(OWED_ABILITY_EVENT, {
        abilities: abilityLines(fresh),
        things: listedWithin(await this.#lines(unseen)),
      }),
      externalContent: false,
      threadId: null,
    });
    await store.markSeen({ ...this.#scope, ids: unseen.map(({ id }) => id), seq: latest });
    return resumed + (result.accepted ? 1 : 0);
  }

  async lookBack(): Promise<boolean> {
    const inbox = this.#inbox;
    if (this.#lookbackSettled || !inbox || !(await this.#options.mainThread.read())) return false;
    if (await this.#options.store.readReview(this.#scope)) {
      this.#lookbackSettled = true;
      return false;
    }
    const present = await this.#options.abilities.present();
    if (!(await this.#options.store.spokeBeforeKeeping(this.#scope))) {
      this.#lookbackSettled = present.length > 0;
      return false;
    }
    const { accepted } = await inbox.submit({
      sourceKind: OWED_LOOKBACK_EVENT_KIND,
      sourceRef: LOOKBACK_REF,
      sourceVersion: (await this.#options.store.lastReviewedAt(this.#scope)) ?? FIRST_LOOKBACK,
      summary: renderPrompt(OWED_LOOKBACK_EVENT, {
        backfill: OWED_REVIEW_BACKFILL.text,
        closed: await this.#closed(null),
        recheck: await this.#recheck(null),
      }),
      externalContent: false,
      threadId: null,
    });
    this.#lookbackSettled = true;
    this.#offeredSeq.set(LOOKBACK_REF, latestChange(present));
    return accepted;
  }

  run(invocation: RuntimeToolInvocation): Promise<{ readonly value: unknown }> {
    if (invocation.capabilityRef === ABILITY_LIST_CAPABILITY_REF) return this.#abilities();
    if (invocation.capabilityRef === OWED_RECORD_CAPABILITY_REF) return this.#record(invocation);
    if (invocation.capabilityRef === OWED_UPDATE_CAPABILITY_REF) return this.#update(invocation);
    if (invocation.capabilityRef === OWED_REVIEW_DONE_CAPABILITY_REF)
      return this.#settle(invocation);
    throw wrong("capability", invocation.capabilityRef);
  }

  async #abilities(): Promise<{ readonly value: unknown }> {
    return { value: { abilities: abilityCatalog(await this.#options.abilities.present()) } };
  }

  #reviewsIn(runId: string): readonly InboxRunEvent[] {
    return (this.#options.runs.get(runId)?.events ?? []).filter(
      ({ sourceKind }) =>
        sourceKind === REVIEW_EVENT_KIND || sourceKind === OWED_LOOKBACK_EVENT_KIND,
    );
  }

  async #settle(invocation: RuntimeToolInvocation): Promise<{ readonly value: unknown }> {
    const args = invocation.arguments;
    onlyKnown(args, REVIEW_DONE_ARGUMENTS);
    const recorded = itemsArgument("recorded", args["recorded"]);
    const already = itemsArgument("already", args["already"]);
    const kept = keptArgument(args["kept"]);
    textArgument("note", args["note"], REVIEW_NOTE_LIMIT);
    const reviews = this.#reviewsIn(invocation.runId);
    const latest = reviews.toSorted((left, right) =>
      left.createdAt < right.createdAt ? 1 : -1,
    )[0];
    if (!latest) throw new OwedInputError("OWED_NO_REVIEW_OPEN");
    for (const id of [...already, ...kept])
      if (!(await this.#options.store.read({ ...this.#scope, id })))
        throw new OwedInputError("OWED_NOT_RECORDED");
    const record = await this.#options.store.readReview(this.#scope);
    const unchecked = await this.#unchecked(record?.lastReviewedAt ?? null);
    const accounted = new Set([...recorded, ...kept]);
    if (unchecked.some(({ id, updatedAt }) => updatedAt <= latest.createdAt && !accounted.has(id)))
      throw new OwedInputError("OWED_NOT_CHECKED");
    const outcome = await this.#options.store.settleReview({
      ...this.#scope,
      runId: invocation.runId,
      recorded,
      seq: Math.max(0, ...reviews.map(({ sourceRef }) => this.#offeredSeq.get(sourceRef) ?? 0)),
      reviewedAt: latest.createdAt,
    });
    if (outcome === "not_recorded") throw new OwedInputError("OWED_NOT_RECORDED");
    for (const { sourceRef } of reviews) this.#offeredSeq.delete(sourceRef);
    return { value: { settled: true, recorded } };
  }

  endings(others: RunEndingReviewPort | undefined): RunEndingReviewPort {
    return {
      review: async (input) =>
        (await this.#unsettled(input)) ?? (await others?.review(input)) ?? STOP,
    };
  }

  async #unsettled(input: RunEndingReview): Promise<RunEndingVerdict | undefined> {
    const { runId } = input.request;
    if (this.#reviewsIn(runId).length === 0) return undefined;
    if (input.unshownReply !== null)
      return { goOn: null, showReply: this.#options.runs.get(runId)?.answering !== true };
    if (input.stepsAtNote !== null) return undefined;
    try {
      const record = await this.#options.store.readReview(this.#scope);
      if (record?.settledByRun === runId) return undefined;
    } catch (error) {
      this.#fail(error);
      return undefined;
    }
    return { goOn: renderPrompt(OWED_REVIEW_UNSETTLED, { done: stepsDone(input.steps) }) };
  }

  async #record(invocation: RuntimeToolInvocation): Promise<{ readonly value: unknown }> {
    const args = invocation.arguments;
    onlyKnown(args, RECORD_ARGUMENTS);
    const cited = args["owner_messages"];
    if (
      !Array.isArray(cited) ||
      cited.length === 0 ||
      cited.length > MESSAGES_LIMIT ||
      new Set(cited).size !== cited.length
    )
      throw wrong("owner_messages", cited);
    const messageIds = cited.map((id) => messageArgument("owner_messages", id));
    const existing = args["item"] !== undefined;
    const agreed = existing ? await this.#agreed(itemArgument("item", args["item"])) : undefined;
    const content: OwedContent = {
      what: textArgument("what", args["what"], WHAT_LIMIT),
      missing: textArgument("missing", args["missing"], MISSING_LIMIT),
      progress: textArgument("progress", args["progress"], PROGRESS_LIMIT),
      note: null,
      ...(agreed ? { resume: agreed } : {}),
    };
    const closest = args["closest"];
    if (!Array.isArray(closest) || closest.length === 0 || closest.length > CLOSEST_LIMIT)
      throw wrong("closest", closest);
    textArgument("why_not", args["why_not"], REASON_LIMIT);
    textArgument("still_wanted", args["still_wanted"], REASON_LIMIT);
    const present = new Set((await this.#options.abilities.present()).map(({ key }) => key));
    if (closest.some((key) => !present.has(key))) throw new OwedInputError("OWED_ABILITY_UNKNOWN");
    const key = changeKey(invocation.runId, invocation.toolCallId);
    const id = existing ? itemArgument("item", args["item"]) : `o-${digest(key, 10)}`;
    const result = await this.#options.store.record({
      ...this.#scope,
      id,
      existing,
      changeKey: key,
      runId: invocation.runId,
      contentRef: await this.#write(key, id, content),
      messageIds,
      now: this.#options.clock.now(),
    });
    const thing = this.#written(result);
    return {
      value: {
        recorded: thing.id,
        missing: content.missing,
        timesRequested: thing.timesRequested,
      },
    };
  }

  async #update(invocation: RuntimeToolInvocation): Promise<{ readonly value: unknown }> {
    const args = invocation.arguments;
    onlyKnown(args, UPDATE_ARGUMENTS);
    const id = itemArgument("item", args["item"]);
    const current = await this.#options.store.read({ ...this.#scope, id });
    if (!current) throw new OwedInputError("OWED_ITEM_NOT_FOUND");
    const before = await this.content(current.contentRef);
    if (!before) throw new OwedInputError("OWED_ITEM_NOT_FOUND");
    const status = args["status"];
    if (status !== undefined && !UPDATE_STATUSES.includes(status as never))
      throw wrong("status", status);
    if (Object.keys(args).length === 1) throw wrong("status", status);
    const to = (status as OwedStatus | undefined) ?? current.status;
    const note =
      args["note"] === undefined ? undefined : textArgument("note", args["note"], NOTE_LIMIT);
    const cited =
      args["owner_message"] === undefined
        ? null
        : messageArgument("owner_message", args["owner_message"]);
    if (to === "outdated" && current.status !== "outdated" && note === undefined)
      throw new OwedInputError("OWED_REASON_REQUIRED");
    if (to !== current.status && (to === "dropped" || current.status === "dropped") && !cited)
      throw new OwedInputError("OWED_OWNER_MESSAGE_REQUIRED");
    const content: OwedContent = {
      what:
        args["what"] === undefined ? before.what : textArgument("what", args["what"], WHAT_LIMIT),
      missing:
        args["missing"] === undefined
          ? before.missing
          : textArgument("missing", args["missing"], MISSING_LIMIT),
      progress:
        args["progress"] === undefined
          ? before.progress
          : textArgument("progress", args["progress"], PROGRESS_LIMIT),
      note: note ?? (to === current.status ? before.note : null),
      ...(before.resume && (to !== "owed" || current.status === "owed")
        ? { resume: before.resume }
        : {}),
    };
    const key = changeKey(invocation.runId, invocation.toolCallId);
    const result = await this.#options.store.change({
      ...this.#scope,
      id,
      to,
      changeKey: key,
      runId: invocation.runId,
      contentRef: await this.#write(key, id, content),
      ownerMessageId: cited,
      now: this.#options.clock.now(),
    });
    const thing = this.#written(result);
    return { value: { item: thing.id, status: thing.status, missing: content.missing } };
  }

  async describeAction(input: { readonly runId: string; readonly toolCallId: string }): Promise<
    | {
        readonly now: OwedState;
        readonly before: OwedState | null;
        readonly said: OwedSaid | null;
      }
    | undefined
  > {
    const found = await this.#options.store.readChange({
      ...this.#scope,
      changeKey: changeKey(input.runId, input.toolCallId),
    });
    if (!found) return undefined;
    const state = async (at: OwedChangeState): Promise<OwedState | null> => {
      const content = await this.content(at.contentRef);
      return content ? { ...content, status: at.status } : null;
    };
    const now = await state(found);
    return now
      ? {
          now,
          before: found.before ? await state(found.before) : null,
          said: await this.#said(found.owedId),
        }
      : undefined;
  }

  async #words(request: OwedRequest): Promise<string | undefined> {
    const found = await this.#plain(request.contentRef);
    const text = found && messageText(found.contentType, found.text);
    return text ? oneLine(text) : undefined;
  }

  async #said(id: string): Promise<OwedSaid | null> {
    const requests = await this.#options.store.requests({ ...this.#scope, ids: [id] });
    const last = requests.at(-1);
    const text = last && (await this.#words(last));
    return last && text
      ? {
          text,
          day: ownerLocalDay(last.saidAt, this.#options.timeZone.at(last.saidAt)),
        }
      : null;
  }

  async planUndo(runId: string, toolCallId: string): Promise<ActionUndoPlan> {
    const key = changeKey(runId, toolCallId);
    const made = await this.#options.store.readChange({ ...this.#scope, changeKey: key });
    if (!made) return "gone";
    if (made.takenBack) return "undone";
    if (!made.latest) return "changed";
    return {
      apply: () =>
        this.#options.store.undo({
          ...this.#scope,
          changeKey: key,
          now: this.#options.clock.now(),
        }),
    };
  }

  async ask(input: {
    readonly runId: string;
    readonly setId: string;
    readonly asks: readonly (OwedOption & { readonly optionId: string })[];
  }): Promise<void> {
    if (input.asks.length === 0) return;
    const present = new Set((await this.#options.abilities.present()).map(({ key }) => key));
    if (input.asks.some(({ because }) => !present.has(because)))
      throw new OwedInputError("OWED_ABILITY_UNKNOWN");
    for (const { item } of input.asks)
      if (await this.#agreed(item)) throw new OwedInputError("OWED_NOT_WAITING");
    const result = await this.#options.store.ask({
      ...this.#scope,
      runId: input.runId,
      setId: input.setId,
      asks: input.asks.map(({ item, because, optionId }) => ({
        owedId: item,
        abilityKey: because,
        optionId,
      })),
      now: this.#options.clock.now(),
    });
    switch (result.outcome) {
      case "asked":
        return;
      case "not_found":
        throw new OwedInputError("OWED_ITEM_NOT_FOUND");
      case "not_waiting":
        throw new OwedInputError("OWED_NOT_WAITING");
      case "ability_unknown":
        throw new OwedInputError("OWED_ABILITY_UNKNOWN");
      case "already_asked":
        throw new OwedInputError("OWED_ALREADY_ASKED");
    }
  }

  async chose(input: {
    readonly setId: string;
    readonly optionId: string | null;
    readonly key: string;
  }): Promise<void> {
    await this.#options.store.chose({
      ...this.#scope,
      setId: input.setId,
      optionId: input.optionId,
      changeKey: `choice:${input.key}`,
      now: this.#options.clock.now(),
    });
  }

  async awaitingAnswer(item: string): Promise<boolean> {
    return (await this.#options.store.read({ ...this.#scope, id: item }))?.status === "asked";
  }

  async mayTell(run: {
    readonly runId: string;
    readonly events: readonly { readonly sourceKind: string }[];
  }): Promise<boolean> {
    return (
      run.events.some(({ sourceKind }) => sourceKind !== OWED_EVENT_KIND) ||
      (await this.#options.store.askedInRun({ ...this.#scope, runId: run.runId }))
    );
  }

  async board(threadId: string): Promise<string | undefined> {
    const main = await this.#options.mainThread.read();
    if (!main || main !== threadId) return undefined;
    const open = await this.#listed(OPEN_OWED_STATUSES);
    return open.length === 0
      ? OWED_BOARD_EMPTY.text
      : [OWED_BOARD_HEADER.text, listedWithin(await this.#lines(open))].join("\n");
  }

  async review(sourceRef: string): Promise<string> {
    const { store, abilities, timeZone } = this.#options;
    const [record, present, open] = await Promise.all([
      store.readReview(this.#scope),
      abilities.present(),
      this.#listed(OPEN_OWED_STATUSES),
    ]);
    const changed = record
      ? present.filter(({ seq, changedSeq }) => changedSeq > record.reviewedSeq && changedSeq > seq)
      : [];
    this.#offeredSeq.set(sourceRef, latestChange(present));
    return renderPrompt(OWED_REVIEW, {
      missed: record
        ? renderPrompt(OWED_REVIEW_MISSED, {
            since: localTime(record.lastReviewedAt, timeZone.current()),
          })
        : OWED_REVIEW_BACKFILL.text,
      closed: await this.#closed(record?.lastReviewedAt ?? null),
      recheck: await this.#recheck(record?.lastReviewedAt ?? null),
      others: open.length === 0 ? "" : OWED_REVIEW_OTHERS.text,
      changed:
        open.length === 0 || changed.length === 0
          ? ""
          : renderPrompt(OWED_REVIEW_CHANGED, { abilities: abilityLines(changed) }),
    });
  }

  async #agreed(id: string): Promise<OwedResume | undefined> {
    const thing = await this.#options.store.read({ ...this.#scope, id });
    if (!thing || !OPEN_OWED_STATUSES.some((status) => status === thing.status)) return undefined;
    return (await this.content(thing.contentRef))?.resume;
  }

  async #unchecked(since: string | null): Promise<readonly Listed[]> {
    return (
      await this.#withContent(await this.#options.store.unchecked({ ...this.#scope, since }))
    ).filter(({ content }) => !content.resume);
  }

  async #recheck(since: string | null): Promise<string> {
    const things = await this.#unchecked(since);
    if (things.length === 0) return "";
    const requests = await this.#options.store.requests({
      ...this.#scope,
      ids: things.map(({ id }) => id),
    });
    const lines: string[] = [];
    for (const { id, content } of things) {
      const said: string[] = [];
      for (const request of requests.filter(({ owedId }) => owedId === id)) {
        const text = await this.#words(request);
        if (text)
          said.push(
            renderPrompt(OWED_RECHECK_WORDS, {
              day: ownerLocalDay(request.saidAt, this.#options.timeZone.at(request.saidAt)),
              speaker: conversationSpeaker({ role: "owner", messageId: request.messageId }),
              text: [...text].slice(0, WORDS_LIMIT).join(""),
            }),
          );
      }
      lines.push(
        renderPrompt(OWED_RECHECK_LINE, {
          item: id,
          what: content.what,
          missing: content.missing,
          said: said.length === 0 ? OWED_RECHECK_NO_WORDS.text : said.join("；"),
        }),
      );
    }
    return renderPrompt(OWED_REVIEW_RECHECK, { things: lines.join("\n") });
  }

  async #closed(since: string | null): Promise<string> {
    const things = (await this.#listed(CLOSED_OWED_STATUSES)).filter(
      ({ updatedAt }) => since === null || updatedAt > since,
    );
    return things.length === 0
      ? ""
      : renderPrompt(OWED_REVIEW_CLOSED, { things: listedWithin(await this.#lines(things)) });
  }

  #written(result: Awaited<ReturnType<OwedStorePort["record"]>>): OwedThing {
    if (result.outcome === "written") return result.thing;
    throw new OwedInputError(
      result.outcome === "not_found" ? "OWED_ITEM_NOT_FOUND" : "OWED_MESSAGE_NOT_OWNERS",
    );
  }

  async #listed(statuses: readonly OwedStatus[]): Promise<readonly Listed[]> {
    const things = await this.#options.store.list({
      ...this.#scope,
      statuses,
      limit: OPEN_LIMIT,
    });
    return this.#withContent(things);
  }

  async #withContent(things: readonly OwedThing[]): Promise<readonly Listed[]> {
    const listed: Listed[] = [];
    for (const thing of things) {
      const content = await this.content(thing.contentRef);
      if (content) listed.push({ ...thing, content });
    }
    return listed;
  }

  async #lines(things: readonly Listed[]): Promise<readonly string[]> {
    const ids = things.map(({ id }) => id);
    const [requests, asks] = await Promise.all([
      this.#options.store.requests({ ...this.#scope, ids }),
      this.#options.store.asks({ ...this.#scope, ids }),
    ]);
    const last = new Map(requests.map(({ owedId, saidAt }) => [owedId, saidAt]));
    return things.map(({ id, status, content, timesRequested, createdAt }) => {
      const at = last.get(id) ?? createdAt;
      return renderPrompt(OWED_BOARD_LINE, {
        item: id,
        what: content.what,
        missing: content.missing,
        times: String(timesRequested),
        last: ownerLocalDay(at, this.#options.timeZone.at(at)),
        progress: content.progress,
        state: this.#state(
          status,
          asks.filter(({ owedId }) => owedId === id),
          content.resume !== undefined,
        ),
      });
    });
  }

  #state(status: OwedStatus, asks: readonly OwedAsk[], agreed: boolean): string {
    switch (status) {
      case "owed":
        return agreed ? OWED_STATE_AGREED.text : "";
      case "asked":
        return agreed
          ? OWED_STATE_AGREED.text
          : renderPrompt(OWED_STATE_ASKED, {
              abilities: asks.map(({ abilityKey }) => abilityKey).join("、"),
            });
      case "doing":
        return (agreed ? OWED_STATE_RESUMED : OWED_STATE_DOING).text;
      case "done":
        return OWED_STATE_DONE.text;
      case "dropped":
        return OWED_STATE_DROPPED.text;
      case "outdated":
        return OWED_STATE_OUTDATED.text;
    }
  }

  async #write(key: string, id: string, content: OwedContent): Promise<string> {
    const { payloads, protector, clock } = this.#options;
    const ref = `owed-content:${digest([key, id])}`;
    if (await payloads.get(ref as never)) return ref;
    await payloads.put(
      await protector.protect({
        ownerId: this.#options.ownerId as never,
        agentId: this.#options.agentId as never,
        ref,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(JSON.stringify(content)),
        createdAt: clock.now(),
      }),
    );
    return ref;
  }

  async #plain(
    ref: string,
  ): Promise<{ readonly contentType: string; readonly text: string } | undefined> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) return undefined;
    const plain = await this.#options.protector.unprotect({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      payload,
    } as never);
    return {
      contentType: payload.contentType,
      text: new TextDecoder("utf-8", { fatal: true }).decode(plain),
    };
  }

  async content(ref: string): Promise<OwedContent | undefined> {
    const found = await this.#plain(ref);
    return found && (JSON.parse(found.text) as OwedContent);
  }
}
