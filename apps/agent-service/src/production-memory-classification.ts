import { createHash } from "node:crypto";
import type { DataClassification, OwnerTimeZoneReader } from "@himawari-agent/application";
import { dateTimeFormat } from "@himawari-agent/application";
import { MEMORY_CATEGORY_NAMES } from "@himawari-agent/gateway-contracts";
import { MEMORY_CLASSIFICATION, MEMORY_IMPORT_SPLIT } from "@himawari-agent/prompt-catalog";
import { containsCredential } from "@himawari-agent/sensitive-capture";
import { judgeWithModel } from "./auxiliary-judgment.js";

export type MemoryClassificationCategory = (typeof MEMORY_CATEGORY_NAMES)[number];

export interface MemoryClassification {
  readonly category: MemoryClassificationCategory;
  readonly failed: boolean;
}

export interface MemoryClassificationModel {
  estimateMicros(prompt: string, maxOutputTokens: number): number;
  generate(input: {
    readonly invocationId: string;
    readonly prompt: string;
    readonly maxOutputTokens: number;
    readonly dataClassification: DataClassification;
  }): Promise<{ readonly output: string; readonly costMicros: number }>;
}

export interface MemoryClassifierOptions {
  readonly model: MemoryClassificationModel;
  readonly dailyLimitMicros: number;
  readonly batchCharacters: number;
  readonly outputTokensPerItem: number;
  readonly timeZone: OwnerTimeZoneReader;
  readonly now: () => string;
  readonly newId: () => string;
  readonly onFailure: (error: unknown) => void;
}

const CATEGORIES: ReadonlySet<string> = new Set(MEMORY_CATEGORY_NAMES);
const OUTPUT_TOKENS_BASE = 200;
export const MEMORY_CLASSIFICATION_BATCH_CHARACTERS = 6000;
export const MEMORY_CLASSIFICATION_OUTPUT_TOKENS_PER_ITEM = 60;

export function memoryClassificationFailureCode(error: unknown): string {
  if (error instanceof Error && /^[A-Z][A-Z0-9_]{2,63}$/u.test(error.message)) return error.message;
  return error instanceof Error ? error.name.slice(0, 64) : "UNKNOWN";
}

export const UNCLASSIFIED: MemoryClassification = Object.freeze({
  category: "other",
  failed: true,
});

export const CREDENTIAL_TEXT: MemoryClassification = Object.freeze({
  category: "other",
  failed: false,
});

export function looksLikeCredential(text: string): boolean {
  return containsCredential(text);
}

export function memoryClassificationPrompt(
  items: readonly { readonly id: string; readonly text: string }[],
): string {
  return [MEMORY_CLASSIFICATION.text, JSON.stringify({ items })].join("\n");
}

function jsonObject(output: string): unknown {
  const trimmed = output
    .trim()
    .replace(/^```(?:json)?\s*/iu, "")
    .replace(/\s*```$/u, "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("MEMORY_CLASSIFICATION_RESPONSE_INVALID");
  return JSON.parse(trimmed.slice(start, end + 1));
}

export function parseMemoryClassifications(
  output: string,
  ids: readonly string[],
): ReadonlyMap<string, MemoryClassification> {
  const parsed = jsonObject(output);
  const entries =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { items?: unknown }).items
      : undefined;
  if (!Array.isArray(entries)) throw new Error("MEMORY_CLASSIFICATION_RESPONSE_INVALID");
  const wanted = new Set(ids);
  const results = new Map<string, MemoryClassification>();
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const value = entry as Record<string, unknown>;
    const id = value["id"];
    if (typeof id !== "string" || !wanted.has(id) || results.has(id)) continue;
    const category = (
      typeof value["category"] === "string" && CATEGORIES.has(value["category"])
        ? value["category"]
        : "other"
    ) as MemoryClassificationCategory;
    results.set(id, { category, failed: false });
  }
  return results;
}

export const IMPORT_SPLIT_TEXT_MAXIMUM = 500;
const IMPORT_SPLIT_OUTPUT_TOKENS_MAXIMUM = 8000;
const IMPORT_SPLIT_CONCURRENCY = 4;
export const DAILY_LIMIT_REACHED = "MEMORY_CLASSIFICATION_DAILY_LIMIT";

export interface ImportSplitItem {
  readonly text: string;
  readonly category: MemoryClassificationCategory;
  readonly passage: string;
}

export interface ImportSplitCache {
  read(key: string): Promise<string | undefined>;
  write(key: string, output: string): Promise<void>;
}

