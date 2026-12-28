import { createHash } from "node:crypto";
import type {
  ClockPort,
  PayloadProtectorPort,
  PayloadStorePort,
  ThreadExecutionProjection,
} from "@himawari-agent/application";
import type {
  StepResultScope,
  StepResultStorePort,
} from "@himawari-agent/application/step-results";
import type { ThreadExecutionRecord, ThreadStepResults } from "@himawari-agent/gateway-contracts";
import { STEP_RESULTS, TRUSTED_PROMPT_TEXTS } from "@himawari-agent/prompt-catalog";
import {
  type EgressPlaceholderKind,
  placeholderTable,
  restorePlaceholders,
} from "@himawari-agent/sensitive-capture";

const TRACE_PAGE = 1_000;
const STEPS_PER_CALL = 8;
const SENT_CHARACTERS = 1_200;
const GOT_OPENING_CHARACTERS = 3_000;
const GOT_ENDING_CHARACTERS = 1_000;
const RESULT_CHARACTERS = 200;
const TITLE_CHARACTERS = 60;

export const STEP_RESULT_OUTPUT_TOKENS_PER_STEP = 160;

type StepResult = ThreadStepResults[number];

export interface FinishedStep {
  readonly itemId: string;
  readonly said: string | null;
  readonly tool: string;
  readonly done: boolean;
  readonly sent: string;
  readonly got: string;
}

export interface StepResultCall {
  readonly threadId: string;
  readonly runId: string;
  readonly key: string;
  readonly steps: number;
  readonly check: (answer: string) => void;
}

export interface ProductionStepResultsOptions {
  readonly ownerId: StepResultScope["ownerId"];
  readonly agentId: StepResultScope["agentId"];
  readonly store: StepResultStorePort;
  readonly execution: Pick<ThreadExecutionProjection, "read">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly externalTag: () => Promise<(kind: EgressPlaceholderKind, value: string) => string>;
  readonly generate: (prompt: string, call: StepResultCall) => Promise<string>;
  readonly onFailure: (error: unknown) => void;
}

interface Asked {
  readonly threadId: string;
  readonly runId: string;
  readonly locale: string;
}

export function finishedSteps(records: readonly ThreadExecutionRecord[]): readonly FinishedStep[] {
  const steps = new Map<
    string,
    FinishedStep & { readonly phase: ThreadExecutionRecord["phase"] }
  >();
  for (const record of records) {
    if (record.kind !== "tool") continue;
    const seen = steps.get(record.itemId);
    steps.set(record.itemId, {
      itemId: record.itemId,
      said: record.activity.trim() || seen?.said || null,
      tool: record.name || seen?.tool || "",
      done: record.phase === "completed",
      sent: record.input.trim() || seen?.sent || "",
      got: record.output.trim() || seen?.got || "",
      phase: record.phase,
    });
  }
  return [...steps.values()].flatMap(({ phase, ...step }) =>
    phase === "completed" || phase === "failed" || phase === "unavailable" ? [step] : [],
  );
}

function withoutMarkup(text: string): string {
  if (!/<(?:html|body|head|div)\b/iu.test(text)) return text;
  return text
    .replace(/<(style|script|svg|noscript)\b[\s\S]*?<\/\1\s*>/giu, " ")
    .replace(/<\/?[a-z][^<>]*>/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function clipped(text: string, opening: number, ending: number): string {
  const characters = [...text];
  if (characters.length <= opening + ending) return text;
  return `${characters.slice(0, opening).join("")}\n…\n${ending > 0 ? characters.slice(-ending).join("") : ""}`;
}

export function stepResultsPrompt(locale: string, steps: readonly FinishedStep[]): string {
  return `${STEP_RESULTS.text}\n${JSON.stringify({
    language: locale,
    steps: steps.map(({ said, tool, done, sent, got }, index) => ({
      id: String(index + 1),
      said,
      tool,
      done,
      sent: clipped(sent, SENT_CHARACTERS, 0),
      got: clipped(withoutMarkup(got), GOT_OPENING_CHARACTERS, GOT_ENDING_CHARACTERS),
    })),
  })}`;
}

function oneLine(value: unknown, limit: number): string | null {
  if (typeof value !== "string") return null;
  const line = value
    .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return line.length === 0 || [...line].length > limit ? null : line;
}

export function parseStepResults(
  output: string,
  ids: readonly string[],
): ReadonlyMap<string, { readonly title: string | null; readonly result: string | null }> {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("STEP_RESULTS_RESPONSE_INVALID");
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.slice(start, end + 1));
  } catch {
    throw new Error("STEP_RESULTS_RESPONSE_INVALID");
  }
  const entries =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { steps?: unknown }).steps
      : undefined;
  if (!Array.isArray(entries)) throw new Error("STEP_RESULTS_RESPONSE_INVALID");
  const wanted = new Set(ids);
  const results = new Map<string, { title: string | null; result: string | null }>();
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, title, result } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !wanted.has(id) || results.has(id)) continue;
    results.set(id, {
      title: oneLine(title, TITLE_CHARACTERS),
      result: oneLine(result, RESULT_CHARACTERS),
    });
  }
  if (results.size === 0) throw new Error("STEP_RESULTS_RESPONSE_INVALID");
  return results;
}

function numbersIn(text: string): readonly number[] {
  return (text.normalize("NFKC").match(/\d+(?:\.\d+)?/gu) ?? []).map(Number);
}

