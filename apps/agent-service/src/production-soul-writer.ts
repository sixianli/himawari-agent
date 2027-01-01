import {
  type ActionUndoPlan,
  type ClockPort,
  type JsonObject,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  SOUL_MAXIMUM_CHARACTERS,
  type SoulVersion,
  type StandingRequestConfirmation,
  type StandingRequestQuestion,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
import {
  TOOL_RESULT_SOUL_CHANGED,
  TOOL_RESULT_SOUL_INVALID,
  TOOL_RESULT_SOUL_LINE,
  TOOL_RESULT_SOUL_NOT_ASKED,
  TOOL_RESULT_SOUL_QUOTE,
  TOOL_RESULT_SOUL_SECRET,
  TOOL_SOUL_UPDATE,
} from "@himawari-agent/prompt-catalog";
import { containsCredential } from "@himawari-agent/sensitive-capture";
import {
  type CurrentSoul,
  type ProductionSoulBook,
  soulProposalKey,
} from "./production-soul-book.js";
import {
  applySoulChanges,
  type SoulChange,
  SoulTextError,
  soulChangesBetween,
} from "./soul-text.js";
import { findStandingWords, recentMessages, type StandingWordsProblem } from "./standing-words.js";

export const SOUL_UPDATE_TOOL = "soul_update";
export const SOUL_UPDATE_CAPABILITY_REF = "soul.update";

const QUOTE_LIMIT = 2_000;
const CHANGES_LIMIT = 20;

const NOTES = {
  SOUL_INVALID: TOOL_RESULT_SOUL_INVALID.text,
  SOUL_LINE_NOT_FOUND: TOOL_RESULT_SOUL_LINE.text,
  SOUL_QUOTE_NOT_FOUND: TOOL_RESULT_SOUL_QUOTE.text,
  SOUL_NOT_ASKED: TOOL_RESULT_SOUL_NOT_ASKED.text,
  SOUL_SECRET: TOOL_RESULT_SOUL_SECRET.text,
  SOUL_CHANGED: TOOL_RESULT_SOUL_CHANGED.text,
} as const;

const WORDS_PROBLEMS: Readonly<Record<StandingWordsProblem, keyof typeof NOTES>> = {
  quote_not_whole: "SOUL_QUOTE_NOT_FOUND",
  quote_not_owner: "SOUL_QUOTE_NOT_FOUND",
  not_confirmed: "SOUL_NOT_ASKED",
  unanswered: "SOUL_NOT_ASKED",
};

export class SoulToolError extends Error {
  readonly code: ToolFailureCode;
  readonly note: string;
  constructor(code: ToolFailureCode, note: string) {
    super(code);
    this.name = "SoulToolError";
    this.code = code;
    this.note = note;
  }
}

export const SOUL_CHANGES_SCHEMA = {
  type: "array",
  minItems: 1,
  maxItems: CHANGES_LIMIT,
  items: {
    type: "object",
    properties: {
      oldText: { type: "string", minLength: 1, maxLength: SOUL_MAXIMUM_CHARACTERS },
      newText: { type: "string", minLength: 1, maxLength: SOUL_MAXIMUM_CHARACTERS },
      below: { type: "string", minLength: 1, maxLength: SOUL_MAXIMUM_CHARACTERS },
    },
    additionalProperties: false,
  },
} as const;

export function soulUpdateDescriptor(): RuntimeToolDescriptor {
  return {
    name: SOUL_UPDATE_TOOL,
    capabilityRef: SOUL_UPDATE_CAPABILITY_REF,
    description: TOOL_SOUL_UPDATE.text,
    parameters: {
      type: "object",
      properties: {
        edits: SOUL_CHANGES_SCHEMA,
        quote: { type: "string", minLength: 1, maxLength: QUOTE_LIMIT },
      },
      required: ["edits", "quote"],
      additionalProperties: false,
    },
  };
}

function refuse(code: keyof typeof NOTES, detail?: string, soul?: CurrentSoul): never {
  const note = detail ? `${NOTES[code]}（${detail}）` : NOTES[code];
  throw new SoulToolError(
    code,
    soul ? `${note}\n\n现在是第 ${soul.version} 版：\n${soul.text}` : note,
  );
}

export function soulChangesArgument(args: JsonObject): readonly SoulChange[] {
  const changes = args["edits"];
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > CHANGES_LIMIT)
    refuse("SOUL_INVALID", `edits 要写 1 到 ${CHANGES_LIMIT} 项`);
  return changes.map((change) => {
    const field = (name: string): string | null => {
      const value = (change as Record<string, unknown> | null)?.[name];
      return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
    };
    const [before, after, below] = [field("oldText"), field("newText"), field("below")];
    if (before === null && after === null)
      refuse("SOUL_INVALID", "每一项至少要有 oldText 或 newText");
    if ([after, before, below].some((line) => line !== null && containsCredential(line)))
      refuse("SOUL_SECRET");
    return { before, after, below: before === null ? below : null };
  });
}

