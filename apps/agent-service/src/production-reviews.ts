import { createHash } from "node:crypto";
import type {
  ClockPort,
  LapsedMainThreadReviews,
  MainThreadReview,
  MainThreadReviewStorePort,
  OwnerTimeZoneReader,
  PayloadProtectorPort,
  PayloadStorePort,
  RunEndingReview,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import {
  OWED_REVIEW_UNSETTLED_NONE,
  REVIEW_BOARD_HEADER,
  REVIEW_BOARD_LINE,
  REVIEW_BOARD_NONE,
  REVIEW_BOARD_PAUSED,
  REVIEW_BOARD_WHOLE,
  REVIEW_CARRIED_ON_BASIS,
  REVIEW_DUE_EVENT,
  REVIEW_FOCUS_ABOUT,
  REVIEW_FOCUS_WHOLE,
  REVIEW_LAUNCH_BASIS,
  REVIEW_RULES,
  REVIEW_TASK_WHOLE,
  renderPrompt,
  TIMER_SCHEDULE_ONCE,
  TOOL_REVIEW_SCHEDULE,
} from "@himawari-agent/prompt-catalog";
import {
  type ArgumentProblem,
  type NamedProblems,
  unknownArguments,
  wrongField,
} from "./production-action-arguments.js";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";
import type { ProductionOwed } from "./production-owed.js";
import { localTime } from "./production-subthreads.js";

export const REVIEW_EVENT_KIND = "review";
export const REVIEW_SCHEDULE_TOOL = "review_schedule";
export const REVIEW_CAPABILITY_REF = "owner.review";
export const REVIEW_ID_PREFIX = "review:";
const REVIEW_PRIORITY = 8;
const DEFAULT_INTERVAL_MS = 10_000;
const DUE_BATCH = 50;
const BOARD_LIMIT = 30;
const LIST_LIMIT = 200;
const AT_LIMIT = 40;
const ABOUT_LIMIT = 2000;
const BASIS_LIMIT = 2000;
const TASK_LIMIT = 4000;
const BOARD_ABOUT_LIMIT = 200;
const ARGUMENTS = ["at", "about", "basis"];
const AT_OFFSET = /(Z|[+-]\d{2}:\d{2})$/u;

type Scope = Parameters<MainThreadReviewStorePort["listOpen"]>[0];

export class ReviewInputError extends Error {
  readonly code: "REVIEW_INPUT_INVALID" | "REVIEW_TIME_NOT_FUTURE";

  readonly problems: readonly ArgumentProblem[];

  constructor(code: ReviewInputError["code"], problems: NamedProblems) {
    super(code);
    this.name = "ReviewInputError";
    this.code = code;
    this.problems = problems;
  }
}

export function reviewScheduleDescriptor(): RuntimeToolDescriptor {
  return {
    name: REVIEW_SCHEDULE_TOOL,
    capabilityRef: REVIEW_CAPABILITY_REF,
    description: TOOL_REVIEW_SCHEDULE.text,
    parameters: {
      type: "object",
      properties: {
        at: { type: "string", minLength: 1, maxLength: AT_LIMIT },
        about: { type: "string", minLength: 1, maxLength: ABOUT_LIMIT },
        basis: { type: "string", minLength: 1, maxLength: BASIS_LIMIT },
      },
      required: ["at", "basis"],
      additionalProperties: false,
    },
  };
}

export interface ReviewTimerRow {
  readonly timerId: string;
  readonly kind: "follow_up";
  readonly title: null;
  readonly task: string;
  readonly ownerWords: string;
  readonly schedule: string;
  readonly repeats: null;
  readonly createdBy: "self";
  readonly status: "active" | "paused";
  readonly nextAt: string;
  readonly lastAt: null;
  readonly runCount: 0;
  readonly spentMicros: 0;
  readonly runBudgetMicros: null;
  readonly lastResult: null;
  readonly createdAt: string;
  readonly condition: null;
  readonly checkEveryMinutes: null;
}

export interface ProductionReviewsOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly store: MainThreadReviewStorePort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly timeZone: OwnerTimeZoneReader;
  readonly mainThread: { readonly read: () => Promise<string | undefined> };
  readonly rules?: () => Promise<readonly string[]>;
  readonly owed?: Pick<ProductionOwed, "review">;
  readonly intervalMs?: number;
  readonly onFailure?: (error: unknown) => void;
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
}

function oneLine(value: string, limit: number): string {
  const characters = [...value.replace(/\s+/gu, " ").trim()];
  return characters.length <= limit
    ? characters.join("")
    : `${characters.slice(0, limit - 1).join("")}…`;
}

const wrong = (field: string, value: unknown) =>
  new ReviewInputError("REVIEW_INPUT_INVALID", [wrongField(field, value)]);