export interface ImportSplitResult {
  readonly items: readonly ImportSplitItem[];
  readonly chunks: number;
  readonly failedChunks: number;
  readonly pendingChunks: number;
  readonly refusedLines: number;
  readonly failure: string | null;
}

export function importSplitPrompt(text: string): string {
  const numbered = text.split("\n").map((line, index) => `${index + 1}| ${line}`);
  return [MEMORY_IMPORT_SPLIT.text, JSON.stringify({ text: numbered.join("\n") })].join("\n");
}

function passageOf(value: unknown, lines: readonly string[]): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const passage: string[] = [];
  for (const number of value as readonly unknown[]) {
    const line =
      typeof number === "number" && Number.isSafeInteger(number) ? lines[number - 1] : undefined;
    if (line === undefined || line.trim().length === 0) return undefined;
    passage.push(line.trim());
  }
  return passage.join("\n");
}

export function parseImportSplit(output: string, text: string): readonly ImportSplitItem[] {
  let parsed: unknown;
  try {
    parsed = jsonObject(output);
  } catch {
    throw new Error("MEMORY_IMPORT_SPLIT_RESPONSE_INVALID");
  }
  const entries =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { memories?: unknown }).memories
      : undefined;
  if (!Array.isArray(entries)) throw new Error("MEMORY_IMPORT_SPLIT_RESPONSE_INVALID");
  const lines = text.split("\n");
  const items: ImportSplitItem[] = [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const value = entry as Record<string, unknown>;
    const memory = typeof value["text"] === "string" ? value["text"].trim() : "";
    const passage = passageOf(value["lines"], lines);
    if (!memory || passage === undefined || [...memory].length > IMPORT_SPLIT_TEXT_MAXIMUM)
      continue;
    const category = (
      typeof value["category"] === "string" && CATEGORIES.has(value["category"])
        ? value["category"]
        : "other"
    ) as MemoryClassificationCategory;
    items.push({ text: memory, category, passage });
  }
  return items;
}

export function importSplitChunks(text: string, maximumCharacters: number): readonly string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let size = 0;
  for (const line of text.split(/\r?\n/u)) {
    const length = [...line].length + 1;
    if (current.length > 0 && size + length > maximumCharacters) {
      chunks.push(current.join("\n"));
      current = [];
      size = 0;
    }
    if (length > maximumCharacters) {
      const characters = [...line];
      for (let start = 0; start < characters.length; start += maximumCharacters)
        chunks.push(characters.slice(start, start + maximumCharacters).join(""));
      continue;
    }
    current.push(line);
    size += length;
  }
  if (current.some((line) => line.trim())) chunks.push(current.join("\n"));
  return chunks.filter((chunk) => chunk.trim());
}

export class ProductionMemoryClassifier {
  readonly #options: MemoryClassifierOptions;
  #day = "";
  #spentMicros = 0;

  constructor(options: MemoryClassifierOptions) {
    this.#options = options;
  }

  #today(): string {
    return dateTimeFormat("en-CA", {
      timeZone: this.#options.timeZone.current(),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(this.#options.now()));
  }

  #reserve(estimateMicros: number): boolean {
    const today = this.#today();
    if (today !== this.#day) {
      this.#day = today;
      this.#spentMicros = 0;
    }
    if (this.#spentMicros + estimateMicros > this.#options.dailyLimitMicros) return false;
    this.#spentMicros += estimateMicros;
    return true;
  }

  #settle(estimateMicros: number, costMicros: number) {
    if (this.#day === this.#today())
      this.#spentMicros = Math.max(0, this.#spentMicros - estimateMicros + costMicros);
  }

  #batches(
    items: readonly { readonly id: string; readonly text: string }[],
  ): (readonly { readonly id: string; readonly text: string }[])[] {
    const batches: { readonly id: string; readonly text: string }[][] = [];
    let current: { readonly id: string; readonly text: string }[] = [];
    let size = 0;
    for (const item of items) {
      const length = [...item.text].length;
      if (current.length > 0 && size + length > this.#options.batchCharacters) {
        batches.push(current);
        current = [];
        size = 0;
      }
      current.push(item);
      size += length;
    }
    if (current.length > 0) batches.push(current);
    return batches;
  }

