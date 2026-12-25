import { createHash } from "node:crypto";
import {
  type ActionUndoPlan,
  ApplicationPortError,
  type ClockPort,
  type OwnerSkillVersion,
  type PayloadProtectorPort,
  type PayloadRef,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type SkillsConfiguration,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import {
  type PromptEntry,
  TOOL_RESULT_SKILL_WRITE_CHANGED,
  TOOL_RESULT_SKILL_WRITE_EXISTS,
  TOOL_RESULT_SKILL_WRITE_INVALID,
  TOOL_RESULT_SKILL_WRITE_MISSING,
  TOOL_RESULT_SKILL_WRITE_QUOTE,
  TOOL_RESULT_SKILL_WRITE_SAVED_TRYING,
  TOOL_RESULT_SKILL_WRITE_TRYING,
  TOOL_SKILL_WRITE,
} from "@himawari-agent/prompt-catalog";
import { INBOX_EVENT_MESSAGE_PREFIX } from "./context-external-content.js";
import { putPayloadOnce } from "./payload-once.js";
import { quotesWholeClauses } from "./production-owner-rules.js";
import {
  type ProductionSkillBook,
  type SkillContent,
  SkillDigestError,
  type SkillEvidence,
  type SkillListing,
  type SkillState,
} from "./production-skill-book.js";
import type { ProductionSkillTrials } from "./production-skill-trials.js";
import { SKILL_FILE } from "./skill-catalog.js";
import {
  checkSkillPackage,
  encodeSkillFiles,
  readSkillText,
  type SkillFile,
  type SkillPackage,
  SkillPackageError,
  skillText,
  utf8Text,
  writeSkillText,
} from "./skill-package.js";
import {
  readSkillTrialPlan,
  SKILL_TRIAL_PLAN_SCHEMA,
  SkillTrialPlanError,
  type SkillTrialTaskPlan,
} from "./skill-trial-plan.js";

export const SKILL_WRITE_TOOL = "skill_write";
export const SKILL_WRITE_CAPABILITY_REF = "skill.write";
export const SKILL_WRITE_ACTIONS = [
  "create",
  "change",
  "propose",
  "disable",
  "enable",
  "restore",
] as const;

type SkillWriteAction = (typeof SKILL_WRITE_ACTIONS)[number];
type MessageThread = Pick<ThreadRepositoryPort, "read" | "listMessages" | "readMain">;
type ThreadId = Parameters<ThreadRepositoryPort["read"]>[2];

const NAME_LIMIT = 64;
const TITLE_LIMIT = 40;
const DESCRIPTION_LIMIT = 1024;
const REASON_LIMIT = 300;
const QUOTE_LIMIT = 2000;
const QUOTES_LIMIT = 20;
const MESSAGES_PER_READ = 200;
const CARD_CHARACTERS = 18_000;
const UNTRIED_LIMIT = 300;
const CONTENT_ARGUMENTS = [
  "title",
  "description",
  "body",
  "files",
  "removeFiles",
  "reason",
  "trial",
  "untried",
];
const ARGUMENTS: Readonly<Record<SkillWriteAction, readonly string[]>> = {
  create: ["action", "name", "quotes", ...CONTENT_ARGUMENTS],
  change: ["action", "name", "quotes", ...CONTENT_ARGUMENTS],
  propose: ["action", "name", "quotes", ...CONTENT_ARGUMENTS],
  disable: ["action", "name", "quotes"],
  enable: ["action", "name", "quotes"],
  restore: ["action", "name", "quotes", "version"],
};
const NOTES = {
  SKILL_WRITE_INVALID: TOOL_RESULT_SKILL_WRITE_INVALID,
  SKILL_QUOTE_NOT_FOUND: TOOL_RESULT_SKILL_WRITE_QUOTE,
  SKILL_EXISTS: TOOL_RESULT_SKILL_WRITE_EXISTS,
  SKILL_MISSING: TOOL_RESULT_SKILL_WRITE_MISSING,
  SKILL_CHANGED: TOOL_RESULT_SKILL_WRITE_CHANGED,
} satisfies Record<string, Pick<PromptEntry, "id"> & { readonly text: string }>;

export function messageText(contentType: string, text: string): string | undefined {
  if (contentType === "text/plain") return text;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "string") return parsed;
    const inner =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)["text"]
        : undefined;
    return typeof inner === "string" ? inner : undefined;
  } catch {
    return text;
  }
}