export function changedSoul(soul: CurrentSoul, changes: readonly SoulChange[]): string {
  try {
    return applySoulChanges(soul.text, changes);
  } catch (error) {
    if (!(error instanceof SoulTextError)) throw error;
    return refuse(
      error.code === "SOUL_LINE_NOT_FOUND" ? "SOUL_LINE_NOT_FOUND" : "SOUL_INVALID",
      error.detail,
      soul,
    );
  }
}

export function soulWriteKey(invocation: Pick<RuntimeToolInvocation, "runId" | "toolCallId">) {
  return `chat:${invocation.runId}:${invocation.toolCallId}`;
}

function linesOf(changes: readonly SoulChange[], side: "before" | "after"): string | null {
  return changes.flatMap((change) => change[side] ?? []).join("\n") || null;
}

export interface SoulActionDescription {
  readonly version: number;
  readonly before: string | null;
  readonly after: string | null;
  readonly live: boolean;
}

export interface ProductionSoulWriterOptions {
  readonly book: ProductionSoulBook;
  readonly threads: Pick<ThreadRepositoryPort, "read" | "listMessages">;
  readonly clock: ClockPort;
  readonly standingRequest?: (
    question: StandingRequestQuestion,
  ) => Promise<StandingRequestConfirmation>;
  readonly bringBackRules: (numbers: readonly number[], undoId: string) => Promise<void>;
  readonly movedRules: (version: SoulVersion) => Promise<readonly number[]>;
  readonly onChanged: () => Promise<void>;
}

export class ProductionSoulWriter {
  readonly #options: ProductionSoulWriterOptions;

  constructor(options: ProductionSoulWriterOptions) {
    this.#options = options;
  }

  async run(
    invocation: RuntimeToolInvocation,
    { external }: { readonly external: boolean },
  ): Promise<unknown> {
    const { book } = this.#options;
    const key = soulWriteKey(invocation);
    const saved = await book.savedAs(key);
    if (saved) return this.#written(saved);
    const changes = soulChangesArgument(invocation.arguments);
    const quote = String(invocation.arguments["quote"] ?? "").trim();
    if (quote === "") refuse("SOUL_QUOTE_NOT_FOUND");
    const soul = await book.current();
    const text = changedSoul(soul, changes);
    const said = await this.#said(invocation, quote, changes, external);
    const version = await book.save({
      expectedVersion: soul.version,
      text,
      source: "chat",
      key,
      runId: invocation.runId,
      evidence: { quotes: [{ text: quote, saidAt: said }] },
    });
    if (!version) return refuse("SOUL_CHANGED", undefined, await book.current());
    await this.#options.onChanged();
    return this.#written(version);
  }

  async #said(
    invocation: RuntimeToolInvocation,
    quote: string,
    changes: readonly SoulChange[],
    external: boolean,
  ): Promise<string | null> {
    const { book, threads, standingRequest } = this.#options;
    const existing = linesOf(changes, "before");
    const messages = await recentMessages(
      threads,
      book.scope,
      invocation.context?.threadId ?? null,
    );
    const words = await findStandingWords({
      messages,
      readText: (ref) => book.read(ref),
      standingRequest,
      change:
        existing === null ? "add" : linesOf(changes, "after") === null ? "withdraw" : "replace",
      rule: linesOf(changes, "after"),
      existing,
      agreed: false,
      quote,
      external,
      ownerChose: false,
    });
    if (typeof words === "string") return refuse(WORDS_PROBLEMS[words]);
    return (
      messages.find(({ contentRef }) => String(contentRef) === words.ownerMessage)?.committedAt ??
      null
    );
  }

  async #written(version: SoulVersion) {
    return { version: version.version, changes: await this.changesIn(version) };
  }

  async changesIn(version: SoulVersion): Promise<readonly SoulChange[]> {
    const { book } = this.#options;
    const earlier = await book.version(version.version - 1);
    return earlier ? soulChangesBetween(await book.text(earlier), await book.text(version)) : [];
  }

  async #savedBy(output: unknown): Promise<SoulVersion | undefined> {
    const { version, proposal } = (output ?? {}) as Record<string, unknown>;
    const { book } = this.#options;
    if (typeof proposal === "string") return book.savedAs(soulProposalKey(proposal));
    return typeof version === "number" ? book.version(version) : undefined;
  }

  async describeAction(output: unknown): Promise<SoulActionDescription | undefined> {
    const saved = await this.#savedBy(output);
    if (!saved) return undefined;
    const changes = await this.changesIn(saved);
    const [latest] = await this.#options.book.versions();
    return {
      version: saved.version,
      before: linesOf(changes, "before"),
      after: linesOf(changes, "after"),
      live: latest?.version === saved.version,
    };
  }

  async planUndo(output: unknown): Promise<ActionUndoPlan> {
    const { book, bringBackRules, movedRules, onChanged } = this.#options;
    const saved = await this.#savedBy(output);
    if (!saved || saved.version < 2) return "gone";
    const [latest] = await book.versions();
    if (latest?.version !== saved.version) return "changed";
    return {
      apply: async (undoId) => {
        const restored = await book.restore({
          expectedVersion: saved.version,
          version: saved.version - 1,
          key: `undo:${saved.version}`,
        });
        if (!restored) return "changed";
        await bringBackRules(await movedRules(saved), undoId);
        await onChanged();
        return "undone";
      },
    };
  }
}
