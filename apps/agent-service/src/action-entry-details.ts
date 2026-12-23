import {
  ACTION_RULE_IDS,
  type ActionLedgerEntry,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type RunExecutionSourcePort,
  type ThreadArtifactScope,
  type ThreadArtifactStorePort,
} from "@himawari-agent/application";
import {
  ACTION_REMOVES_THING,
  ACTION_THING_NAMES,
  type ActionThing,
  type ActionThingReader,
  type Wording,
} from "./action-things.js";
import {
  ACTION_TRY_UNDO_WORDING,
  ACTION_UNDO_WORDING,
  type ActionUndoWording,
} from "./action-undo.js";
import { INBOX_EVENT_MESSAGE_PREFIX } from "./context-external-content.js";
import { FILE_CHANGE_CAPABILITY_REF } from "./production-file-changes.js";
import { looksLikeCredential } from "./production-memory-classification.js";
import {
  MEMORY_FORGET_CAPABILITY_REF,
  MEMORY_SAVE_CAPABILITY_REF,
  MEMORY_UPDATE_CAPABILITY_REF,
} from "./production-memory-write.js";

export interface ActionEntryTarget {
  readonly text: string;
  readonly before: string | null;
}

export interface ActionEntrySource {
  readonly label: Wording;
  readonly at: string;
}

export interface ActionEntryReason {
  readonly text: string;
  readonly owner: boolean;
}

export interface ActionEntryFile {
  readonly fileId: string;
  readonly change: "created" | "modified" | "deleted";
}

export interface ActionEntryDetails {
  readonly runId: string;
  readonly ask: string | null;
  readonly target: ActionEntryTarget | null;
  readonly basisNote: Wording | null;
  readonly file: ActionEntryFile | null;
  readonly name: Wording | null;
  readonly thing: ActionThing | null;
  readonly source: ActionEntrySource | null;
  readonly reason: ActionEntryReason | null;
  readonly grant: Wording | null;
  readonly undoAction: ActionUndoWording | null;
}

export interface ActionRunSource {
  readonly sourceType: string;
  readonly sourceId: string;
  readonly occurredAt: string;
}

export interface ActionEntryDetailsOptions {
  readonly things: ReadonlyMap<string, ActionThingReader>;
  readonly output: (runId: string, toolCallId: string) => Promise<unknown>;
  readonly ask: (runId: string) => Promise<string | null>;
  readonly source: (runId: string) => Promise<ActionRunSource | undefined>;
  readonly sourceLabel: (kind: string) => Wording | undefined;
  readonly ruleSummary: (ruleId: string) => Promise<string | null>;
  readonly files?: {
    readonly scope: ThreadArtifactScope;
    readonly store: Pick<ThreadArtifactStorePort, "versions">;
  };
}

export const ACTION_ASK_CHARACTERS = 200;
export const ACTION_TARGET_CHARACTERS = 2000;
export const ACTION_FACT_LIMIT = 8;
export const ACTION_FACT_CHARACTERS = 400;

const MEMORY_ACTIONS: ReadonlySet<string> = new Set([
  MEMORY_SAVE_CAPABILITY_REF,
  MEMORY_UPDATE_CAPABILITY_REF,
  MEMORY_FORGET_CAPABILITY_REF,
]);

const SOURCE_FALLBACK: Readonly<Record<string, Wording>> = {
  user_message: { zh: "你在对话里说", en: "You said in the chat", ja: "チャットであなたが言った" },
  schedule: { zh: "定时到点后", en: "When a timer went off", ja: "タイマーの時刻になって" },
  external_event: {
    zh: "收到外面的消息后",
    en: "After a message from outside",
    ja: "外からの知らせを受けて",
  },
};

const GRANTS: Readonly<Partial<Record<string, Wording>>> = {
  approved: { zh: "你点过同意", en: "You approved it", ja: "あなたが承認しました" },
  option: {
    zh: "你点了消息下的选项",
    en: "You picked an option under a message",
    ja: "メッセージの選択肢を選びました",
  },
  allowance: {
    zh: "照“不用再问”里你给的授权",
    en: "Under a permission you gave in “Don't ask again”",
    ja: "「もう聞かない」で許可したとおり",
  },
};

