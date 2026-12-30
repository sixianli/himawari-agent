import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  ApplicationPortError,
  type ClockPort,
  type MemoryReminder,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";
import type {
  GatewayV2Command,
  GatewayV2Query,
  GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import {
  renderPrompt,
  TIMER_SCHEDULE_ONCE,
  TIMER_SCHEDULE_YEARLY,
} from "@himawari-agent/prompt-catalog";
import type { ProductionReminderWriter } from "./production-reminder-writer.js";
import { type ProductionReviews, REVIEW_ID_PREFIX } from "./production-reviews.js";
import { localTime, type ProductionSubthreads } from "./production-subthreads.js";

export const PRODUCTION_TIMER_OPERATIONS = Object.freeze(["timers.read", "timers.change"] as const);

type TimersCommand = Extract<GatewayV2Command, { type: "timers.change" }>;
const TASK_LIMIT = 4000;
const RESULT_LIMIT = 2000;
const CONDITION_LIMIT = 2000;
const TIMER_PREFIX = "timer:";

function clip(value: string, limit: number): string {
  return [...value].slice(0, limit).join("");
}

export interface TimerReminders {
  readonly writer: Pick<ProductionReminderWriter, "list" | "cancel">;
  readonly read: (id: string) => Promise<MemoryReminder | undefined>;
}

type TimerSubthreads = Pick<
  ProductionSubthreads,
  "listTimers" | "pauseTimer" | "resumeTimer" | "cancelTimer" | "conditions"
>;

const CONDITION_PREFIX = "c-";
const CONDITION_STATUS = {
  waiting: "active",
  done: "finished",
  stopped: "cancelled",
  expired: "finished",
} as const;

export class ProductionTimerControl {
  readonly #subthreads: TimerSubthreads;
  readonly #scope: { readonly ownerId: string; readonly agentId: string };
  readonly #clock: ClockPort;
  readonly #reminders: TimerReminders | undefined;
  readonly #timeZone: OwnerTimeZoneReader;
  readonly #reviews: Pick<ProductionReviews, "timers" | "change"> | undefined;

  constructor(options: {
    readonly reminders?: TimerReminders;
    readonly reviews?: Pick<ProductionReviews, "timers" | "change">;
    readonly timeZone: OwnerTimeZoneReader;
    readonly subthreads: TimerSubthreads;
    readonly scope: { readonly ownerId: string; readonly agentId: string };
    readonly clock: ClockPort;
  }) {
    this.#subthreads = options.subthreads;
    this.#scope = options.scope;
    this.#clock = options.clock;
    this.#reminders = options.reminders;
    this.#reviews = options.reviews;
    this.#timeZone = options.timeZone;
  }

  async #reminderRows() {
    if (!this.#reminders) return [];
    const { reminders } = await this.#reminders.writer.list();
    const rows = [];
    for (const reminder of reminders) {
      const stored = await this.#reminders.read(reminder.reminderId);
      if (!stored) continue;
      const at = localTime(reminder.remindAt, this.#timeZone.current());
      rows.push({
        timerId: reminder.reminderId,
        kind: "reminder",
        title: reminder.title,
        task: clip(reminder.text, TASK_LIMIT) || "-",
        ownerWords: null,
        schedule:
          reminder.repeat === "yearly"
            ? renderPrompt(TIMER_SCHEDULE_YEARLY, { at })
            : renderPrompt(TIMER_SCHEDULE_ONCE, { at }),
        repeats: reminder.repeat === "yearly" ? { every: "year", minutes: null } : null,
        createdBy: stored.createdBy,
        status: "active",
        nextAt: reminder.remindAt,
        lastAt: null,
        runCount: 0,
        spentMicros: 0,
        runBudgetMicros: null,
        lastResult: null,
        createdAt: stored.createdAt,
        condition: null,
        checkEveryMinutes: null,
      });
    }
    return rows;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    if (query.type !== "timers.read") throw new Error("TIMER_OPERATION_NOT_INSTALLED");
    const conditions = await this.#subthreads.conditions.list();
    const checking = new Set(conditions.map(({ task }) => task.timerId).filter(Boolean));
    const all = await this.#subthreads.listTimers();
    const views = all.filter(({ timer }) => !checking.has(timer.id));
    const spent = new Map(all.map(({ timer, spentMicros }) => [timer.id, spentMicros]));
    return {
      ...query,
      kind: "snapshot",
      type: "timers.snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
      payload: {
        timers: [
          ...views.map(
            ({ timer, title, task, ownerWords, lastResult, schedule, repeats, spentMicros }) => ({
              timerId: timer.id,
              kind: timer.schedule["kind"] === "one_shot" ? "follow_up" : "recurring",
              title,
              task: clip(task, TASK_LIMIT) || "-",
              ownerWords: ownerWords ? clip(ownerWords, TASK_LIMIT) : null,
              schedule,
              repeats,
              createdBy: timer.createdBy,
              status: timer.status,
              nextAt: timer.status === "active" || timer.status === "paused" ? timer.nextAt : null,
              lastAt: timer.lastScheduledAt,
              runCount: timer.runCount,
              spentMicros,
              runBudgetMicros: timer.runBudgetMicros,
              lastResult: lastResult
                ? { text: clip(lastResult.text, RESULT_LIMIT) || "-", at: lastResult.at }
                : null,
              createdAt: timer.createdAt,
              condition: null,
              checkEveryMinutes: null,
            }),
          ),
          ...conditions.map(({ task, condition, action, ownerWords, lastMet, timer }) => {
            const interval = timer?.schedule["intervalMs"];
            const status = CONDITION_STATUS[task.status];
            return {
              timerId: task.id,
              kind: "condition",
              title: task.title,
              task: clip(action, TASK_LIMIT) || "-",
              ownerWords: ownerWords ? clip(ownerWords, TASK_LIMIT) : null,
              schedule: "-",
              repeats: null,
              createdBy: task.createdBy,
              status,
              nextAt: status === "active" && timer?.status === "active" ? timer.nextAt : null,
              lastAt: task.lastCheckedAt ?? timer?.lastScheduledAt ?? null,
              runCount: task.metCount,
              spentMicros: (task.timerId && spent.get(task.timerId)) || 0,
              runBudgetMicros: timer?.runBudgetMicros ?? null,
              lastResult: lastMet
                ? { text: clip(lastMet.text, RESULT_LIMIT) || "-", at: lastMet.at }
                : null,
              createdAt: task.createdAt,
              condition: clip(condition, CONDITION_LIMIT) || "-",
              checkEveryMinutes:
                typeof interval === "number" ? Math.max(1, Math.round(interval / 60_000)) : null,
            };
          }),
          ...(await this.#reminderRows()),
          ...((await this.#reviews?.timers()) ?? []),
        ],
        generatedAt: this.#clock.now(),
      },
    } as GatewayV2Snapshot;
  }

  async execute(command: GatewayV2Command): Promise<{ resultRef: string; replayed: boolean }> {
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== this.#scope.ownerId ||
      command.scope.agentId !== this.#scope.agentId
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "TIMER_OWNER_REQUIRED");
    if (command.type !== "timers.change") throw new Error("TIMER_OPERATION_NOT_INSTALLED");
    const { timerId, action } = (command as TimersCommand).payload;
    if (timerId.startsWith(CONDITION_PREFIX)) return this.#changeCondition(timerId, action);
    if (timerId.startsWith(REVIEW_ID_PREFIX)) return this.#changeReview(timerId, action);
    if (!timerId.startsWith(TIMER_PREFIX)) return this.#changeReminder(timerId, action);
    const timer =
      action === "pause"
        ? await this.#subthreads.pauseTimer(timerId)
        : action === "resume"
          ? await this.#subthreads.resumeTimer(timerId)
          : await this.#subthreads.cancelTimer(timerId);
    if (!timer)
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "TIMER_NOT_FOUND");
    const wanted = action === "pause" ? "paused" : action === "resume" ? "active" : "cancelled";
    if (timer.status !== wanted)
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "TIMER_STATE_CHANGED");
    return { resultRef: `${timer.id}:${timer.status}:${timer.updatedAt}`, replayed: false };
  }

  async #changeReview(
    id: string,
    action: "pause" | "resume" | "cancel",
  ): Promise<{ resultRef: string; replayed: boolean }> {
    const review = this.#reviews ? await this.#reviews.change(id, action) : undefined;
    if (!review)
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "TIMER_NOT_FOUND");
    const wanted = action === "pause" ? "paused" : action === "resume" ? "active" : "cancelled";
    if (review.status !== wanted)
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "TIMER_STATE_CHANGED");
    return { resultRef: `${review.id}:${review.status}:${review.updatedAt}`, replayed: false };
  }

  async #changeCondition(
    id: string,
    action: string,
  ): Promise<{ resultRef: string; replayed: boolean }> {
    if (action !== "cancel")
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "TIMER_ACTION_NOT_SUPPORTED",
      );
    const task = await this.#subthreads.conditions.stopByOwner(id);
    if (!task)
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "TIMER_NOT_FOUND");
    if (task.status !== "stopped")
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "TIMER_STATE_CHANGED");
    return { resultRef: `${task.id}:stopped:${task.updatedAt}`, replayed: false };
  }

  async #changeReminder(
    reminderId: string,
    action: string,
  ): Promise<{ resultRef: string; replayed: boolean }> {
    if (!this.#reminders || !(await this.#reminders.read(reminderId)))
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "TIMER_NOT_FOUND");
    if (action !== "cancel")
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "TIMER_ACTION_NOT_SUPPORTED",
      );
    const before = await this.#reminders.writer.cancel(reminderId);
    return {
      resultRef: `${reminderId}:cancelled:${before.updatedAt}`,
      replayed: before.status === "cancelled",
    };
  }
}