export class SkillWriteError extends Error {
  readonly code: keyof typeof NOTES;
  readonly note: string;
  constructor(code: SkillWriteError["code"], detail?: string) {
    super(code);
    this.name = "SkillWriteError";
    this.code = code;
    this.note = detail ? `${NOTES[code].text}（${detail}）` : NOTES[code].text;
  }
}

export function skillWriteDescriptor(): RuntimeToolDescriptor {
  const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
  return {
    name: SKILL_WRITE_TOOL,
    capabilityRef: SKILL_WRITE_CAPABILITY_REF,
    capabilityHandleRef: null,
    description: TOOL_SKILL_WRITE.text,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...SKILL_WRITE_ACTIONS] },
        name: text(NAME_LIMIT),
        quotes: { type: "array", items: text(QUOTE_LIMIT), minItems: 1, maxItems: QUOTES_LIMIT },
        title: text(TITLE_LIMIT),
        description: text(DESCRIPTION_LIMIT),
        body: { type: "string", minLength: 1 },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: { path: { type: "string", minLength: 1 }, content: { type: "string" } },
            required: ["path", "content"],
            additionalProperties: false,
          },
        },
        removeFiles: { type: "array", items: { type: "string", minLength: 1 } },
        reason: text(REASON_LIMIT),
        version: { type: "integer", minimum: 1 },
        trial: SKILL_TRIAL_PLAN_SCHEMA,
        untried: text(UNTRIED_LIMIT),
      },
      required: ["action", "name", "quotes"],
      additionalProperties: false,
    },
  };
}

export interface SkillActionDescription {
  readonly title: string;
  readonly description: string;
  readonly version: number | null;
  readonly enabled: boolean;
  readonly live: boolean;
}

export interface SkillWriteApproval {
  readonly name: string;
  readonly title: string;
  readonly body: string | null;
  readonly askFor: string | null;
  readonly saves: boolean;
}

export interface SkillWriteAccess {
  readonly externalOrigins: (
    runIds: readonly string[],
    mainThreadId: string | undefined,
  ) => Promise<readonly string[]>;
  readonly authorize: (input: SkillWriteApproval) => Promise<void>;
}

export interface ProductionSkillWriterOptions {
  readonly book: ProductionSkillBook;
  readonly threads: MessageThread;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly limits: SkillsConfiguration;
  readonly trials?: Pick<ProductionSkillTrials, "open" | "kept">;
  readonly checkScripts?: (
    files: readonly SkillFile[],
  ) => Promise<readonly { readonly path: string; readonly problem: string }[]>;
}

interface ContentArguments {
  readonly title: string | undefined;
  readonly description: string | undefined;
  readonly body: string | undefined;
  readonly files: readonly { readonly path: string; readonly content: string }[];
  readonly removeFiles: readonly string[];
  readonly reason: string;
  readonly trial: SkillTrialTaskPlan | undefined;
  readonly untried: string | undefined;
}

interface WriteInput {
  readonly action: SkillWriteAction;
  readonly name: string;
  readonly content: ContentArguments;
  readonly quotes: SkillEvidence["quotes"];
  readonly listing: SkillListing | undefined;
}

interface WrittenSkill {
  readonly skill?: string;
  readonly id?: string;
  readonly before?: SkillState | null;
  readonly after?: SkillState;
  readonly trial?: string;
}

interface TrialOpening extends WriteInput {
  readonly key: string;
  readonly title: string;
  readonly before: SkillState | null;
  readonly contentRef: string;
  readonly digest: string;
  readonly evidenceRef: string;
}

function invalid(detail: string): never {
  throw new SkillWriteError("SKILL_WRITE_INVALID", detail);
}

function textArgument(args: Readonly<Record<string, unknown>>, name: string, limit: number) {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "" || [...value].length > limit)
    invalid(`${name} 是空的或太长`);
  return value.trim();
}

function listArgument(args: Readonly<Record<string, unknown>>, name: string): readonly unknown[] {
  const value = args[name] ?? [];
  return Array.isArray(value) ? value : invalid(`${name} 要写成列表`);
}