const BUILT_IN_RULE_NOTES: ReadonlyMap<string, Wording> = new Map([
  [
    ACTION_RULE_IDS.preauthorizeOwnerData,
    {
      zh: "只动你自己的数据，能撤回，也不发给别人，这类事默认直接做。",
      en: "It only touches your own data, can be undone and goes to no one else, so it is done without asking.",
      ja: "あなた自身のデータだけを扱い、取り消せて、誰にも送らないため、確認せずに行います。",
    },
  ],
  [
    ACTION_RULE_IDS.preauthorizeHimawariSideAfterExternalContent,
    {
      zh: "只动 Himawari 自己这边，能撤回，这类事默认直接做。",
      en: "It only touches Himawari's own side and can be undone, so it is done without asking.",
      ja: "Himawari 側だけを扱い、取り消せるため、確認せずに行います。",
    },
  ],
  [
    ACTION_RULE_IDS.preauthorizeOwnerIntentConfirmed,
    {
      zh: "是你明说要做的，能撤回，只动你自己的数据，核对过就直接做。",
      en: "You asked for it, it can be undone and only touches your own data, so it was done once checked.",
      ja: "あなたが頼んだことで、取り消せて、自分のデータだけなので、確認のうえ行いました。",
    },
  ],
  [
    ACTION_RULE_IDS.preauthorizeMailToOwner,
    {
      zh: "只寄给你自己的邮箱，这类信默认直接发。",
      en: "It only goes to your own mailboxes, so it is sent without asking.",
      ja: "あなた自身のメールボックスにだけ届くため、確認せずに送ります。",
    },
  ],
  [
    ACTION_RULE_IDS.preauthorizeOwnTaskCancel,
    {
      zh: "停掉的是这一轮自己开的任务，可以重开，这类事默认直接做。",
      en: "It stopped a task this round started itself, which can be restarted, so it is done without asking.",
      ja: "このラウンドが自分で始めたタスクを止めただけで、再開できるため、確認せずに行います。",
    },
  ],
]);

const OWNER_RULE_NOTE: Wording = {
  zh: "照你立的规则：",
  en: "By a rule you set: ",
  ja: "あなたが決めたルールどおり：",
};

function clipLines(text: string, limit: number): string {
  const characters = Array.from(
    text
      .replace(/[^\P{Cc}\n]/gu, " ")
      .split("\n")
      .map((line) => line.replace(/\s+/gu, " ").trim())
      .filter((line) => line.length > 0)
      .join("\n"),
  );
  return characters.length > limit
    ? `${characters.slice(0, limit).join("")}…`
    : characters.join("");
}

function clipWording(wording: Wording, limit: number): Wording {
  return {
    zh: clipLines(wording.zh, limit),
    en: clipLines(wording.en, limit),
    ja: clipLines(wording.ja, limit),
  };
}

function clip(text: string, limit: number): string {
  const characters = Array.from(
    text
      .replace(/\p{Cc}/gu, " ")
      .replace(/\s+/gu, " ")
      .trim(),
  );
  return characters.length > limit
    ? `${characters.slice(0, limit).join("")}…`
    : characters.join("");
}

function fallbackThing(entry: ActionLedgerEntry): ActionThing | null {
  const parts = [entry.title, entry.preview].filter(
    (part): part is string => part !== null && part.trim().length > 0,
  );
  if (parts.length === 0) return null;
  const text = clipLines(parts.join("\n"), ACTION_TARGET_CHARACTERS);
  return {
    text: { zh: text, en: text, ja: text },
    before: null,
    facts: [],
    live: null,
    open: null,
  };
}

function inboxKind(sourceId: string): string | undefined {
  if (!sourceId.startsWith(INBOX_EVENT_MESSAGE_PREFIX)) return undefined;
  const kind = sourceId.slice(INBOX_EVENT_MESSAGE_PREFIX.length).split(":", 1)[0];
  return kind && kind.length > 0 ? kind : undefined;
}

export class ActionEntryDescriber {
  readonly #options: ActionEntryDetailsOptions;
  readonly #asks = new Map<string, Promise<string | null>>();
  readonly #sources = new Map<string, Promise<ActionRunSource | undefined>>();

  constructor(options: ActionEntryDetailsOptions) {
    this.#options = options;
  }

  async describe(
    entry: ActionLedgerEntry,
    state: { readonly undone: boolean },
  ): Promise<ActionEntryDetails> {
    const [ask, read, source, basisNote, grant, file] = await Promise.all([
      this.#ask(entry.runId),
      this.#thing(entry),
      this.#source(entry.runId),
      this.#basisNote(entry),
      this.#grant(entry),
      this.#file(entry),
    ]);
    const thing = read ?? fallbackThing(entry);
    const live =
      thing?.live ?? (ACTION_REMOVES_THING.has(entry.capabilityRef) ? state.undone : !state.undone);
    const kind = source ? inboxKind(source.sourceId) : undefined;
    const sourceLabel =
      (kind ? this.#options.sourceLabel(kind) : undefined) ??
      (source ? SOURCE_FALLBACK[source.sourceType] : undefined);
    const fromOwner = source?.sourceType === "user_message" && ask !== null;
    return {
      runId: entry.runId,
      ask,
      target:
        read && MEMORY_ACTIONS.has(entry.capabilityRef)
          ? { text: read.text.zh, before: read.before?.zh ?? null }
          : null,
      basisNote,
      file,
      name: ACTION_THING_NAMES.get(entry.capabilityRef) ?? null,
      thing: thing ? { ...thing, live } : null,
      source: source && sourceLabel ? { label: sourceLabel, at: source.occurredAt } : null,
      reason: fromOwner
        ? { text: ask, owner: true }
        : entry.reason
          ? { text: clip(entry.reason, ACTION_ASK_CHARACTERS), owner: false }
          : null,
      grant,
      undoAction:
        entry.undo === "assisted"
          ? ACTION_TRY_UNDO_WORDING
          : entry.undo === "program"
            ? (ACTION_UNDO_WORDING.get(entry.capabilityRef) ?? null)
            : null,
    };
  }

  async #file(entry: ActionLedgerEntry): Promise<ActionEntryFile | null> {
    const files = this.#options.files;
    if (!files || entry.capabilityRef !== FILE_CHANGE_CAPABILITY_REF || entry.preview === null)
      return null;
    const versions = await files.store
      .versions({
        ...files.scope,
        threadId: entry.threadId,
        path: entry.preview,
      })
      .catch(() => []);
    const made = versions.find(
      (version) => version.runId === entry.runId && version.toolCallId === entry.toolCallId,
    );
    if (made) {
      const earlier = versions.some(
        (version) =>
          version.version < made.version &&
          (version.deletedAt === null ||
            Date.parse(version.deletedAt) >= Date.parse(made.createdAt)),
      );
      return { fileId: made.id, change: earlier ? "modified" : "created" };
    }
    const removed = [...versions]
      .sort((left, right) => right.version - left.version)
      .find(
        (version) =>
          version.deletedRunId === entry.runId && version.deletedToolCallId === entry.toolCallId,
      );
    return removed ? { fileId: removed.id, change: "deleted" } : null;
  }

