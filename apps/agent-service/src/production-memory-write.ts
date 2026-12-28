import { createHash } from "node:crypto";
import path from "node:path";
import {
  type ActionUndoPlan,
  attachmentTags,
  type ClockPort,
  DEFAULT_MEMORY_ATTRIBUTES,
  type DecisionLedgerPort,
  type DurableMemoryService,
  MAIL_INBOX_SOURCE_KIND,
  MEMORY_CATEGORIES,
  MEMORY_DERIVATION_MAX_BASIS,
  type MemoryBookStorePort,
  type MemoryCategory,
  type MemoryDerivationWrite,
  type MemoryEvidenceAnswer,
  type MemoryEvidenceQuestion,
  type MemoryEvidenceTurn,
  type MemoryPersonMention,
  namedAttachments,
  type OwnerTimeZoneReader,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProductConfiguration,
  type ProductMemoryRecord,
  type ProductMemoryStatePort,
  type RuntimeQuotedToolResult,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type StandingRequestChange,
  type StandingRequestConfirmation,
  type StandingRequestQuestion,
  type ThreadRepositoryPort,
  textHoldsQuote,
} from "@himawari-agent/application";
import { storedClassification } from "@himawari-agent/application/runtime-port";
import {
  type MemoryOriginName,
  memoryOriginRank,
  mergedOutsideOrigin,
} from "@himawari-agent/gateway-contracts";
import { localDay } from "@himawari-agent/memory-engine";
import {
  TOOL_MEMORY_FORGET,
  TOOL_MEMORY_IMPORT,
  TOOL_MEMORY_SAVE,
  TOOL_MEMORY_UPDATE,
} from "@himawari-agent/prompt-catalog";
import { containsCredential } from "@himawari-agent/sensitive-capture";
import {
  externalContentSourceRefs,
  INBOX_EVENT_MESSAGE_PREFIX,
} from "./context-external-content.js";
import type { ProductionMemoryFileImport } from "./production-memory-file-import.js";
import { quotesPartOfSentence, quotesWholeSentences } from "./standing-request.js";

export const MEMORY_SAVE_CAPABILITY_REF = "memory.save";
export const MEMORY_UPDATE_CAPABILITY_REF = "memory.update";
export const MEMORY_FORGET_CAPABILITY_REF = "memory.forget";
export const MEMORY_IMPORT_CAPABILITY_REF = "memory.import";

export const MEMORY_WRITE_POLICY_VERSION = "memory-write:v1";
export const DEFAULT_MEMORY_WRITE_CHARACTERS = 300;
export const DEFAULT_MEMORY_WRITES_PER_RUN = 50;
const QUOTE_LIMIT = 500;
const OWNER_MESSAGES_CHECKED = 6;
const CONVERSATION_TURNS_SHOWN = 6;
const MESSAGES_SCANNED = 200;
const RULE_IMPORTANCE = 900;
const TRACKED_RUNS = 256;
const PEOPLE_LIMIT = 8;
const NAME_LIMIT = 64;
const RELATION_LIMIT = 32;
const SAVE_ARGUMENTS = ["text", "source", "category", "quote", "basedOn", "people"];
const UPDATE_ARGUMENTS = ["number", "text", "source", "quote", "basedOn", "people"];
export const MEMORY_SOURCES = [
  "owner_said",
  "owner_agreed",
  "owner_file",
  "outside",
  "inferred",
] as const;
export type MemorySource = (typeof MEMORY_SOURCES)[number];
const SOURCE_SET: ReadonlySet<string> = new Set(MEMORY_SOURCES);
const FORGET_ARGUMENTS = ["number", "quote"];
const IMPORT_ARGUMENTS = ["path"];
const PATH_LIMIT = 1024;
const CATEGORY_SET: ReadonlySet<string> = new Set(MEMORY_CATEGORIES);

export type MemoryWriteErrorCode =
  | "MEMORY_WRITE_INPUT_INVALID"
  | "MEMORY_WRITE_TOO_LONG"
  | "MEMORY_WRITE_SECRET"
  | "MEMORY_WRITE_EVIDENCE_MISSING"
  | "MEMORY_WRITE_QUOTE_NOT_OWNER"
  | "MEMORY_WRITE_QUOTE_NOT_FOUND"
  | "MEMORY_WRITE_MEANING_NOT_CONFIRMED"
  | "MEMORY_WRITE_MEANING_UNANSWERED"
  | "MEMORY_WRITE_FILE_NOT_ASKED"
  | "MEMORY_WRITE_FILE_CHECK_UNANSWERED"
  | "MEMORY_WRITE_FILE_NOT_FOUND"
  | "MEMORY_WRITE_FILE_UNREADABLE"
  | MemoryFileUnfinishedCode
  | "MEMORY_WRITE_OWNER_WORDS_KEPT"
  | "MEMORY_WRITE_BASIS_INVALID"
  | "MEMORY_WRITE_NOT_FOUND"
  | "MEMORY_WRITE_RULE_NEEDS_OWNER_WORDS"
  | "MEMORY_WRITE_RULE_QUOTE_NOT_WHOLE"
  | "MEMORY_WRITE_RULE_NOT_CONFIRMED"
  | "MEMORY_WRITE_RULE_CHECK_UNANSWERED"
  | "MEMORY_WRITE_RUN_LIMIT"
  | "MEMORY_WRITE_CHANGED"
  | "MEMORY_WRITE_PAUSED"
  | "MEMORY_WRITE_UNAVAILABLE";

export class MemoryWriteError extends Error {
  readonly code: MemoryWriteErrorCode;
  constructor(code: MemoryWriteErrorCode) {
    super(code);
    this.code = code;
  }
}

export type MemoryFileUnfinishedCode =
  | "MEMORY_WRITE_FILE_UNFINISHED"
  | "MEMORY_WRITE_FILE_DAILY_LIMIT"
  | "MEMORY_WRITE_FILE_SPLIT_FAILED";

export class MemoryFileUnfinishedError extends MemoryWriteError {
  declare readonly code: MemoryFileUnfinishedCode;
  readonly partsRead: number;
  readonly parts: number;
  constructor(
    code: MemoryFileUnfinishedCode,
    progress: { readonly partsRead: number; readonly parts: number },
  ) {
    super(code);
    this.partsRead = progress.partsRead;
    this.parts = progress.parts;
  }
}