function textArgument(field: string, value: unknown, limit: number): string {
  if (typeof value !== "string") throw wrong(field, value);
  const trimmed = value.trim();
  if (trimmed.length === 0 || [...trimmed].length > limit) throw wrong(field, trimmed);
  return trimmed;
}

export function stepsDone(steps: RunEndingReview["steps"]): string {
  const done = new Map<string, number>();
  for (const { name, outcome } of steps)
    if (outcome === "succeeded") done.set(name, (done.get(name) ?? 0) + 1);
  return done.size === 0
    ? OWED_REVIEW_UNSETTLED_NONE.text
    : [...done].map(([name, times]) => `${name} ${times} 次`).join("、");
}

function ownPaceMs(lapsed: LapsedMainThreadReviews): number {
  const until = lapsed.lastOwnFiredAt ?? lapsed.last.firedAt ?? lapsed.last.dueAt;
  const span = Date.parse(until) - Date.parse(lapsed.firstCreatedAt);
  return Math.max(0, span) / Math.max(1, lapsed.ownCount);
}

export class ProductionReviews {
  readonly #options: ProductionReviewsOptions;
  #inbox: Pick<ProductionInbox, "submit"> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running: Promise<unknown> | undefined;
  #stopped = true;

  constructor(options: ProductionReviewsOptions) {
    this.#options = options;
  }