function withoutGrouping(text: string): string {
  return text.normalize("NFKC").replace(/(?<=\d),(?=\d{3}(?!\d))/gu, "");
}

export function numbersAreInRecord(sentence: string, step: FinishedStep): boolean {
  const record = [step.said ?? "", step.sent, step.got].join("\n");
  const known = new Set([...numbersIn(record), ...numbersIn(withoutGrouping(record))]);
  return numbersIn(withoutGrouping(sentence)).every((number) => known.has(number));
}

export function namesTheTool(sentence: string, step: FinishedStep): boolean {
  return /[_.:]/u.test(step.tool) && sentence.includes(step.tool);
}

function digest(...parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export class ProductionStepResults {
  readonly #options: ProductionStepResultsOptions;
  readonly #writing = new Map<string, Promise<void>>();

  constructor(options: ProductionStepResultsOptions) {
    this.#options = options;
  }

  async resultsOf(
    input: Asked & { readonly itemIds: readonly string[]; readonly write: boolean },
  ): Promise<readonly StepResult[]> {
    const steps = (await this.#steps(input)).filter(({ itemId }) => input.itemIds.includes(itemId));
    const itemIds = steps.map(({ itemId }) => itemId);
    const stored = await this.#stored(input, itemIds);
    if (!input.write) return stored;
    const known = new Set(stored.map(({ itemId }) => itemId));
    const missing = steps.filter(({ itemId }) => !known.has(itemId));
    if (missing.length === 0) return stored;
    const key = (step: FinishedStep) => digest(input.runId, step.itemId, input.locale);
    const underWay = missing.flatMap((step) => this.#writing.get(key(step)) ?? []);
    const fresh = missing.filter((step) => !this.#writing.has(key(step)));
    const calls: Promise<void>[] = [];
    for (let start = 0; start < fresh.length; start += STEPS_PER_CALL) {
      const batch = fresh.slice(start, start + STEPS_PER_CALL);
      const call = this.#write(input, batch)
        .catch(this.#options.onFailure)
        .finally(() => {
          for (const step of batch) this.#writing.delete(key(step));
        });
      for (const step of batch) this.#writing.set(key(step), call);
      calls.push(call);
    }
    await Promise.all([...underWay, ...calls]);
    return this.#stored(input, itemIds);
  }

  async #steps(asked: Asked): Promise<readonly FinishedStep[]> {
    const { ownerId, agentId } = this.#options;
    const { threadId, runId } = asked;
    const records: ThreadExecutionRecord[] = [];
    let afterSequence: number | null = 0;
    while (afterSequence !== null) {
      const page = await this.#options.execution.read({
        ownerId,
        agentId,
        threadId,
        runId,
        afterSequence,
        limit: TRACE_PAGE,
      });
      records.push(...page.records);
      afterSequence = page.nextSequence;
    }
    return finishedSteps(records);
  }

  async #stored(asked: Asked, itemIds: readonly string[]): Promise<readonly StepResult[]> {
    const { ownerId, agentId, payloads, protector, store } = this.#options;
    const { runId, locale } = asked;
    const rows = await store.read({ ownerId, agentId, runId, locale, itemIds });
    const results = await Promise.all(
      rows.map(async ({ itemId, resultRef }) => {
        const payload = await payloads.get(resultRef as never);
        if (!payload) return [];
        const { title, result } = JSON.parse(
          new TextDecoder().decode(await protector.unprotect({ ownerId, agentId, payload })),
        ) as Omit<StepResult, "itemId">;
        return [{ itemId, title, result }];
      }),
    );
    return results.flat();
  }

  async #write(asked: Asked, steps: readonly FinishedStep[]): Promise<void> {
    const prompt = stepResultsPrompt(asked.locale, steps);
    const ids = steps.map((_, index) => String(index + 1));
    const tag = await this.#options.externalTag();
    const answer = await this.#options.generate(prompt, {
      threadId: asked.threadId,
      runId: asked.runId,
      key: digest(asked.locale, ...steps.map(({ itemId }) => itemId)),
      steps: steps.length,
      check: (output) => {
        parseStepResults(output, ids);
      },
    });
    const table = placeholderTable(prompt, tag, { trusted: TRUSTED_PROMPT_TEXTS });
    const written = parseStepResults(answer, ids);
    for (const [index, step] of steps.entries()) {
      const entry = written.get(String(index + 1));
      const usable = (line: string | null | undefined): string | null => {
        const whole = line ? restorePlaceholders(line, table) : null;
        return whole && numbersAreInRecord(whole, step) && !namesTheTool(whole, step)
          ? whole
          : null;
      };
      const result = usable(entry?.result);
      if (result === null) continue;
      await this.#keep(asked, {
        itemId: step.itemId,
        title: step.said === null ? usable(entry?.title) : null,
        result,
      });
    }
  }

  async #keep(asked: Asked, { itemId, title, result }: StepResult): Promise<void> {
    const { ownerId, agentId, payloads, protector, store, clock } = this.#options;
    const { runId, locale } = asked;
    const now = clock.now();
    const resultRef = `step-result:${digest(runId, itemId, locale)}`;
    if (!(await payloads.get(resultRef as never)))
      await payloads.put(
        await protector.protect({
          ownerId,
          agentId,
          ref: resultRef,
          contentType: "application/json",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(JSON.stringify({ title, result })),
          createdAt: now,
        }),
      );
    await store.record({ ownerId, agentId, runId, locale, result: { itemId, resultRef }, now });
  }
}
