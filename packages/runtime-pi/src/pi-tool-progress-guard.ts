import { createHash } from "node:crypto";
import {
  DEFAULT_TOOL_REFUSALS,
  type ToolRefusalConfiguration,
} from "@himawari-agent/application/runtime-port";

export interface PiToolProgressState {
  readonly version: "pi-tool-progress.v1";
  readonly recent: readonly string[];
  readonly lastResult: string | null;
  readonly consecutive: number;
  readonly stopped: boolean;
  readonly fileConflicts?: number;
  readonly refusalsInARow?: number;
  readonly refusals?: number;
  readonly deadEnds?: readonly PiToolDeadEnd[];
  readonly deadEndsClosed?: boolean;
  readonly deadEndAsks?: number;
  readonly results?: readonly string[];
  readonly conflictDetourTaken?: boolean;
}

export interface PiToolDeadEnd {
  readonly call: string;
  readonly result: string;
}

export type PiToolRefusalLimits = ToolRefusalConfiguration;

const REMEMBERED_CALLS = 16;
const REMEMBERED_RESULTS = 32;
const REMEMBERED_DEAD_ENDS = 32;
const REPEATS_WITHOUT_PROGRESS = 4;

const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stable(object[key])}`)
    .join(",")}}`;
}

const digest = (value: unknown) => createHash("sha256").update(stable(value)).digest("hex");
const validHash = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const optionalBoolean = (value: unknown) => value === undefined || typeof value === "boolean";
const validResults = (value: unknown) =>
  value === undefined ||
  (Array.isArray(value) && value.length <= REMEMBERED_RESULTS && value.every(validHash));
const validDeadEnds = (value: unknown) =>
  value === undefined ||
  (Array.isArray(value) &&
    value.length <= REMEMBERED_DEAD_ENDS &&
    value.every(
      (item: Partial<PiToolDeadEnd> | null) =>
        typeof item === "object" && item !== null && validHash(item.call) && validHash(item.result),
    ));

export class PiToolProgressGuard {
  private recent: string[] = [];
  private lastResult: string | null = null;
  private consecutive = 0;
  private stopped = false;
  private fileConflicts = 0;
  private refusalsInARow = 0;
  private refusals = 0;
  private deadEnds = new Map<string, string>();
  private deadEndsClosed = false;
  private deadEndAsks = 0;
  private results: string[] = [];
  private conflictDetourTaken = false;
  private detourPending = false;
  private readonly limits: PiToolRefusalLimits;

  constructor(state?: PiToolProgressState, limits: PiToolRefusalLimits = DEFAULT_TOOL_REFUSALS) {
    if (
      !Number.isSafeInteger(limits.consecutive) ||
      !Number.isSafeInteger(limits.total) ||
      limits.consecutive < 1 ||
      limits.total < 1
    )
      throw new Error("PI_TOOL_REFUSAL_LIMITS_INVALID");
    this.limits = limits;
    if (state === undefined) return;
    if (
      state.version !== "pi-tool-progress.v1" ||
      !Array.isArray(state.recent) ||
      state.recent.length > REMEMBERED_CALLS ||
      !state.recent.every(validHash) ||
      !(state.lastResult === null || validHash(state.lastResult)) ||
      !Number.isSafeInteger(state.consecutive) ||
      state.consecutive < 0 ||
      state.consecutive > 4 ||
      typeof state.stopped !== "boolean" ||
      (state.fileConflicts !== undefined &&
        (!Number.isSafeInteger(state.fileConflicts) ||
          state.fileConflicts < 0 ||
          state.fileConflicts > 4)) ||
      (state.refusalsInARow !== undefined && !count(state.refusalsInARow)) ||
      (state.refusals !== undefined && !count(state.refusals)) ||
      (state.deadEndAsks !== undefined && !count(state.deadEndAsks)) ||
      !optionalBoolean(state.deadEndsClosed) ||
      !optionalBoolean(state.conflictDetourTaken) ||
      !validResults(state.results) ||
      !validDeadEnds(state.deadEnds)
    )
      throw new Error("PI_TOOL_PROGRESS_STATE_INVALID");
    this.recent = [...state.recent];
    this.lastResult = state.lastResult;
    this.consecutive = state.consecutive;
    this.fileConflicts = state.fileConflicts ?? 0;
    this.refusalsInARow = state.refusalsInARow ?? 0;
    this.refusals = state.refusals ?? 0;
    this.deadEnds = new Map((state.deadEnds ?? []).map(({ call, result }) => [call, result]));
    this.deadEndsClosed = state.deadEndsClosed ?? false;
    this.deadEndAsks = state.deadEndAsks ?? 0;
    this.results = [...(state.results ?? [])];
    this.conflictDetourTaken = state.conflictDetourTaken ?? false;
    this.stopped = state.stopped || this.fileConflicts >= 4 || this.refusalLimitReached();
  }