function trialArgument(args: Readonly<Record<string, unknown>>): SkillTrialTaskPlan | undefined {
  if (args["trial"] === undefined) return undefined;
  try {
    return readSkillTrialPlan(args["trial"]);
  } catch (error) {
    if (error instanceof SkillTrialPlanError) invalid(error.problem);
    throw error;
  }
}

function contentArguments(args: Readonly<Record<string, unknown>>): ContentArguments {
  const reason = textArgument(args, "reason", REASON_LIMIT);
  if (reason === undefined) invalid("要写 reason");
  const trial = trialArgument(args);
  const untried = textArgument(args, "untried", UNTRIED_LIMIT);
  if ((trial === undefined) === (untried === undefined))
    invalid("trial 和 untried 写一个：能试就写 trial，没法试就在 untried 写为什么");
  return {
    title: textArgument(args, "title", TITLE_LIMIT),
    description: textArgument(args, "description", DESCRIPTION_LIMIT)?.replace(/\s+/gu, " "),
    body: textArgument(args, "body", Number.POSITIVE_INFINITY),
    reason,
    trial,
    untried,
    files: listArgument(args, "files").map((file) => {
      const { path, content } = (file ?? {}) as Record<string, unknown>;
      if (typeof path !== "string" || typeof content !== "string")
        invalid("files 每项要有 path 和 content");
      return { path, content };
    }),
    removeFiles: listArgument(args, "removeFiles").map(String),
  };
}

function keyOf(invocation: RuntimeToolInvocation): string {
  return createHash("sha256")
    .update(JSON.stringify([invocation.runId, invocation.toolCallId]))
    .digest("hex")
    .slice(0, 32);
}

export function skillCardText(files: readonly SkillFile[]): string {
  return files
    .map((file) => {
      const text = utf8Text(file.bytes) ?? "（不是文字文件）";
      return file.path === SKILL_FILE
        ? `什么时候用：${readSkillText(text).description}\n\n${readSkillText(text).body}`
        : `【${file.path}】\n${text}`;
    })
    .join("\n\n");
}

export function proposalOrigin(untried: string | undefined): string {
  const first = "这是 Himawari 从做过的事里总结的做法，不是你让它存的。";
  return untried === undefined ? first : `${first}没法先试它有没有用：${untried}`;
}

export class ProductionSkillWriter {
  readonly #options: ProductionSkillWriterOptions;

  constructor(options: ProductionSkillWriterOptions) {
    this.#options = options;
  }

