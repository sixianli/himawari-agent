import type { DeviceActionWaitingFor } from "../ports/device-actions.js";
import { executionMessageItemId, executionToolItemId } from "./thread-execution-projection.js";

export type ExecutionLiveEvent =
  | {
      readonly kind: "text";
      readonly threadId: string;
      readonly runId: string;
      readonly itemId: string;
      readonly offset: number;
      readonly text: string;
      readonly emittedAt: string;
    }
  | {
      readonly kind: "textOver";
      readonly threadId: string;
      readonly runId: string;
      readonly itemId: string;
    }
  | {
      readonly kind: "toolContent";
      readonly threadId: string;
      readonly runId: string;
      readonly toolCallId: string;
      readonly offset: number;
      readonly text: string;
    }
  | { readonly kind: "changed"; readonly runId: string };

export interface ExecutionLiveToolContent {
  readonly runId: string;
  readonly toolCallId: string;
  readonly text: string;
}

export interface ExecutionLiveText {
  readonly runId: string;
  readonly itemId: string;
  readonly text: string;
}

export interface ExecutionLiveToolProgress {
  readonly revision: number;
  readonly emittedAt: string;
  readonly calls: readonly {
    readonly id: string;
    readonly name: string;
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly bytes: number;
  }[];
}

export type ExecutionLiveStep =
  | { readonly words: string }
  | { readonly waitingFor: DeviceActionWaitingFor };

const RETAINED_RUNS = 200;

export function forgetOldest(kept: Map<string, unknown>): void {
  if (kept.size <= RETAINED_RUNS) return;
  const oldest = kept.keys().next().value;
  if (oldest !== undefined) kept.delete(oldest);
}

export class ExecutionLiveFeed {
  readonly #now: () => string;
  readonly #listeners = new Set<(event: ExecutionLiveEvent) => void>();
  readonly #texts = new Map<
    string,
    { readonly threadId: string; readonly itemId: string; readonly shown: string }
  >();

  readonly #withdrawn = new Map<string, Set<string>>();
  readonly #openings = new Map<string, { readonly revision: number; readonly words: string }>();
  readonly #routeSwitches = new Map<string, { readonly revision: number; readonly at: string }>();
  readonly #firstEmittedAt = new Map<string, string>();
  readonly #toolProgress = new Map<string, ExecutionLiveToolProgress>();
  readonly #thoughts = new Map<string, { readonly revision: number; readonly words: string }>();
  readonly #steps = new Map<
    string,
    { readonly revision: number; readonly itemId: string; readonly now: ExecutionLiveStep }
  >();
  readonly #toolContents = new Map<
    string,
    { readonly threadId: string; readonly texts: Map<string, string> }
  >();
  #revision = 0;

  constructor(now: () => string = () => new Date().toISOString()) {
    this.#now = now;
  }

  subscribe(listener: (event: ExecutionLiveEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  assistantText(input: {
    readonly threadId: string | null;
    readonly runId: string;
    readonly timestamp: unknown;
    readonly text: string;
  }): void {
    if (!input.threadId || input.text.length === 0) return;
    const itemId = executionMessageItemId(input.runId, input.timestamp);
    const shown = input.text;
    const prior = this.#texts.get(input.runId);
    const base = prior?.itemId === itemId ? prior.shown : "";
    if (prior && shown === base) return;
    const offset = shown.startsWith(base) ? base.length : 0;
    this.#texts.delete(input.runId);
    this.#texts.set(input.runId, { threadId: input.threadId, itemId, shown });
    if (this.#texts.size > RETAINED_RUNS) {
      const oldest = this.#texts.keys().next().value;
      if (oldest !== undefined) this.#texts.delete(oldest);
    }
    const emittedAt = this.#now();
    this.#spoke(input.runId, emittedAt);
    this.#emit({
      kind: "text",
      threadId: input.threadId,
      runId: input.runId,
      itemId,
      offset,
      text: shown.slice(offset),
      emittedAt,
    });
  }