export interface MemoryWriteLimits {
  readonly maximumCharacters: number;
  readonly maximumWritesPerRun: number;
}

export function memoryWriteToolDescriptors(
  limits: MemoryWriteLimits,
): readonly RuntimeToolDescriptor[] {
  const text = { type: "string", minLength: 1, maxLength: limits.maximumCharacters } as const;
  const quote = { type: "string", minLength: 1, maxLength: QUOTE_LIMIT } as const;
  const basedOn = {
    type: "array",
    items: { type: "integer", minimum: 1 },
    minItems: 1,
    maxItems: MEMORY_DERIVATION_MAX_BASIS,
  } as const;
  const source = { type: "string", enum: [...MEMORY_SOURCES] } as const;
  const people = {
    type: "array",
    maxItems: PEOPLE_LIMIT,
    items: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 1, maxLength: NAME_LIMIT },
        relation: { type: "string", minLength: 1, maxLength: RELATION_LIMIT },
      },
      required: ["name"],
      additionalProperties: false,
    },
  } as const;
  return [
    {
      name: "memory_create",
      capabilityRef: MEMORY_SAVE_CAPABILITY_REF,
      capabilityHandleRef: null,
      description: TOOL_MEMORY_SAVE.text,
      quoteArgument: "quote",
      parameters: {
        type: "object",
        properties: {
          text,
          source,
          category: { type: "string", enum: [...MEMORY_CATEGORIES] },
          quote,
          basedOn,
          people,
        },
        required: ["text", "source"],
        additionalProperties: false,
      },
    },
    {
      name: "memory_update",
      capabilityRef: MEMORY_UPDATE_CAPABILITY_REF,
      capabilityHandleRef: null,
      description: TOOL_MEMORY_UPDATE.text,
      quoteArgument: "quote",
      parameters: {
        type: "object",
        properties: {
          number: { type: "integer", minimum: 1 },
          text,
          source,
          quote,
          basedOn,
          people,
        },
        required: ["number", "text", "source"],
        additionalProperties: false,
      },
    },
    {
      name: "memory_delete",
      capabilityRef: MEMORY_FORGET_CAPABILITY_REF,
      capabilityHandleRef: null,
      description: TOOL_MEMORY_FORGET.text,
      parameters: {
        type: "object",
        properties: { number: { type: "integer", minimum: 1 }, quote },
        required: ["number"],
        additionalProperties: false,
      },
    },
    {
      name: "memory_import",
      capabilityRef: MEMORY_IMPORT_CAPABILITY_REF,
      capabilityHandleRef: null,
      description: TOOL_MEMORY_IMPORT.text,
      parameters: {
        type: "object",
        properties: { path: { type: "string", minLength: 1, maxLength: PATH_LIMIT } },
        required: ["path"],
        additionalProperties: false,
      },
    },
  ];
}

type MemoryId = ProductMemoryRecord["id"];
type GenerationId = Parameters<DurableMemoryService["delete"]>[1];

export interface ProductionMemoryWriterOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly memory: Pick<
    DurableMemoryService,
    "applyProposal" | "trash" | "recover" | "restoreVersion"
  >;
  readonly state: Pick<ProductMemoryStatePort, "read" | "byNumber" | "numbers" | "listHistory">;
  readonly book: Pick<MemoryBookStorePort, "directGeneration" | "readSettings" | "recordPeople">;
  readonly ledger?: Pick<DecisionLedgerPort, "append">;
  readonly threads: Pick<ThreadRepositoryPort, "read" | "listMessages">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly timeZone: OwnerTimeZoneReader;
  readonly limits: MemoryWriteLimits;
  readonly standingRequest?: (
    question: StandingRequestQuestion,
  ) => Promise<StandingRequestConfirmation>;
  readonly evidence?: (question: MemoryEvidenceQuestion) => Promise<MemoryEvidenceAnswer>;
}

export interface MemoryOwnerWords {
  readonly text: string;
  readonly saidAt: string;
  readonly ref: string;
  readonly before: string | null;
}

export interface MemoryWriteInput {
  readonly key: string;
  readonly runId: string;
  readonly threadId: string | null;
  readonly text: string;
  readonly source?: MemorySource;
  readonly category?: MemoryCategory;
  readonly quote?: string;
  readonly basedOn?: readonly number[];
  readonly people?: readonly MemoryWritePerson[];
  readonly externalOrigins?: readonly string[];
  readonly quotedFrom?: readonly MemoryQuotedSource[];
  readonly ownerWords?: readonly MemoryOwnerWords[];
  readonly batchId?: string;
  readonly mayReplaceOwnerWords?: boolean;
  readonly ownerChose?: boolean;
}

export interface MemoryForgetInput {
  readonly runId: string;
  readonly number: number;
  readonly threadId?: string | null;
  readonly quote?: string;
  readonly externalOrigins?: readonly string[];
  readonly ownerChose?: boolean;
}

export interface MemoryQuotedSource {
  readonly origin: MemoryOriginName;
  readonly path: string | null;
}

interface CheckedWrite {
  readonly text: string;
  readonly quote: string | null;
  readonly derivation: MemoryDerivationWrite | undefined;
  readonly origin: MemoryOriginName;
  readonly verified: boolean;
  readonly inferred: boolean;
  readonly evidenceRefs: readonly string[];
}

interface OwnerEvidence {
  readonly text: string;
  readonly saidAt: string;
  readonly ref: string;
  readonly before: { readonly text: string; readonly ref: string | null } | null;
}

export interface OwnerFile {
  readonly name: string;
  readonly ref: string;
  readonly original: string | null;
  readonly kind: string | null;
  readonly messageRef: string;
  readonly card: string;
}

type VisibleMessages = readonly Pick<
  Awaited<ReturnType<ThreadRepositoryPort["listMessages"]>>[number],
  "role" | "contentRef"
>[];

export interface MemoryConversation {
  readonly owners: readonly {
    readonly text: string;
    readonly saidOn: string;
    readonly ref: string;
    readonly before: string | null;
  }[];
  readonly files: readonly OwnerFile[];
  readonly turns: readonly MemoryEvidenceTurn[];
}

interface StandingWords {
  readonly quote: string | null;
  readonly ownerMessage: string | null;
  readonly before: string | null;
}

export interface MemoryWriteResult {
  readonly number: number;
  readonly memoryId: MemoryId;
  readonly replayed: boolean;
}

export interface MemoryWritePerson {
  readonly name: string;
  readonly relation?: string;
}