  async #ask(
    batch: readonly { readonly id: string; readonly text: string }[],
    invocationId: string,
    attempt: number,
  ): Promise<string> {
    const prompt = memoryClassificationPrompt(batch);
    const maxOutputTokens = OUTPUT_TOKENS_BASE + batch.length * this.#options.outputTokensPerItem;
    const estimate = this.#options.model.estimateMicros(prompt, maxOutputTokens);
    if (!this.#reserve(estimate)) throw new Error(DAILY_LIMIT_REACHED);
    let cost = estimate;
    try {
      const result = await this.#options.model.generate({
        invocationId: `${invocationId}:${attempt}`,
        prompt,
        maxOutputTokens,
        dataClassification: "private",
      });
      cost = result.costMicros;
      return result.output;
    } finally {
      this.#settle(estimate, cost);
    }
  }

  async split(
    text: string,
    options: { readonly cache?: ImportSplitCache; readonly stopStartingAt?: string } = {},
  ): Promise<ImportSplitResult> {
    const lines = text.split(/\r?\n/u);
    const sendable = lines.filter((line) => !looksLikeCredential(line));
    const chunks = importSplitChunks(sendable.join("\n"), this.#options.batchCharacters);
    const answers: (readonly ImportSplitItem[] | undefined)[] = chunks.map(() => undefined);
    const invocation = this.#options.newId();
    let next = 0;
    let failedChunks = 0;
    let failure: string | null = null;
    const work = async () => {
      while (next < chunks.length && failure !== DAILY_LIMIT_REACHED) {
        const index = next;
        next += 1;
        const chunk = chunks[index] ?? "";
        const key = createHash("sha256").update(importSplitPrompt(chunk)).digest("base64url");
        try {
          const known = await options.cache?.read(key);
          if (known !== undefined) {
            answers[index] = parseImportSplit(known, chunk);
            continue;
          }
          if (options.stopStartingAt !== undefined && this.#options.now() >= options.stopStartingAt)
            continue;
          const { output, items } = await judgeWithModel({
            ask: (attempt) => this.#askSplit(chunk, `${invocation}:${index}`, attempt),
            parse: (output) => ({ output, items: parseImportSplit(output, chunk) }),
          });
          await options.cache?.write(key, output);
          answers[index] = items;
        } catch (error) {
          failedChunks += 1;
          failure = memoryClassificationFailureCode(error);
          this.#options.onFailure(error);
        }
      }
    };
    await Promise.all(Array.from({ length: IMPORT_SPLIT_CONCURRENCY }, work));
    const answered = answers.filter((items) => items !== undefined);
    return {
      items: answered.flat(),
      chunks: chunks.length,
      failedChunks,
      pendingChunks: chunks.length - answered.length - failedChunks,
      refusedLines: lines.length - sendable.length,
      failure,
    };
  }

  async #askSplit(chunk: string, invocationId: string, attempt: number): Promise<string> {
    const prompt = importSplitPrompt(chunk);
    const maxOutputTokens = Math.min(
      IMPORT_SPLIT_OUTPUT_TOKENS_MAXIMUM,
      OUTPUT_TOKENS_BASE + 2 * [...chunk].length,
    );
    const estimate = this.#options.model.estimateMicros(prompt, maxOutputTokens);
    if (!this.#reserve(estimate)) throw new Error(DAILY_LIMIT_REACHED);
    let cost = estimate;
    try {
      const result = await this.#options.model.generate({
        invocationId: `${invocationId}:${attempt}`,
        prompt,
        maxOutputTokens,
        dataClassification: "private",
      });
      cost = result.costMicros;
      return result.output;
    } finally {
      this.#settle(estimate, cost);
    }
  }

  async classify(texts: readonly string[]): Promise<readonly MemoryClassification[]> {
    const results: MemoryClassification[] = texts.map(() => UNCLASSIFIED);
    const pending: { readonly id: string; readonly text: string }[] = [];
    for (const [index, text] of texts.entries()) {
      if (looksLikeCredential(text)) results[index] = CREDENTIAL_TEXT;
      else pending.push({ id: String(index), text });
    }
    const invocation = this.#options.newId();
    for (const [batchIndex, batch] of this.#batches(pending).entries()) {
      const ids = batch.map(({ id }) => id);
      try {
        const verdicts = await judgeWithModel({
          ask: (attempt) => this.#ask(batch, `${invocation}:${batchIndex}`, attempt),
          parse: (output) => parseMemoryClassifications(output, ids),
        });
        for (const id of ids) {
          const verdict = verdicts.get(id);
          if (verdict) results[Number(id)] = verdict;
        }
      } catch (error) {
        this.#options.onFailure(error);
      }
    }
    return results;
  }
}