  assistantTextOver({
    threadId,
    runId,
    timestamp,
  }: {
    readonly threadId: string | null;
    readonly runId: string;
    readonly timestamp: unknown;
  }): void {
    if (!threadId) return;
    this.#emit({
      kind: "textOver",
      threadId,
      runId,
      itemId: executionMessageItemId(runId, timestamp),
    });
  }

  #spoke(runId: string, at: string): void {
    if (this.#firstEmittedAt.has(runId)) return;
    this.#firstEmittedAt.set(runId, at);
    if (this.#firstEmittedAt.size <= RETAINED_RUNS) return;
    const oldest = this.#firstEmittedAt.keys().next().value;
    if (oldest !== undefined) this.#firstEmittedAt.delete(oldest);
  }

  withdraw(input: {
    readonly threadId: string | null;
    readonly runId: string;
    readonly timestamp: unknown;
  }): void {
    if (!input.threadId) return;
    const itemId = executionMessageItemId(input.runId, input.timestamp);
    this.#withdrawn.set(input.runId, (this.#withdrawn.get(input.runId) ?? new Set()).add(itemId));
    if (this.#texts.get(input.runId)?.itemId === itemId) this.#texts.delete(input.runId);
    this.#emit({
      kind: "text",
      threadId: input.threadId,
      runId: input.runId,
      itemId,
      offset: 0,
      text: "",
      emittedAt: this.#now(),
    });
  }

  giveBack({ runId, timestamp }: { readonly runId: string; readonly timestamp: unknown }): void {
    this.#withdrawn.get(runId)?.delete(executionMessageItemId(runId, timestamp));
  }

  opening(input: {
    readonly threadId: string | null;
    readonly runId: string;
    readonly words: string | null;
  }): void {
    if (!input.threadId || this.openingOf(input.runId) === input.words) return;
    this.#openings.delete(input.runId);
    if (input.words !== null) {
      this.#openings.set(input.runId, { revision: ++this.#revision, words: input.words });
      this.#spoke(input.runId, this.#now());
      forgetOldest(this.#openings);
    }
    this.#emit({ kind: "changed", runId: input.runId });
  }

  openingOf(runId: string): string | null {
    return this.#openings.get(runId)?.words ?? null;
  }

  routeSwitched(runId: string): void {
    this.#routeSwitches.delete(runId);
    this.#routeSwitches.set(runId, { revision: ++this.#revision, at: this.#now() });
    forgetOldest(this.#routeSwitches);
    this.#emit({ kind: "changed", runId });
  }

  routeSwitchedAt(runId: string): string | null {
    return this.#routeSwitches.get(runId)?.at ?? null;
  }

  isWithdrawn({ runId, itemId }: Pick<ExecutionLiveText, "runId" | "itemId">): boolean {
    return this.#withdrawn.get(runId)?.has(itemId) ?? false;
  }

  firstEmittedAt(runId: string): string | null {
    return this.#firstEmittedAt.get(runId) ?? null;
  }

  toolProgress(input: {
    readonly threadId: string | null;
    readonly runId: string;
    readonly calls: readonly (ExecutionLiveToolProgress["calls"][number] & {
      readonly content?: string;
    })[];
  }): void {
    if (!input.threadId) return;
    this.#writeContents(input.threadId, input.runId, input.calls);
    if (input.calls.length === 0) {
      if (!this.#toolProgress.delete(input.runId)) return;
    } else {
      this.#toolProgress.delete(input.runId);
      this.#toolProgress.set(input.runId, {
        revision: ++this.#revision,
        emittedAt: this.#now(),
        calls: input.calls.map(({ content: _content, ...call }) => call),
      });
      if (this.#toolProgress.size > RETAINED_RUNS) {
        const oldest = this.#toolProgress.keys().next().value;
        if (oldest !== undefined) this.#toolProgress.delete(oldest);
      }
    }
    this.#emit({ kind: "changed", runId: input.runId });
  }

  toolContents(threadId: string): readonly ExecutionLiveToolContent[] {
    return [...this.#toolContents.entries()]
      .filter(([, entry]) => entry.threadId === threadId)
      .flatMap(([runId, entry]) =>
        [...entry.texts.entries()].map(([toolCallId, text]) => ({ runId, toolCallId, text })),
      );
  }

  #writeContents(
    threadId: string,
    runId: string,
    calls: readonly { readonly id: string; readonly content?: string }[],
  ): void {
    const prior = this.#toolContents.get(runId)?.texts;
    const texts = new Map<string, string>();
    const changes: { toolCallId: string; offset: number; text: string }[] = [];
    for (const call of calls) {
      if (call.content === undefined) continue;
      texts.set(call.id, call.content);
      const before = prior?.get(call.id) ?? "";
      if (prior?.has(call.id) && before === call.content) continue;
      const offset = call.content.startsWith(before) ? before.length : 0;
      changes.push({ toolCallId: call.id, offset, text: call.content.slice(offset) });
    }
    this.#toolContents.delete(runId);
    if (texts.size > 0) {
      this.#toolContents.set(runId, { threadId, texts });
      if (this.#toolContents.size > RETAINED_RUNS) {
        const oldest = this.#toolContents.keys().next().value;
        if (oldest !== undefined) this.#toolContents.delete(oldest);
      }
    }
    for (const change of changes) this.#emit({ kind: "toolContent", threadId, runId, ...change });
  }

  thought(input: {
    readonly threadId: string | null;
    readonly runId: string;
    readonly words: string | null;
  }): void {
    if (!input.threadId || this.thoughtOf(input.runId) === input.words) return;
    this.#thoughts.delete(input.runId);
    if (input.words !== null)
      this.#thoughts.set(input.runId, {
        revision: ++this.#revision,
        words: input.words,
      });
    if (this.#thoughts.size > RETAINED_RUNS) {
      const oldest = this.#thoughts.keys().next().value;
      if (oldest !== undefined) this.#thoughts.delete(oldest);
    }
    this.#emit({ kind: "changed", runId: input.runId });
  }

  thoughtOf(runId: string): string | null {
    return this.#thoughts.get(runId)?.words ?? null;
  }

  stepSaid(runId: string, toolCallId: string, words: string): void {
    this.#stepIs(runId, toolCallId, { words });
  }

  stepWaits(runId: string, toolCallId: string, waitingFor: DeviceActionWaitingFor | null): void {
    if (waitingFor !== null) {
      this.#stepIs(runId, toolCallId, { waitingFor });
      return;
    }
    const step = this.#steps.get(runId);
    if (!step || !("waitingFor" in step.now) || step.itemId !== executionToolItemId(toolCallId))
      return;
    this.#steps.delete(runId);
    this.#emit({ kind: "changed", runId });
  }

  #stepIs(runId: string, toolCallId: string, now: ExecutionLiveStep): void {
    const itemId = executionToolItemId(toolCallId);
    const before = this.#steps.get(runId);
    if (before?.itemId === itemId && JSON.stringify(before.now) === JSON.stringify(now)) return;
    this.#steps.delete(runId);
    this.#steps.set(runId, { revision: ++this.#revision, itemId, now });
    forgetOldest(this.#steps);
    this.#emit({ kind: "changed", runId });
  }

  stepOf(runId: string): { readonly itemId: string; readonly now: ExecutionLiveStep } | null {
    return this.#steps.get(runId) ?? null;
  }

  revisionOf(runId: string): number | null {
    const revisions = [
      this.#toolProgress.get(runId),
      this.#thoughts.get(runId),
      this.#openings.get(runId),
      this.#routeSwitches.get(runId),
      this.#steps.get(runId),
    ].flatMap((shown) => (shown === undefined ? [] : [shown.revision]));
    return revisions.length === 0 ? null : Math.max(...revisions);
  }

  toolProgressOf(runId: string): ExecutionLiveToolProgress | null {
    return this.#toolProgress.get(runId) ?? null;
  }

  changed(runId: string): void {
    this.#emit({ kind: "changed", runId });
  }

  finished(runId: string): void {
    this.#texts.delete(runId);
    this.#withdrawn.delete(runId);
    this.#toolProgress.delete(runId);
    this.#toolContents.delete(runId);
    this.#thoughts.delete(runId);
    this.#openings.delete(runId);
    this.#routeSwitches.delete(runId);
    this.#steps.delete(runId);
  }

  current(threadId: string): readonly ExecutionLiveText[] {
    return [...this.#texts.entries()]
      .filter(([, entry]) => entry.threadId === threadId)
      .map(([runId, entry]) => ({ runId, itemId: entry.itemId, text: entry.shown }));
  }

  #emit(event: ExecutionLiveEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {}
    }
  }
}