  #ask(runId: string): Promise<string | null> {
    let asked = this.#asks.get(runId);
    if (!asked) {
      asked = this.#options
        .ask(runId)
        .then((text) => {
          const kept = text === null ? "" : clip(text, ACTION_ASK_CHARACTERS);
          return kept.length === 0 ? null : kept;
        })
        .catch(() => null);
      this.#asks.set(runId, asked);
    }
    return asked;
  }

  #source(runId: string): Promise<ActionRunSource | undefined> {
    let found = this.#sources.get(runId);
    if (!found) {
      found = this.#options.source(runId).catch(() => undefined);
      this.#sources.set(runId, found);
    }
    return found;
  }

  async #thing(entry: ActionLedgerEntry): Promise<ActionThing | null> {
    const reader = this.#options.things.get(entry.capabilityRef);
    if (!reader || entry.state !== "done") return null;
    const found = await reader(entry, () =>
      this.#options.output(entry.runId, entry.toolCallId).catch(() => null),
    ).catch(() => undefined);
    if (!found) return null;
    const text = clipWording(found.text, ACTION_TARGET_CHARACTERS);
    if (text.zh.length === 0) return null;
    const before = found.before ? clipWording(found.before, ACTION_TARGET_CHARACTERS) : null;
    return {
      ...found,
      text,
      before: before && before.zh.length > 0 ? before : null,
      facts: found.facts.slice(0, ACTION_FACT_LIMIT).map((fact) => ({
        ...fact,
        value: fact.value ? clipWording(fact.value, ACTION_FACT_CHARACTERS) : null,
      })),
    };
  }

  async #grant(entry: ActionLedgerEntry): Promise<Wording | null> {
    if (entry.basis === null) return null;
    const fixed = GRANTS[entry.basis];
    if (fixed) return fixed;
    if (entry.basis !== "rule" || entry.basisRef === null) return null;
    if (BUILT_IN_RULE_NOTES.has(entry.basisRef)) return null;
    const summary = await this.#options.ruleSummary(entry.basisRef).catch(() => null);
    if (summary === null || summary.trim().length === 0) return null;
    const kept = clip(summary, ACTION_ASK_CHARACTERS);
    return {
      zh: `${OWNER_RULE_NOTE.zh}${kept}`,
      en: `${OWNER_RULE_NOTE.en}${kept}`,
      ja: `${OWNER_RULE_NOTE.ja}${kept}`,
    };
  }

  async #basisNote(entry: ActionLedgerEntry): Promise<Wording | null> {
    if (entry.basis !== "rule" || entry.basisRef === null) return null;
    const builtIn = BUILT_IN_RULE_NOTES.get(entry.basisRef);
    if (builtIn) return builtIn;
    return this.#grant(entry);
  }
}

export function runAskReader(options: {
  readonly scope: Pick<Parameters<PayloadProtectorPort["unprotect"]>[0], "ownerId" | "agentId">;
  readonly sources: RunExecutionSourcePort;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
}): (runId: string) => Promise<string | null> {
  return async (runId) => {
    const source = await options.sources.read(
      runId as Parameters<RunExecutionSourcePort["read"]>[0],
    );
    if (source?.sourceType !== "user_message") return null;
    const payload = await options.payloads.get(source.payloadRef);
    if (!payload || payload.contentType !== "text/plain") return null;
    const text = new TextDecoder("utf-8", { fatal: false }).decode(
      await options.protector.unprotect({ ...options.scope, payload }),
    );
    return looksLikeCredential(text) ? null : text;
  };
}