  get blocked(): boolean {
    return this.stopped;
  }

  private refusalLimitReached(): boolean {
    return this.refusalsInARow >= this.limits.consecutive || this.refusals >= this.limits.total;
  }

  refuses(name: string, input: unknown): boolean {
    if (this.stopped) return true;
    if (!this.deadEndsClosed || !this.deadEnds.has(digest([name, input]))) return false;
    this.deadEndAsks += 1;
    if (this.deadEndAsks >= REPEATS_WITHOUT_PROGRESS) this.stopped = true;
    return true;
  }

  takeDetour(): boolean {
    const pending = this.detourPending && !this.stopped;
    this.detourPending = false;
    return pending;
  }

  private findSomethingNew(call: string, result: string, isError: boolean): void {
    if (isError || this.results.includes(result) || this.deadEnds.has(call)) return;
    this.deadEndsClosed = false;
    this.deadEndAsks = 0;
  }

  private closeDeadEnds(calls: ReadonlySet<string>, result: string): void {
    if (this.deadEndsClosed) {
      this.stopped = true;
      return;
    }
    for (const call of calls) {
      this.deadEnds.delete(call);
      this.deadEnds.set(call, result);
    }
    while (this.deadEnds.size > REMEMBERED_DEAD_ENDS) {
      const oldest = this.deadEnds.keys().next().value;
      if (oldest === undefined) break;
      this.deadEnds.delete(oldest);
    }
    this.deadEndsClosed = true;
    this.deadEndAsks = 0;
    this.askForAnotherWay();
  }

  private askForAnotherWay(): void {
    this.detourPending = true;
    this.recent = [];
    this.lastResult = null;
    this.consecutive = 0;
  }

  private repeatedCalls(call: string, result: string): ReadonlySet<string> | undefined {
    if (this.consecutive >= REPEATS_WITHOUT_PROGRESS || this.deadEnds.get(call) === result)
      return new Set([call]);
    const lastTwelve = new Set(this.recent.slice(-12));
    if (this.recent.length >= 12 && lastTwelve.size <= 2) return lastTwelve;
    const all = new Set(this.recent);
    return this.recent.length === REMEMBERED_CALLS && all.size <= 4 ? all : undefined;
  }

  observe(
    name: string,
    input: unknown,
    output: unknown,
    isError: boolean,
    errorCode?: string,
    refused = false,
  ): void {
    if (this.stopped) return;
    this.refusalsInARow = refused ? this.refusalsInARow + 1 : 0;
    if (refused) this.refusals += 1;
    if (isError && ["write", "edit"].includes(name) && errorCode === "FILE_VERSION_CONFLICT")
      this.fileConflicts++;
    const call = digest([name, input]);
    if (this.deadEndsClosed && this.deadEnds.has(call) && !this.refusalLimitReached()) return;
    const result = digest([call, output, isError]);
    this.consecutive = result === this.lastResult ? this.consecutive + 1 : 1;
    this.lastResult = result;
    this.recent.push(call);
    if (this.recent.length > REMEMBERED_CALLS) this.recent.shift();
    if (this.refusalLimitReached()) {
      this.stopped = true;
      return;
    }
    this.findSomethingNew(call, result, isError);
    const repeated = this.repeatedCalls(call, result);
    if (repeated) this.closeDeadEnds(repeated, result);
    else this.deadEnds.delete(call);
    if (!this.results.includes(result)) this.results.push(result);
    if (this.results.length > REMEMBERED_RESULTS) this.results.shift();
    if (this.fileConflicts < REPEATS_WITHOUT_PROGRESS) return;
    if (this.conflictDetourTaken) this.stopped = true;
    else {
      this.conflictDetourTaken = true;
      this.fileConflicts = 0;
      this.askForAnotherWay();
    }
  }

  snapshot(): PiToolProgressState {
    return {
      version: "pi-tool-progress.v1",
      recent: [...this.recent],
      lastResult: this.lastResult,
      consecutive: this.consecutive,
      stopped: this.stopped,
      fileConflicts: this.fileConflicts,
      refusalsInARow: this.refusalsInARow,
      refusals: this.refusals,
      deadEnds: [...this.deadEnds].map(([call, result]) => ({ call, result })),
      deadEndsClosed: this.deadEndsClosed,
      deadEndAsks: this.deadEndAsks,
      results: [...this.results],
      conflictDetourTaken: this.conflictDetourTaken,
    };
  }
}