export type MemoryWriteAction = "save" | "update" | "forget";
export type MemoryToolAction = MemoryWriteAction | "import";

export interface MemoryWriteAuditRecord {
  readonly action: MemoryToolAction;
  readonly outcome: "written" | "replayed" | "rejected";
  readonly code: string | null;
  readonly runId: string;
}

function namesFile(filePath: string, name: string): boolean {
  const extension = path.posix.extname(name);
  return path.posix.basename(filePath).startsWith(path.posix.basename(name, extension));
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

export class ProductionMemoryWriter {
  readonly #options: ProductionMemoryWriterOptions;
  readonly #writesPerRun = new Map<string, number>();

  constructor(options: ProductionMemoryWriterOptions) {
    this.#options = options;
  }

  get checksMeaning(): boolean {
    return this.#options.evidence !== undefined;
  }

  #scope() {
    const { ownerId, agentId } = this.#options.configuration;
    return { ownerId, agentId };
  }

  async #readText(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref);
    if (!payload) return undefined;
    return new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#options.protector.unprotect({ ...this.#scope(), payload }),
    );
  }

  #countWrite(runId: string): void {
    const used = this.#writesPerRun.get(runId) ?? 0;
    if (used >= this.#options.limits.maximumWritesPerRun)
      throw new MemoryWriteError("MEMORY_WRITE_RUN_LIMIT");
    this.#writesPerRun.delete(runId);
    this.#writesPerRun.set(runId, used + 1);
    for (const stale of this.#writesPerRun.keys()) {
      if (this.#writesPerRun.size <= TRACKED_RUNS) break;
      this.#writesPerRun.delete(stale);
    }
  }

  async #ownerEvidence(
    input: MemoryWriteInput,
    quote: string,
    agreed: boolean,
  ): Promise<OwnerEvidence | undefined> {
    if (input.ownerWords) {
      const words = input.ownerWords.find(
        ({ text, before }) => textHoldsQuote(quote, text) && (!agreed || before !== null),
      );
      return words
        ? {
            text: words.text,
            saidAt: words.saidAt,
            ref: words.ref,
            before: words.before === null ? null : { text: words.before, ref: null },
          }
        : undefined;
    }
    const visible = await this.#visibleMessages(input.threadId);
    const owners = visible.filter(({ role }) => role === "owner").slice(-OWNER_MESSAGES_CHECKED);
    for (const message of owners.reverse()) {
      const text = await this.#readText(message.contentRef);
      if (text === undefined || !textHoldsQuote(quote, text)) continue;
      const previous = visible[visible.indexOf(message) - 1];
      const said = previous?.role === "agent" ? previous : undefined;
      if (agreed && !said) continue;
      return {
        text,
        saidAt: message.committedAt,
        ref: String(message.contentRef),
        before: said
          ? {
              text: (await this.#readText(said.contentRef)) ?? "",
              ref: String(said.contentRef),
            }
          : null,
      };
    }
    return undefined;
  }

  async #recentMessages(threadId: string | null, until?: string) {
    if (threadId === null) return [];
    const { ownerId, agentId } = this.#scope();
    const id = threadId as NonNullable<ProductMemoryRecord["sourceThreadId"]>;
    const thread = await this.#options.threads.read(ownerId, agentId, id);
    if (!thread) return [];
    const last =
      until === undefined
        ? thread.messageWatermark
        : await this.#sequenceAt(id, thread.messageWatermark, until);
    const messages = await this.#options.threads.listMessages(
      ownerId,
      agentId,
      id,
      Math.max(0, last - MESSAGES_SCANNED),
      MESSAGES_SCANNED,
    );
    return messages.filter(
      ({ status, sequence }) => status === "committed" && (until === undefined || sequence <= last),
    );
  }

  async #sequenceAt(
    threadId: NonNullable<ProductMemoryRecord["sourceThreadId"]>,
    watermark: number,
    until: string,
  ): Promise<number> {
    const { ownerId, agentId } = this.#scope();
    let before = 0;
    let after = watermark + 1;
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      const [message] = await this.#options.threads.listMessages(
        ownerId,
        agentId,
        threadId,
        middle - 1,
        1,
      );
      if (message && message.sequence < after && message.committedAt <= until)
        before = message.sequence;
      else after = middle;
    }
    return before;
  }

  async conversationAt(threadId: string, until: string): Promise<MemoryConversation> {
    const visible = await this.#visibleMessages(threadId, until);
    const owners: MemoryConversation["owners"][number][] = [];
    for (const message of visible
      .filter(({ role }) => role === "owner")
      .slice(-OWNER_MESSAGES_CHECKED)
      .reverse()) {
      const text = await this.#readText(message.contentRef);
      if (text === undefined) continue;
      const previous = visible[visible.indexOf(message) - 1];
      owners.push({
        text: namedAttachments(text),
        saidOn: localDay(message.committedAt, this.#options.timeZone),
        ref: String(message.contentRef),
        before:
          previous?.role === "agent" ? ((await this.#readText(previous.contentRef)) ?? null) : null,
      });
    }
    return {
      owners,
      files: await this.#filesOf(visible),
      turns: await this.#turnsOf(visible),
    };
  }

  async #visibleMessages(threadId: string | null, until?: string) {
    return (await this.#recentMessages(threadId, until)).filter(
      ({ id, role, internal }) =>
        internal !== true &&
        !String(id).startsWith(INBOX_EVENT_MESSAGE_PREFIX) &&
        (role === "owner" || role === "agent"),
    );
  }

  async #ownerFiles(threadId: string | null): Promise<readonly OwnerFile[]> {
    return this.#filesOf(await this.#visibleMessages(threadId));
  }

  async #filesOf(visible: VisibleMessages): Promise<readonly OwnerFile[]> {
    const owners = visible.filter(({ role }) => role === "owner").slice(-OWNER_MESSAGES_CHECKED);
    const files: OwnerFile[] = [];
    for (const message of owners.reverse()) {
      const text = (await this.#readText(message.contentRef)) ?? "";
      for (const { name, ref, original, kind } of attachmentTags(text)) {
        if (kind === "image") continue;
        files.push({
          name,
          ref,
          original,
          kind,
          messageRef: String(message.contentRef),
          card: (await this.#readText(ref)) ?? "",
        });
      }
    }
    return files;
  }

  async #inboxOrigins(
    threadId: string | null,
    quote: string,
  ): Promise<readonly MemoryOriginName[]> {
    const origins: MemoryOriginName[] = [];
    for (const message of await this.#recentMessages(threadId)) {
      const id = String(message.id);
      if (!id.startsWith(INBOX_EVENT_MESSAGE_PREFIX)) continue;
      const text = await this.#readText(message.contentRef);
      if (text === undefined || !textHoldsQuote(quote, text)) continue;
      const kind = id.slice(INBOX_EVENT_MESSAGE_PREFIX.length).split(":", 1)[0];
      origins.push(kind === MAIL_INBOX_SOURCE_KIND ? "mail" : "outside");
    }
    return origins;
  }

  async #conversation(threadId: string | null): Promise<readonly MemoryEvidenceTurn[]> {
    return this.#turnsOf(await this.#visibleMessages(threadId));
  }

  async #turnsOf(visible: VisibleMessages): Promise<readonly MemoryEvidenceTurn[]> {
    return Promise.all(
      visible.slice(-CONVERSATION_TURNS_SHOWN).map(async ({ role, contentRef }) => ({
        from: role === "owner" ? ("user" as const) : ("himawari" as const),
        text: namedAttachments((await this.#readText(contentRef)) ?? ""),
      })),
    );
  }

  async #ask(
    question: MemoryEvidenceQuestion,
    codes: { readonly refused: MemoryWriteErrorCode; readonly unanswered: MemoryWriteErrorCode },
  ): Promise<void> {
    const answer = (await this.#options.evidence?.(question)) ?? "unanswered";
    if (answer === "confirmed") return;
    throw new MemoryWriteError(answer === "not_confirmed" ? codes.refused : codes.unanswered);
  }

  async confirmStoreFile(input: {
    readonly threadId: string | null;
    readonly fileName: string;
    readonly passage: string | null;
  }): Promise<void> {
    await this.#ask(
      {
        asks: "store_file",
        conversation: await this.#conversation(input.threadId),
        fileName: input.fileName,
        passage: input.passage,
      },
      {
        refused: "MEMORY_WRITE_FILE_NOT_ASKED",
        unanswered: "MEMORY_WRITE_FILE_CHECK_UNANSWERED",
      },
    );
  }

  async fileToStore(input: {
    readonly threadId: string | null;
    readonly path: string;
  }): Promise<OwnerFile> {
    const file = (await this.#ownerFiles(input.threadId)).find(
      ({ name, card }) =>
        input.path === name || (namesFile(input.path, name) && card.includes(input.path)),
    );
    if (!file) throw new MemoryWriteError("MEMORY_WRITE_FILE_NOT_FOUND");
    await this.#assertCapturing();
    await this.confirmStoreFile({
      threadId: input.threadId,
      fileName: file.name,
      passage: null,
    });
    return file;
  }

  async #standingWords(input: {
    readonly change: StandingRequestChange;
    readonly rule: string | null;
    readonly existing: string | null;
    readonly source: MemorySource;
    readonly quote: string;
    readonly threadId: string | null;
    readonly external: boolean;
    readonly ownerChose: boolean;
  }): Promise<StandingWords> {
    if (
      (input.source !== "owner_said" && input.source !== "owner_agreed") ||
      input.quote.length === 0
    )
      throw new MemoryWriteError("MEMORY_WRITE_RULE_NEEDS_OWNER_WORDS");
    const visible = await this.#visibleMessages(input.threadId);
    const owners = visible.filter(({ role }) => role === "owner").slice(-OWNER_MESSAGES_CHECKED);
    let partly = false;
    for (const message of owners.reverse()) {
      const said = await this.#readText(message.contentRef);
      if (said === undefined) continue;
      if (!quotesWholeSentences(said, input.quote)) {
        partly ||= quotesPartOfSentence(said, input.quote);
        continue;
      }
      const previous = visible[visible.indexOf(message) - 1];
      const before = previous?.role === "agent" ? previous : undefined;
      if (input.source === "owner_agreed" && !before) continue;
      if (input.external && !input.ownerChose)
        await this.#confirmStanding({
          change: input.change,
          ownerMessage: said,
          quote: input.quote,
          himawariBefore: before ? ((await this.#readText(before.contentRef)) ?? null) : null,
          rule: input.rule,
          existing: input.existing,
        });
      return {
        quote: input.quote,
        ownerMessage: String(message.contentRef),
        before: before ? String(before.contentRef) : null,
      };
    }
    if (input.ownerChose) return { quote: null, ownerMessage: null, before: null };
    throw new MemoryWriteError(
      partly ? "MEMORY_WRITE_RULE_QUOTE_NOT_WHOLE" : "MEMORY_WRITE_QUOTE_NOT_OWNER",
    );
  }

  async #confirmStanding(question: StandingRequestQuestion): Promise<void> {
    const answer = (await this.#options.standingRequest?.(question)) ?? "unanswered";
    if (answer === "confirmed") return;
    throw new MemoryWriteError(
      answer === "not_confirmed"
        ? "MEMORY_WRITE_RULE_NOT_CONFIRMED"
        : "MEMORY_WRITE_RULE_CHECK_UNANSWERED",
    );
  }

  #checkedText(input: Pick<MemoryWriteInput, "text">, quote: string): string {
    const text = input.text.trim();
    if (text.length === 0) throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
    if ([...text].length > this.#options.limits.maximumCharacters)
      throw new MemoryWriteError("MEMORY_WRITE_TOO_LONG");
    if (containsCredential(text) || containsCredential(quote))
      throw new MemoryWriteError("MEMORY_WRITE_SECRET");
    return text;
  }

  async #checkedRule(
    input: MemoryWriteInput,
    existing?: ProductMemoryRecord,
  ): Promise<CheckedWrite> {
    const quote = input.quote?.trim() ?? "";
    const text = this.#checkedText(input, quote);
    if (input.ownerWords || (input.basedOn?.length ?? 0) > 0)
      throw new MemoryWriteError("MEMORY_WRITE_RULE_NEEDS_OWNER_WORDS");
    const source = input.source ?? "owner_said";
    const words = await this.#standingWords({
      change: existing ? "replace" : "add",
      rule: text,
      existing: existing ? ((await this.#readText(existing.contentRef)) ?? null) : null,
      source,
      quote,
      threadId: input.threadId,
      external: (input.externalOrigins?.length ?? 0) > 0,
      ownerChose: input.ownerChose === true,
    });
    return {
      text:
        source === "owner_said" && words.quote !== null && words.quote !== text
          ? `${words.quote}\n${text}`
          : text,
      quote: words.quote,
      derivation: undefined,
      origin: "owner",
      verified: true,
      inferred: false,
      evidenceRefs: [
        ...(words.ownerMessage === null ? [] : [words.ownerMessage]),
        ...(source === "owner_agreed" && words.before !== null ? [words.before] : []),
      ],
    };
  }

  async #writeText(ref: string, text: string): Promise<ProductMemoryRecord["dataClassification"]> {
    if (!(await this.#options.payloads.get(ref)))
      await this.#options.payloads.put(
        await this.#options.protector.protect({
          ...this.#scope(),
          ref,
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(text),
          createdAt: this.#options.clock.now(),
        }),
      );
    const payload = await this.#options.payloads.get(ref);
    if (!payload || payload.dataClassification === "restricted")
      throw new MemoryWriteError("MEMORY_WRITE_UNAVAILABLE");
    return storedClassification(payload.dataClassification);
  }

  async #basis(
    input: MemoryWriteInput,
    target: MemoryId | undefined,
  ): Promise<{
    readonly derivation: MemoryDerivationWrite | undefined;
    readonly outside: MemoryOriginName | undefined;
  }> {
    const basis: { memoryId: MemoryId; revision: number }[] = [];
    const origins: MemoryOriginName[] = [];
    for (const number of new Set(input.basedOn ?? [])) {
      const memoryId = await this.#options.state.byNumber({ ...this.#scope(), number });
      const record = memoryId ? await this.#options.state.read(memoryId) : undefined;
      if (
        !memoryId ||
        memoryId === target ||
        !record ||
        record.status !== "active" ||
        record.ownerId !== this.#scope().ownerId ||
        record.agentId !== this.#scope().agentId
      )
        throw new MemoryWriteError("MEMORY_WRITE_BASIS_INVALID");
      basis.push({ memoryId, revision: record.revision });
      origins.push(record.attributes?.origin ?? "unchecked");
    }
    return {
      derivation:
        basis.length === 0
          ? undefined
          : { batchId: input.batchId ?? `write:${input.runId}`, basis },
      outside: mergedOutsideOrigin(origins),
    };
  }

  async #checked(input: MemoryWriteInput, target?: MemoryId): Promise<CheckedWrite> {
    const quote = input.quote?.trim() ?? "";
    const text = this.#checkedText(input, quote);
    const source = input.source ?? (quote.length > 0 ? "owner_said" : "inferred");
    const { derivation, outside } = await this.#basis(input, target);
    if (source === "inferred") {
      if (quote.length > 0) throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
      if (derivation === undefined) throw new MemoryWriteError("MEMORY_WRITE_EVIDENCE_MISSING");
      return {
        text,
        quote: null,
        derivation,
        origin: outside ?? "inferred",
        verified: false,
        inferred: true,
        evidenceRefs: [],
      };
    }
    if (quote.length === 0) throw new MemoryWriteError("MEMORY_WRITE_EVIDENCE_MISSING");
    const found =
      source === "owner_file"
        ? await this.#fileEvidence(input, quote)
        : source === "outside"
          ? await this.#outsideEvidence(input, quote)
          : await this.#ownerWordsEvidence(input, quote, text, source);
    return { text, quote, derivation, inferred: false, ...found };
  }

  async #ownerWordsEvidence(
    input: MemoryWriteInput,
    quote: string,
    memory: string,
    source: "owner_said" | "owner_agreed",
  ): Promise<Pick<CheckedWrite, "origin" | "verified" | "evidenceRefs">> {
    const agreed = source === "owner_agreed";
    const words = await this.#ownerEvidence(input, quote, agreed);
    if (!words) throw new MemoryWriteError("MEMORY_WRITE_QUOTE_NOT_OWNER");
    if ((input.externalOrigins?.length ?? 0) > 0)
      await this.#ask(
        {
          asks: "meaning",
          ownerMessage: namedAttachments(words.text),
          saidOn: localDay(words.saidAt, this.#options.timeZone),
          quote,
          himawariBefore: words.before?.text ?? null,
          memory,
        },
        {
          refused: "MEMORY_WRITE_MEANING_NOT_CONFIRMED",
          unanswered: "MEMORY_WRITE_MEANING_UNANSWERED",
        },
      );
    return {
      origin: "owner",
      verified: true,
      evidenceRefs: [words.ref, ...(agreed && words.before?.ref ? [words.before.ref] : [])],
    };
  }

  async #fileEvidence(
    input: MemoryWriteInput,
    quote: string,
  ): Promise<Pick<CheckedWrite, "origin" | "verified" | "evidenceRefs">> {
    const read = (input.quotedFrom ?? []).flatMap(({ path: read }) => (read ? [read] : []));
    const file = (await this.#ownerFiles(input.threadId)).find(
      ({ name, card }) =>
        textHoldsQuote(quote, card) ||
        read.some((opened) => namesFile(opened, name) && card.includes(opened)),
    );
    if (!file) throw new MemoryWriteError("MEMORY_WRITE_QUOTE_NOT_FOUND");
    await this.confirmStoreFile({
      threadId: input.threadId,
      fileName: file.name,
      passage: quote,
    });
    return { origin: "file", verified: true, evidenceRefs: [file.messageRef, file.ref] };
  }

  async #outsideEvidence(
    input: MemoryWriteInput,
    quote: string,
  ): Promise<Pick<CheckedWrite, "origin" | "verified" | "evidenceRefs">> {
    const files = (await this.#ownerFiles(input.threadId)).filter(({ card }) =>
      textHoldsQuote(quote, card),
    );
    const origin = mergedOutsideOrigin([
      ...(input.quotedFrom ?? []).map((quoted) => quoted.origin),
      ...(await this.#inboxOrigins(input.threadId, quote)),
      ...files.map(() => "document" as const),
    ]);
    if (origin === undefined) throw new MemoryWriteError("MEMORY_WRITE_QUOTE_NOT_FOUND");
    return { origin, verified: false, evidenceRefs: files.map(({ ref }) => ref) };
  }

  async #assertCapturing(): Promise<void> {
    if ((await this.#options.book.readSettings(this.#scope())).capturePaused)
      throw new MemoryWriteError("MEMORY_WRITE_PAUSED");
  }

  async #afterWrite(
    action: "save" | "update",
    input: MemoryWriteInput,
    memoryId: MemoryId,
    contentRef: string,
    category: MemoryCategory | null,
    inferred: boolean,
  ): Promise<void> {
    const now = this.#options.clock.now();
    const people: MemoryPersonMention[] = (input.people ?? []).map((person) => ({
      name: person.name.trim(),
      aliases: [],
      relation: person.relation?.trim() || null,
      reverseRelation: null,
      personId: null,
      maybeSameAs: null,
    }));
    if (people.length > 0)
      await this.#options.book.recordPeople({ ...this.#scope(), memoryId, people, links: [], now });
    await this.#options.ledger?.append({
      id: `ledger:${hash(`memory-write:${action}:${input.key}`)}`,
      ...this.#scope(),
      kind: "memory_candidate",
      decidedAt: now,
      outcome: "kept",
      reasonCode: `memory_write_${action}`,
      subjectRef: memoryId,
      inputs: { memoryIds: [memoryId], ruleIds: [] },
      reasonRef: null,
      contentRef,
      costMicros: 0,
      durationMs: 0,
      category,
      confidencePermille: inferred ? 700 : 1000,
      inferred,
    });
  }

  async #numberOf(memoryId: MemoryId): Promise<number> {
    const [row] = await this.#options.state.numbers({ ...this.#scope(), memoryIds: [memoryId] });
    if (!row) throw new MemoryWriteError("MEMORY_WRITE_UNAVAILABLE");
    return row.number;
  }

  async #quoteRef(key: string, quote: string | null): Promise<string | null> {
    if (quote === null) return null;
    const ref = `memory-quote:chat:${key}`;
    await this.#writeText(ref, quote);
    return ref;
  }

  async save(input: MemoryWriteInput): Promise<MemoryWriteResult> {
    const category = input.category ?? "other";
    if (!CATEGORY_SET.has(category)) throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
    const key = hash(input.key);
    const memoryId = `memory:chat:${key}` as MemoryId;
    if (category === "rule" && (await this.#options.state.read(memoryId)))
      return { number: await this.#numberOf(memoryId), memoryId, replayed: true };
    const checked = await (category === "rule" ? this.#checkedRule(input) : this.#checked(input));
    const existing = await this.#options.state.read(memoryId);
    if (existing) return { number: await this.#numberOf(memoryId), memoryId, replayed: true };
    await this.#assertCapturing();
    this.#countWrite(input.runId);
    const contentRef = `memory-content:chat:${key}`;
    const classification = await this.#writeText(contentRef, checked.text);
    const quoteRef = await this.#quoteRef(key, checked.quote);
    const generation: GenerationId = await this.#options.book.directGeneration(this.#scope());
    await this.#options.memory.applyProposal(
      {
        decision: "create",
        memory: {
          id: memoryId,
          ...this.#scope(),
          contentRef,
          dataClassification: classification,
          sourceThreadId: input.threadId as NonNullable<ProductMemoryRecord["sourceThreadId"]>,
          sourceRefs: [
            contentRef,
            ...checked.evidenceRefs,
            ...(checked.verified
              ? []
              : externalContentSourceRefs(memoryId, input.externalOrigins ?? [])),
          ],
          inference: checked.inferred,
          confidencePermille: checked.inferred ? 700 : 1000,
          policyVersion: MEMORY_WRITE_POLICY_VERSION,
          attributes: {
            category,
            importancePermille: category === "rule" ? RULE_IMPORTANCE : 500,
            entities: [],
            validFrom: null,
            validTo: null,
            supersededBy: null,
            evidenceVerified: checked.verified,
            origin: checked.origin,
          },
        },
        ...(quoteRef ? { quoteRef } : {}),
      },
      generation,
      undefined,
      checked.derivation,
    );
    await this.#afterWrite("save", input, memoryId, contentRef, category, checked.inferred);
    return { number: await this.#numberOf(memoryId), memoryId, replayed: false };
  }

  async #target(number: number): Promise<ProductMemoryRecord> {
    const memoryId = await this.#options.state.byNumber({ ...this.#scope(), number });
    const record = memoryId ? await this.#options.state.read(memoryId) : undefined;
    if (
      !record ||
      record.status !== "active" ||
      record.ownerId !== this.#scope().ownerId ||
      record.agentId !== this.#scope().agentId
    )
      throw new MemoryWriteError("MEMORY_WRITE_NOT_FOUND");
    return record;
  }

  async update(input: MemoryWriteInput & { readonly number: number }): Promise<MemoryWriteResult> {
    const target = await this.#target(input.number);
    const key = hash(input.key);
    const contentRef = `memory-content:chat:${key}`;
    if (target.contentRef === contentRef)
      return { number: input.number, memoryId: target.id, replayed: true };
    await this.#assertCapturing();
    const isRule = target.attributes?.category === "rule";
    const checked = await (isRule
      ? this.#checkedRule(input, target)
      : this.#checked(input, target.id));
    if (
      memoryOriginRank(checked.origin) <
        memoryOriginRank(target.attributes?.origin ?? "unchecked") &&
      input.mayReplaceOwnerWords !== true
    )
      throw new MemoryWriteError("MEMORY_WRITE_OWNER_WORDS_KEPT");
    this.#countWrite(input.runId);
    const classification = await this.#writeText(contentRef, checked.text);
    const quoteRef = await this.#quoteRef(key, checked.quote);
    const generation: GenerationId = await this.#options.book.directGeneration(this.#scope());
    try {
      await this.#options.memory.applyProposal(
        {
          decision: "update",
          memoryId: target.id,
          contentRef,
          sourceRefs: [
            contentRef,
            ...checked.evidenceRefs,
            ...(checked.verified
              ? []
              : externalContentSourceRefs(target.id, input.externalOrigins ?? [])),
          ],
          dataClassification: classification,
          inference: checked.inferred,
          confidencePermille: checked.inferred ? 700 : 1000,
          policyVersion: MEMORY_WRITE_POLICY_VERSION,
          attributes: {
            ...(target.attributes ?? DEFAULT_MEMORY_ATTRIBUTES),
            evidenceVerified: checked.verified,
            origin: checked.origin,
          },
          ...(quoteRef ? { quoteRef } : {}),
          sourceThreadId: input.threadId as NonNullable<ProductMemoryRecord["sourceThreadId"]>,
        },
        generation,
        undefined,
        checked.derivation,
      );
    } catch (error) {
      if ((error as { code?: string }).code === "PORT_CONFLICT")
        throw new MemoryWriteError("MEMORY_WRITE_CHANGED");
      throw error;
    }
    await this.#afterWrite(
      "update",
      input,
      target.id,
      contentRef,
      target.attributes?.category ?? null,
      checked.inferred,
    );
    return { number: input.number, memoryId: target.id, replayed: false };
  }

  async forget(
    input: MemoryForgetInput,
  ): Promise<{ number: number; memoryId: MemoryId; replayed: boolean }> {
    const memoryId = await this.#options.state.byNumber({ ...this.#scope(), number: input.number });
    const existing = memoryId ? await this.#options.state.read(memoryId) : undefined;
    if (
      existing?.status === "trashed" &&
      existing.ownerId === this.#scope().ownerId &&
      existing.agentId === this.#scope().agentId
    )
      return { number: input.number, memoryId: existing.id, replayed: true };
    await this.#assertCapturing();
    const target = await this.#target(input.number);
    if (target.attributes?.category === "rule")
      await this.#standingWords({
        change: "withdraw",
        rule: null,
        existing: (await this.#readText(target.contentRef)) ?? null,
        source: "owner_said",
        quote: input.quote?.trim() ?? "",
        threadId: input.threadId ?? null,
        external: (input.externalOrigins?.length ?? 0) > 0,
        ownerChose: input.ownerChose === true,
      });
    this.#countWrite(input.runId);
    const generation: GenerationId = await this.#options.book.directGeneration(this.#scope());
    await this.#options.memory.trash(target.id, generation);
    return { number: input.number, memoryId: target.id, replayed: false };
  }

  async describe(
    action: MemoryWriteAction,
    key: string,
    number: number | undefined,
  ): Promise<{ readonly text: string; readonly before: string | null } | undefined> {
    const written = `memory-content:chat:${hash(key)}`;
    if (action === "save") {
      const record = await this.#options.state.read(`memory:chat:${hash(key)}` as MemoryId);
      if (!this.#owned(record)) return undefined;
      const text = await this.#readText(written);
      return text === undefined ? undefined : { text, before: null };
    }
    if (number === undefined) return undefined;
    const memoryId = await this.#options.state.byNumber({ ...this.#scope(), number });
    const record = memoryId ? await this.#options.state.read(memoryId) : undefined;
    if (!this.#owned(record)) return undefined;
    if (action === "forget") {
      const text = await this.#readText(record.contentRef);
      return text === undefined ? undefined : { text, before: null };
    }
    const history = await this.#options.state.listHistory({
      ...this.#scope(),
      memoryIds: [record.id],
    });
    const at = history.findIndex(({ contentRef }) => contentRef === written);
    const text = await this.#readText(written);
    if (text === undefined) return undefined;
    const previous = at > 0 ? history[at - 1] : undefined;
    const before = previous ? ((await this.#readText(previous.contentRef)) ?? null) : null;
    return { text, before };
  }

  async planUndoSave(key: string): Promise<ActionUndoPlan> {
    const memoryId = `memory:chat:${hash(key)}` as MemoryId;
    const record = await this.#options.state.read(memoryId);
    if (!this.#owned(record) || record.status !== "active") return "gone";
    if (record.contentRef !== `memory-content:chat:${hash(key)}`) return "changed";
    return {
      apply: async () => {
        const generation: GenerationId = await this.#options.book.directGeneration(this.#scope());
        await this.#options.memory.trash(memoryId, generation);
        return (await this.#options.state.read(memoryId))?.status === "trashed"
          ? "undone"
          : "changed";
      },
    };
  }

  async planUndoUpdate(key: string, number: number): Promise<ActionUndoPlan> {
    const memoryId = await this.#options.state.byNumber({ ...this.#scope(), number });
    const record = memoryId ? await this.#options.state.read(memoryId) : undefined;
    if (!this.#owned(record) || record.status !== "active") return "gone";
    const written = `memory-content:chat:${hash(key)}`;
    if (record.contentRef !== written || (record.attributes?.supersededBy ?? null) !== null)
      return "changed";
    const history = await this.#options.state.listHistory({
      ...this.#scope(),
      memoryIds: [record.id],
    });
    const at = history.findIndex(({ contentRef }) => contentRef === written);
    const before = at > 0 ? history[at - 1] : undefined;
    if (!before) return "gone";
    return {
      apply: async () => {
        const generation: GenerationId = await this.#options.book.directGeneration(this.#scope());
        await this.#options.memory.restoreVersion({
          memoryId: record.id,
          expectedRevision: record.revision,
          contentRef: before.contentRef,
          stance: before.stance,
          origin: before.origin,
          generationId: generation,
        });
        return (await this.#options.state.read(record.id))?.contentRef === before.contentRef
          ? "undone"
          : "changed";
      },
    };
  }

  async planUndoForget(number: number): Promise<ActionUndoPlan> {
    const memoryId = await this.#options.state.byNumber({ ...this.#scope(), number });
    const record = memoryId ? await this.#options.state.read(memoryId) : undefined;
    if (!this.#owned(record) || (record.status !== "trashed" && record.status !== "active"))
      return "gone";
    if (record.status !== "trashed") return "changed";
    return {
      apply: async () => {
        const generation: GenerationId = await this.#options.book.directGeneration(this.#scope());
        await this.#options.memory.recover(record.id, generation);
        return (await this.#options.state.read(record.id))?.status === "active"
          ? "undone"
          : "changed";
      },
    };
  }

  #owned(record: ProductMemoryRecord | undefined): record is ProductMemoryRecord {
    return (
      record !== undefined &&
      record.ownerId === this.#scope().ownerId &&
      record.agentId === this.#scope().agentId
    );
  }
}

export interface ProductionMemoryWriteToolsOptions {
  readonly writer: Pick<ProductionMemoryWriter, "save" | "update" | "forget">;
  readonly files: Pick<ProductionMemoryFileImport, "import">;
  readonly onAudit?: (record: MemoryWriteAuditRecord) => void;
  readonly ownerChose?: (invocation: RuntimeToolInvocation, tool: string) => Promise<boolean>;
  readonly outsideOrigin: (result: RuntimeQuotedToolResult) => MemoryOriginName | undefined;
}

function onlyKnown(args: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(args).some((name) => !allowed.includes(name)))
    throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
}

function optionalText(value: unknown, limit: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > limit)
    throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
  return value;
}

function basedOnOf(value: unknown): readonly number[] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MEMORY_DERIVATION_MAX_BASIS ||
    value.some((item) => typeof item !== "number" || !Number.isSafeInteger(item) || item < 1)
  )
    throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
  return value as number[];
}