  async run(invocation: RuntimeToolInvocation, access: SkillWriteAccess): Promise<unknown> {
    if (invocation.capabilityRef !== SKILL_WRITE_CAPABILITY_REF) invalid("工具不对");
    const args = invocation.arguments;
    const action = SKILL_WRITE_ACTIONS.find((known) => known === args["action"]);
    if (!action) invalid("action 不对");
    const extra = Object.keys(args).find((name) => !ARGUMENTS[action].includes(name));
    if (extra) invalid(`${action} 不收 ${extra}`);
    const name = textArgument(args, "name", NAME_LIMIT);
    if (name === undefined) invalid("要写 name");
    const content = ["create", "change", "propose"].includes(action)
      ? contentArguments(args)
      : undefined;
    const quotes = await this.#quotes(invocation, [
      ...listArgument(args, "quotes").map(String),
      ...(content?.trial?.checks.map(({ quote }) => quote) ?? []),
    ]);
    const listing = await this.#options.book.find(name);
    if (content) return this.#write(invocation, access, { name, content, quotes, listing, action });
    if (!listing) throw new SkillWriteError("SKILL_MISSING");
    const version = args["version"];
    return this.#switch(access, listing, action, typeof version === "number" ? version : null);
  }

  async #switch(
    access: SkillWriteAccess,
    listing: SkillListing,
    action: SkillWriteAction,
    version: number | null,
  ) {
    const before: SkillState = { version: listing.version, enabled: listing.enabled };
    const next: SkillState =
      action === "restore"
        ? { version, enabled: listing.enabled }
        : { version: listing.version, enabled: action === "enable" };
    if (action === "restore") await this.#restorable(listing, version);
    await access.authorize({
      name: listing.name,
      title: listing.title,
      body: null,
      askFor: null,
      saves: true,
    });
    const skill = await this.#conflicts(() =>
      this.#options.book.set({
        listing,
        currentVersion: next.version,
        enabled: next.enabled,
        now: this.#options.clock.now(),
      }),
    );
    return { skill: listing.name, title: listing.title, id: skill.id, before, after: next };
  }

  async #restorable(listing: SkillListing, version: number | null): Promise<void> {
    if (version === null) {
      if (!listing.bundled) throw new SkillWriteError("SKILL_MISSING", "它没有自带的那份");
      return;
    }
    const found = listing.skill
      ? await this.#options.book.version(listing.skill.id, version)
      : undefined;
    if (!found) throw new SkillWriteError("SKILL_MISSING", `没有第 ${version} 版`);
  }

  async #write(invocation: RuntimeToolInvocation, access: SkillWriteAccess, input: WriteInput) {
    const { name, content, quotes, listing, action } = input;
    const key = keyOf(invocation);
    const { book } = this.#options;
    const saved = listing?.skill
      ? (await book.versions(listing.skill.id)).find(
          (version) =>
            version.runId === invocation.runId && version.toolCallId === invocation.toolCallId,
        )
      : undefined;
    if (saved && listing) return this.#saved(invocation, input, listing, saved);
    if (action === "create" && listing) throw new SkillWriteError("SKILL_EXISTS");
    if (action === "change" && !listing) throw new SkillWriteError("SKILL_MISSING");
    const before = listing ? { version: listing.version, enabled: listing.enabled } : null;
    const base = listing && before ? await this.#contentAt(listing, before) : undefined;
    const skill = await this.#package(name, content, base);
    if (base && skill.digest === base.digest) invalid("和现在的一样，没有要改的");
    const scripts = skill.files.filter(({ path }) => path !== SKILL_FILE);
    const broken = scripts.length > 0 ? await this.#options.checkScripts?.(scripts) : undefined;
    if (broken && broken.length > 0)
      invalid(
        `脚本写得不对，跑不起来：${broken.map(({ path, problem }) => `${path} ${problem}`).join("；")}`,
      );
    const externalOrigins = await access.externalOrigins(
      [invocation.runId, ...quotes.flatMap(({ runId }) => (runId === null ? [] : [runId]))],
      await this.#mainThread(),
    );
    const proposed = action === "propose";
    const { trials } = this.#options;
    const tryFirst = proposed && content.trial !== undefined && trials !== undefined;
    const ask = externalOrigins.length > 0 || (proposed && !tryFirst);
    const text = skillCardText(skill.files);
    const body = proposed ? `${proposalOrigin(content.untried)}\n\n${text}` : text;
    if ((ask || proposed) && [...body].length > CARD_CHARACTERS)
      invalid(`要先给用户看全文，现在太长，卡片放不下，缩到 ${CARD_CHARACTERS} 字以内`);
    const title = skill.title ?? name;
    await access.authorize({
      name,
      title,
      body,
      askFor: ask ? skill.digest : null,
      saves: !tryFirst,
    });
    const contentRef = `skill-content:${key}:${skill.digest.slice(0, 16)}`;
    const evidence: SkillEvidence = {
      reason: content.reason,
      quotes,
      externalOrigins,
      before,
      ...(content.untried === undefined ? {} : { untried: content.untried }),
    };
    const evidenceRef = `skill-evidence:${key}:${skill.digest.slice(0, 16)}`;
    await this.#store(contentRef, encodeSkillFiles(skill.files));
    await this.#store(evidenceRef, JSON.stringify(evidence));
    if (tryFirst) {
      const trial = await this.#try(invocation, {
        ...input,
        key,
        title,
        before,
        contentRef,
        digest: skill.digest,
        evidenceRef,
      });
      return { skill: name, title, trial, note: TOOL_RESULT_SKILL_WRITE_TRYING.text };
    }
    const result = await this.#conflicts(() =>
      book.save({
        id: listing?.skill?.id ?? `skill:${key}`,
        name,
        expectedRevision: listing?.skill?.revision ?? null,
        contentRef,
        digest: skill.digest,
        source: proposed ? "self_proposed" : "owner_asked",
        evidenceRef,
        runId: invocation.runId,
        toolCallId: invocation.toolCallId,
        now: this.#options.clock.now(),
      }),
    );
    const current = await book.find(name);
    if (!current) throw new SkillWriteError("SKILL_CHANGED");
    return this.#saved(invocation, input, current, result.version);
  }

  async #saved(
    invocation: RuntimeToolInvocation,
    input: WriteInput,
    listing: SkillListing,
    saved: OwnerSkillVersion,
  ) {
    const evidence = await this.#options.book.evidence(saved);
    const before = evidence?.before ?? null;
    const trial = await this.#try(invocation, {
      ...input,
      listing,
      key: keyOf(invocation),
      title: listing.title,
      before,
      contentRef: saved.contentRef,
      digest: saved.digest,
      evidenceRef: saved.evidenceRef,
    });
    return {
      skill: input.name,
      title: listing.title,
      id: saved.skillId,
      before,
      after: { version: saved.version, enabled: listing.enabled },
      ...(trial === undefined ? {} : { trial, note: TOOL_RESULT_SKILL_WRITE_SAVED_TRYING.text }),
    };
  }

  async #try(
    invocation: RuntimeToolInvocation,
    opening: TrialOpening,
  ): Promise<string | undefined> {
    const { trials } = this.#options;
    const plan = opening.content.trial;
    if (!trials || !plan) return undefined;
    const { before, listing, action, key, name, title, contentRef, digest, evidenceRef } = opening;
    const base = listing && before ? await this.#contentAt(listing, before) : undefined;
    const trial = await trials.open({
      key,
      name,
      title,
      source: action === "propose" ? "self_proposed" : "owner_asked",
      plan,
      base: base?.files ?? null,
      baseVersion: before?.version ?? null,
      contentRef,
      digest,
      evidenceRef,
      runId: invocation.runId,
      toolCallId: invocation.toolCallId,
    });
    return trial.id;
  }

  async #contentAt(listing: SkillListing, { version: wanted }: SkillState): Promise<SkillContent> {
    const { book } = this.#options;
    if (wanted === null && listing.bundled) return book.bundledContent(listing.bundled);
    const version =
      listing.skill && wanted !== null ? await book.version(listing.skill.id, wanted) : undefined;
    if (!version) throw new SkillWriteError("SKILL_MISSING");
    return book.content(version);
  }

  async #package(
    name: string,
    content: ContentArguments,
    base: SkillContent | undefined,
  ): Promise<SkillPackage> {
    const previous = base ? skillText(base.files) : undefined;
    const before = previous === undefined ? undefined : readSkillText(previous);
    const title = content.title ?? before?.title;
    const description = content.description ?? before?.description;
    const body = content.body ?? before?.body;
    if (title === undefined || description === undefined || body === undefined)
      invalid("新建要写 title、description 和 body");
    const files = new Map<string, SkillFile>(base?.files.map((file) => [file.path, file]) ?? []);
    for (const removed of content.removeFiles)
      if (removed === SKILL_FILE || !files.delete(removed)) invalid(`没有 ${removed} 可以去掉`);
    for (const { path, content: text } of content.files) {
      if (path === SKILL_FILE) invalid("SKILL.md 用 title、description、body 写，不放进 files");
      files.set(path, { path, bytes: new TextEncoder().encode(text) });
    }
    files.set(SKILL_FILE, {
      path: SKILL_FILE,
      bytes: new TextEncoder().encode(writeSkillText({ name, title, description, body }, previous)),
    });
    try {
      return await checkSkillPackage(name, [...files.values()], this.#options.limits);
    } catch (error) {
      if (error instanceof SkillPackageError) invalid(error.problem);
      throw error;
    }
  }

  async #store(ref: string, text: string): Promise<void> {
    await putPayloadOnce(this.#options.payloads, ref, () =>
      this.#options.protector.protect({
        ...this.#options.book.scope,
        ref: ref as PayloadRef,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(text),
        createdAt: this.#options.clock.now(),
      }),
    );
  }

  async #conflicts<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.CONFLICT)
        throw new SkillWriteError("SKILL_CHANGED");
      throw error;
    }
  }

  async #mainThread(): Promise<ThreadId | undefined> {
    const { ownerId, agentId } = this.#options.book.scope;
    return this.#options.threads.readMain(ownerId, agentId);
  }

  async #quotes(
    invocation: RuntimeToolInvocation,
    wanted: readonly string[],
  ): Promise<SkillEvidence["quotes"]> {
    if (wanted.length === 0) throw new SkillWriteError("SKILL_QUOTE_NOT_FOUND");
    const threadId = (await this.#mainThread()) ?? invocation.context?.threadId;
    const found = new Map<string, SkillEvidence["quotes"][number]>();
    if (threadId) await this.#search(threadId, wanted, found);
    const missing = wanted.find((quote) => !found.has(quote));
    if (missing !== undefined)
      throw new SkillWriteError("SKILL_QUOTE_NOT_FOUND", `找不到“${missing.slice(0, 80)}”`);
    return [...new Set(wanted)].flatMap((quote) => found.get(quote) ?? []);
  }

  async #search(
    threadId: ThreadId,
    wanted: readonly string[],
    found: Map<string, SkillEvidence["quotes"][number]>,
  ): Promise<void> {
    const { ownerId, agentId } = this.#options.book.scope;
    const thread = await this.#options.threads.read(ownerId, agentId, threadId);
    let end = thread?.messageWatermark ?? 0;
    while (end > 0 && wanted.some((quote) => !found.has(quote))) {
      const start = Math.max(0, end - MESSAGES_PER_READ);
      const messages = await this.#options.threads.listMessages(
        ownerId,
        agentId,
        threadId,
        start,
        end - start,
      );
      for (const message of [...messages].reverse()) {
        if (
          message.role !== "owner" ||
          message.status !== "committed" ||
          message.internal ||
          message.id.startsWith(INBOX_EVENT_MESSAGE_PREFIX)
        )
          continue;
        const text = await this.#messageText(message.contentRef);
        for (const quote of wanted)
          if (text !== undefined && !found.has(quote) && quotesWholeClauses(text, quote))
            found.set(quote, {
              text: quote.trim(),
              messageId: message.id,
              runId: message.runId,
              saidAt: message.committedAt,
            });
      }
      end = start;
    }
  }

  async #messageText(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref as PayloadRef);
    if (!payload) return undefined;
    const text = new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#options.protector.unprotect({ ...this.#options.book.scope, payload }),
    );
    return messageText(payload.contentType, text);
  }

  async describeAction(output: unknown): Promise<SkillActionDescription | undefined> {
    const { skill, id, after } = await this.#written(output);
    if (typeof skill !== "string" || typeof id !== "string" || !after) return undefined;
    const { book } = this.#options;
    const listing = await book.find(skill);
    const live =
      listing?.skill?.id === id &&
      listing.enabled === after.enabled &&
      (listing.version ?? 0) >= (after.version ?? 0);
    if (after.version === null)
      return listing?.bundled
        ? {
            title: listing.bundled.title ?? skill,
            description: listing.bundled.description,
            version: null,
            enabled: after.enabled,
            live,
          }
        : undefined;
    try {
      return {
        ...(await book.headline(id, after.version)),
        version: after.version,
        enabled: after.enabled,
        live,
      };
    } catch (error) {
      if (error instanceof SkillDigestError || error instanceof SkillPackageError) return undefined;
      throw error;
    }
  }

  async #written(output: unknown): Promise<WrittenSkill> {
    const written = (output ?? {}) as WrittenSkill;
    return written.after === undefined && typeof written.trial === "string"
      ? ((await this.#options.trials?.kept(written.trial)) ?? {})
      : written;
  }

  async planUndo(output: unknown): Promise<ActionUndoPlan> {
    const result = await this.#written(output);
    if (typeof result.skill !== "string" || !result.after || result.before === undefined)
      return "gone";
    const listing = await this.#options.book.find(result.skill);
    if (!listing?.skill || listing.skill.id !== result.id) return "gone";
    if (listing.version !== result.after.version || listing.enabled !== result.after.enabled)
      return "changed";
    const target = result.before ?? { version: result.after.version, enabled: false };
    return {
      apply: async () => {
        try {
          await this.#options.book.set({
            listing,
            currentVersion: target.version,
            enabled: target.enabled,
            now: this.#options.clock.now(),
          });
          return "undone";
        } catch (error) {
          if (error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.CONFLICT)
            return "changed";
          throw error;
        }
      },
    };
  }
}