  get #scope(): Scope {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId } as Scope;
  }

  registerSource(registry: InboxSourceRegistry): void {
    registry.register({
      kind: REVIEW_EVENT_KIND,
      describe: "你给自己定的回顾到了",
      label: {
        zh: "Himawari 回顾时自己做的",
        en: "Himawari did it during a review",
        ja: "Himawari が振り返りの中で行った",
      },
      externalContent: false,
      fromOwner: false,
      priority: REVIEW_PRIORITY,
      verbatim: true,
    });
  }

  attach(inbox: Pick<ProductionInbox, "submit">): void {
    this.#inbox = inbox;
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
      this.#running = this.tick()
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
    const inbox = this.#inbox;
    if (!inbox) return 0;
    const now = this.#options.clock.now();
    await this.#carryOn(now);
    const due = await this.#options.store.listDue({ ...this.#scope, now, limit: DUE_BATCH });
    let submitted = 0;
    for (const review of due) {
      const basis = await this.#basis(review);
      if (basis === undefined) continue;
      const about = review.aboutRef ? await this.#text(review.aboutRef) : undefined;
      const owed = await this.#options.owed?.review(review.id);
      const result = await inbox.submit({
        sourceKind: REVIEW_EVENT_KIND,
        sourceRef: review.id,
        sourceVersion: review.dueAt,
        summary: await this.#event({
          due: localTime(review.dueAt, this.#options.timeZone.current()),
          basis,
          about,
          owed: owed ?? "",
        }),
        externalContent: false,
        threadId: null,
      });
      if (!result.accepted) continue;
      await this.#options.store.change({ ...this.#scope, id: review.id, to: "fired", now });
      submitted += 1;
    }
    return submitted;
  }

  async #carryOn(now: string): Promise<void> {
    const lapsed = await this.#options.store.readLapsed(this.#scope);
    if (!lapsed) return;
    const { last } = lapsed;
    const lastWasCarriedOn = last.setBy === "himawari" && last.createdByRunId === null;
    const nextAt = lastWasCarriedOn
      ? Date.parse(last.firedAt ?? last.dueAt) + ownPaceMs(lapsed)
      : Date.parse(now);
    const key = digest(["carried-on", last.id]);
    const basisRef = `review-basis:${key}`;
    await this.#write(
      basisRef,
      renderPrompt(REVIEW_CARRIED_ON_BASIS, {
        last: localTime(last.dueAt, this.#options.timeZone.current()),
      }),
    );
    await this.#options.store.create({
      ...this.#scope,
      id: `${REVIEW_ID_PREFIX}${key}`,
      dueAt: new Date(Math.max(Date.parse(now), nextAt)).toISOString(),
      aboutRef: lastWasCarriedOn ? null : last.aboutRef,
      basisRef,
      createdByRunId: null,
      now,
    });
  }

  async #event(input: {
    readonly due: string;
    readonly basis: string;
    readonly about: string | undefined;
    readonly owed: string;
  }): Promise<string> {
    const rules = (await this.#options.rules?.()) ?? [];
    return renderPrompt(REVIEW_DUE_EVENT, {
      due: input.due,
      basis: input.basis,
      focus:
        input.about === undefined
          ? REVIEW_FOCUS_WHOLE.text
          : renderPrompt(REVIEW_FOCUS_ABOUT, { about: input.about }),
      owed: input.owed,
      rules:
        rules.length === 0
          ? ""
          : renderPrompt(REVIEW_RULES, { rules: rules.map((rule) => `- ${rule}`).join("\n") }),
    });
  }

  async run(invocation: RuntimeToolInvocation): Promise<{ readonly value: unknown }> {
    const args = invocation.arguments;
    const [unknown, ...others] = unknownArguments(args, ARGUMENTS);
    if (unknown) throw new ReviewInputError("REVIEW_INPUT_INVALID", [unknown, ...others]);
    const at = args["at"];
    if (typeof at !== "string" || at.length > AT_LIMIT || !AT_OFFSET.test(at))
      throw wrong("at", at);
    const parsed = Date.parse(at);
    if (!Number.isFinite(parsed)) throw wrong("at", at);
    const now = this.#options.clock.now();
    if (parsed <= Date.parse(now))
      throw new ReviewInputError("REVIEW_TIME_NOT_FUTURE", [wrongField("at", at)]);
    const basis = textArgument("basis", args["basis"], BASIS_LIMIT);
    const about =
      args["about"] === undefined ? undefined : textArgument("about", args["about"], ABOUT_LIMIT);
    const key = digest([invocation.runId, invocation.toolCallId]);
    const id = `${REVIEW_ID_PREFIX}${key}`;
    const basisRef = `review-basis:${key}`;
    await this.#write(basisRef, basis);
    const aboutRef = about === undefined ? null : `review-about:${key}`;
    if (aboutRef !== null && about !== undefined) await this.#write(aboutRef, about);
    const review = await this.#options.store.create({
      ...this.#scope,
      id,
      dueAt: new Date(parsed).toISOString(),
      aboutRef,
      basisRef,
      createdByRunId: invocation.runId,
      now,
    });
    return {
      value: {
        review: review.id,
        at: localTime(review.dueAt, this.#options.timeZone.current()),
        status: review.status,
      },
    };
  }

  async board(threadId: string): Promise<string | undefined> {
    const main = await this.#options.mainThread.read();
    if (!main || main !== threadId) return undefined;
    const open = await this.#options.store.listOpen({ ...this.#scope, limit: BOARD_LIMIT });
    if (open.length === 0) return REVIEW_BOARD_NONE.text;
    const lines: string[] = [];
    for (const review of open) {
      const about = review.aboutRef ? await this.#text(review.aboutRef) : undefined;
      lines.push(
        renderPrompt(REVIEW_BOARD_LINE, {
          due: localTime(review.dueAt, this.#options.timeZone.current()),
          about: about === undefined ? REVIEW_BOARD_WHOLE.text : oneLine(about, BOARD_ABOUT_LIMIT),
          paused: review.status === "paused" ? REVIEW_BOARD_PAUSED.text : "",
        }),
      );
    }
    return [REVIEW_BOARD_HEADER.text, ...lines].join("\n");
  }

  async timers(): Promise<readonly ReviewTimerRow[]> {
    const open = await this.#options.store.listOpen({ ...this.#scope, limit: LIST_LIMIT });
    const rows: ReviewTimerRow[] = [];
    for (const review of open) {
      const basis = await this.#basis(review);
      if (basis === undefined) continue;
      const about = review.aboutRef ? await this.#text(review.aboutRef) : undefined;
      rows.push({
        timerId: review.id,
        kind: "follow_up",
        title: null,
        task: [...(about ?? REVIEW_TASK_WHOLE.text)].slice(0, TASK_LIMIT).join(""),
        ownerWords: [...basis].slice(0, TASK_LIMIT).join(""),
        schedule: renderPrompt(TIMER_SCHEDULE_ONCE, {
          at: localTime(review.dueAt, this.#options.timeZone.current()),
        }),
        repeats: null,
        createdBy: "self",
        status: review.status === "paused" ? "paused" : "active",
        nextAt: review.dueAt,
        lastAt: null,
        runCount: 0,
        spentMicros: 0,
        runBudgetMicros: null,
        lastResult: null,
        createdAt: review.createdAt,
        condition: null,
        checkEveryMinutes: null,
      });
    }
    return rows;
  }

  async change(
    id: string,
    action: "pause" | "resume" | "cancel",
  ): Promise<MainThreadReview | undefined> {
    return this.#options.store.change({
      ...this.#scope,
      id,
      to: action === "pause" ? "paused" : action === "resume" ? "active" : "cancelled",
      now: this.#options.clock.now(),
    });
  }

  async #write(ref: string, text: string): Promise<void> {
    const { payloads, protector, clock } = this.#options;
    if (await payloads.get(ref as never)) return;
    await payloads.put(
      await protector.protect({
        ownerId: this.#options.ownerId as never,
        agentId: this.#options.agentId as never,
        ref,
        contentType: "text/plain",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(text),
        createdAt: clock.now(),
      }),
    );
  }

  async #basis(review: MainThreadReview): Promise<string | undefined> {
    if (review.setBy === "launch") return REVIEW_LAUNCH_BASIS.text;
    return review.basisRef === null ? undefined : this.#text(review.basisRef);
  }

  async #text(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) return undefined;
    return new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#options.protector.unprotect({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        payload,
      } as never),
    );
  }
}