function peopleOf(value: unknown): readonly MemoryWritePerson[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > PEOPLE_LIMIT)
    throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
  return value.map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item))
      throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
    const person = item as Record<string, unknown>;
    onlyKnown(person, ["name", "relation"]);
    const name = optionalText(person["name"], NAME_LIMIT);
    const relation = optionalText(person["relation"], RELATION_LIMIT);
    if (name === undefined || name.trim().length === 0)
      throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
    return relation === undefined || relation.trim().length === 0 ? { name } : { name, relation };
  });
}

function actionOf(capabilityRef: string): MemoryToolAction {
  if (capabilityRef === MEMORY_IMPORT_CAPABILITY_REF) return "import";
  if (capabilityRef === MEMORY_FORGET_CAPABILITY_REF) return "forget";
  if (capabilityRef === MEMORY_UPDATE_CAPABILITY_REF) return "update";
  return "save";
}

const TOOL_OF_ACTION: Readonly<Record<MemoryToolAction, string>> = {
  save: "memory_create",
  update: "memory_update",
  forget: "memory_delete",
  import: "memory_import",
};

function wholeNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
  return value;
}

export class ProductionMemoryWriteTools {
  readonly #writer: ProductionMemoryWriteToolsOptions["writer"];
  readonly #files: ProductionMemoryWriteToolsOptions["files"];
  readonly #onAudit: ProductionMemoryWriteToolsOptions["onAudit"];
  readonly #ownerChose: ProductionMemoryWriteToolsOptions["ownerChose"];
  readonly #outsideOrigin: ProductionMemoryWriteToolsOptions["outsideOrigin"];

