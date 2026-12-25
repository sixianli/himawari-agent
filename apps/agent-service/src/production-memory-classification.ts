import { MEMORY_CATEGORY_NAMES } from "@himawari-agent/gateway-contracts";
import { MEMORY_CLASSIFICATION, MEMORY_IMPORT_SPLIT } from "@himawari-agent/prompt-catalog";
import { containsCredential } from "@himawari-agent/sensitive-capture";
import { jsonAnswer, judgeWithModel } from "./auxiliary-judgment.js";
import { BudgetedModel, type BudgetedModelOptions } from "./budgeted-model.js";

export type MemoryClassificationCategory = (typeof MEMORY_CATEGORY_NAMES)[number];

export interface MemoryClassification {
  readonly category: MemoryClassificationCategory;
  readonly failed: boolean;
}

export interface MemoryClassifierOptions extends BudgetedModelOptions {
  readonly batchCharacters: number;
  readonly outputTokensPerItem: number;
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

export function parseMemoryClassifications(
  output: string,
  ids: readonly string[],
): ReadonlyMap<string, MemoryClassification> {
  const parsed = jsonAnswer(output, "MEMORY_CLASSIFICATION_RESPONSE_INVALID");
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

export interface ImportSplitItem {
  readonly text: string;
  readonly category: MemoryClassificationCategory;
}

export function importSplitPrompt(text: string): string {
  return [MEMORY_IMPORT_SPLIT.text, JSON.stringify({ text })].join("\n");
}

export function parseImportSplit(output: string): readonly ImportSplitItem[] {
  const parsed = jsonAnswer(output, "MEMORY_IMPORT_SPLIT_RESPONSE_INVALID");
  const entries =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { memories?: unknown }).memories
      : undefined;
  if (!Array.isArray(entries)) throw new Error("MEMORY_IMPORT_SPLIT_RESPONSE_INVALID");
  const items: ImportSplitItem[] = [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const value = entry as Record<string, unknown>;
    const text = typeof value["text"] === "string" ? value["text"].trim() : "";
    if (!text || [...text].length > IMPORT_SPLIT_TEXT_MAXIMUM) continue;
    const category = (
      typeof value["category"] === "string" && CATEGORIES.has(value["category"])
        ? value["category"]
        : "other"
    ) as MemoryClassificationCategory;
    items.push({ text, category });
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
  readonly model: Pick<BudgetedModel, "ask">;
  readonly #options: MemoryClassifierOptions;

  constructor(options: MemoryClassifierOptions) {
    this.#options = options;
    this.model = new BudgetedModel(options);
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

  #ask(
    batch: readonly { readonly id: string; readonly text: string }[],
    invocationId: string,
    attempt: number,
  ): Promise<string> {
    const prompt = memoryClassificationPrompt(batch);
    const maxOutputTokens = OUTPUT_TOKENS_BASE + batch.length * this.#options.outputTokensPerItem;
    return this.model.ask(prompt, maxOutputTokens, `${invocationId}:${attempt}`);
  }

  async split(text: string): Promise<{
    readonly items: readonly ImportSplitItem[];
    readonly failedChunks: number;
    readonly refusedLines: number;
  }> {
    const lines = text.split(/\r?\n/u);
    const sendable = lines.filter((line) => !looksLikeCredential(line));
    const items: ImportSplitItem[] = [];
    let failedChunks = 0;
    const invocation = this.#options.newId();
    const chunks = importSplitChunks(sendable.join("\n"), this.#options.batchCharacters);
    for (const [index, chunk] of chunks.entries()) {
      try {
        items.push(
          ...(await judgeWithModel({
            ask: (attempt) => this.#askSplit(chunk, `${invocation}:${index}`, attempt),
            parse: parseImportSplit,
          })),
        );
      } catch (error) {
        failedChunks += 1;
        this.#options.onFailure(error);
      }
    }
    return { items, failedChunks, refusedLines: lines.length - sendable.length };
  }

  #askSplit(chunk: string, invocationId: string, attempt: number): Promise<string> {
    const prompt = importSplitPrompt(chunk);
    const maxOutputTokens = Math.min(
      IMPORT_SPLIT_OUTPUT_TOKENS_MAXIMUM,
      OUTPUT_TOKENS_BASE + 2 * [...chunk].length,
    );
    return this.model.ask(prompt, maxOutputTokens, `${invocationId}:${attempt}`);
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