  constructor(options: ProductionMemoryWriteToolsOptions) {
    this.#writer = options.writer;
    this.#files = options.files;
    this.#onAudit = options.onAudit;
    this.#ownerChose = options.ownerChose;
    this.#outsideOrigin = options.outsideOrigin;
  }

  async run(
    invocation: RuntimeToolInvocation,
    provenance: { readonly externalOrigins?: readonly string[] } = {},
  ): Promise<unknown> {
    const action = actionOf(String(invocation.capabilityRef));
    const runId = String(invocation.runId);
    try {
      const result = await this.#run(invocation, provenance);
      this.#onAudit?.({
        action,
        outcome: (result as { replayed?: boolean }).replayed === true ? "replayed" : "written",
        code: null,
        runId,
      });
      return result;
    } catch (error) {
      this.#onAudit?.({
        action,
        outcome: "rejected",
        code: error instanceof MemoryWriteError ? error.code : "MEMORY_WRITE_FAILED",
        runId,
      });
      throw error;
    }
  }

  async #run(
    invocation: RuntimeToolInvocation,
    provenance: { readonly externalOrigins?: readonly string[] },
  ): Promise<unknown> {
    const args = invocation.arguments as Record<string, unknown>;
    const runId = String(invocation.runId);
    const action = actionOf(String(invocation.capabilityRef));
    if (action === "import") {
      onlyKnown(args, IMPORT_ARGUMENTS);
      const path = optionalText(args["path"], PATH_LIMIT);
      if (path === undefined) throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
      return this.#files.import({
        runId,
        threadId: invocation.context?.threadId ?? null,
        path,
      });
    }
    const common = {
      key: `${invocation.runId}:${invocation.toolCallId}`,
      runId,
      threadId: invocation.context?.threadId ?? null,
      ...(provenance.externalOrigins?.length
        ? { externalOrigins: provenance.externalOrigins }
        : {}),
      ...((await this.#ownerChose?.(invocation, TOOL_OF_ACTION[action])) === true
        ? { ownerChose: true as const }
        : {}),
    };
    const quotedFrom = (invocation.quotedFrom ?? []).flatMap((result) => {
      const origin = this.#outsideOrigin(result);
      const opened = result.arguments["path"];
      return origin === undefined
        ? []
        : [{ origin, path: typeof opened === "string" ? opened : null }];
    });
    if (invocation.capabilityRef === MEMORY_FORGET_CAPABILITY_REF) {
      onlyKnown(args, FORGET_ARGUMENTS);
      const quote = optionalText(args["quote"], QUOTE_LIMIT);
      const { key: _key, ...asked } = common;
      const forgotten = await this.#writer.forget({
        ...asked,
        number: wholeNumber(args["number"]),
        ...(quote === undefined ? {} : { quote }),
      });
      return { forgotten: true, number: forgotten.number };
    }
    const text = args["text"];
    if (typeof text !== "string") throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
    const quote = optionalText(args["quote"], QUOTE_LIMIT);
    const basedOn = basedOnOf(args["basedOn"]);
    const people = peopleOf(args["people"]);
    const source = args["source"];
    if (typeof source !== "string" || !SOURCE_SET.has(source))
      throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
    const optional = {
      source: source as MemorySource,
      ...(quotedFrom.length === 0 ? {} : { quotedFrom }),
      ...(quote === undefined ? {} : { quote }),
      ...(basedOn === undefined ? {} : { basedOn }),
      ...(people === undefined ? {} : { people }),
    };
    if (invocation.capabilityRef === MEMORY_UPDATE_CAPABILITY_REF) {
      onlyKnown(args, UPDATE_ARGUMENTS);
      const updated = await this.#writer.update({
        ...common,
        ...optional,
        text,
        number: wholeNumber(args["number"]),
      });
      return {
        updated: true,
        number: updated.number,
        ...(updated.replayed ? { replayed: true } : {}),
      };
    }
    onlyKnown(args, SAVE_ARGUMENTS);
    const category = args["category"];
    if (category !== undefined && (typeof category !== "string" || !CATEGORY_SET.has(category)))
      throw new MemoryWriteError("MEMORY_WRITE_INPUT_INVALID");
    const saved = await this.#writer.save({
      ...common,
      ...optional,
      text,
      ...(category === undefined ? {} : { category: category as MemoryCategory }),
    });
    return { saved: true, number: saved.number, ...(saved.replayed ? { replayed: true } : {}) };
  }
}
