import {
  ACTION_RULE_IDS,
  type ActionLedgerEntry,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type RunExecutionSourcePort,
  type ThreadArtifactScope,
  type ThreadArtifactStorePort,
} from "@himawari-agent/application";
import { FILE_CHANGE_CAPABILITY_REF } from "./production-file-changes.js";
import { looksLikeCredential } from "./production-memory-classification.js";
import type { MemoryWriteAction } from "./production-memory-write.js";
import {
  MEMORY_FORGET_CAPABILITY_REF,
  MEMORY_SAVE_CAPABILITY_REF,
  MEMORY_UPDATE_CAPABILITY_REF,
} from "./production-memory-write.js";

type Wording = Readonly<{ zh: string; en: string; ja: string }>;

export interface ActionEntryTarget {
  readonly text: string;
  readonly before: string | null;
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
}

export interface ActionEntryDetailsOptions {
  readonly memory?: {
    describe(
      action: MemoryWriteAction,
      key: string,
      number: number | undefined,
    ): Promise<ActionEntryTarget | undefined>;
  };
  readonly output: (runId: string, toolCallId: string) => Promise<unknown>;
  readonly ask: (runId: string) => Promise<string | null>;
  readonly ruleSummary: (ruleId: string) => Promise<string | null>;
  readonly files?: {
    readonly scope: ThreadArtifactScope;
    readonly store: Pick<ThreadArtifactStorePort, "versions">;
  };
}

export const ACTION_ASK_CHARACTERS = 200;
export const ACTION_TARGET_CHARACTERS = 2000;

const MEMORY_ACTIONS: ReadonlyMap<string, MemoryWriteAction> = new Map([
  [MEMORY_SAVE_CAPABILITY_REF, "save"],
  [MEMORY_UPDATE_CAPABILITY_REF, "update"],
  [MEMORY_FORGET_CAPABILITY_REF, "forget"],
]);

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

function memoryNumber(output: unknown): number | undefined {
  if (output === null || typeof output !== "object" || Array.isArray(output)) return undefined;
  const number = (output as Record<string, unknown>)["number"];
  return typeof number === "number" && Number.isSafeInteger(number) && number > 0
    ? number
    : undefined;
}

export class ActionEntryDescriber {
  readonly #options: ActionEntryDetailsOptions;
  readonly #asks = new Map<string, Promise<string | null>>();

  constructor(options: ActionEntryDetailsOptions) {
    this.#options = options;
  }

  async describe(entry: ActionLedgerEntry): Promise<ActionEntryDetails> {
    const [ask, target, basisNote, file] = await Promise.all([
      this.#ask(entry.runId),
      this.#target(entry),
      this.#basisNote(entry),
      this.#file(entry),
    ]);
    return { runId: entry.runId, ask, target, basisNote, file };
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

  async #target(entry: ActionLedgerEntry): Promise<ActionEntryTarget | null> {
    const action = MEMORY_ACTIONS.get(entry.capabilityRef);
    const memory = this.#options.memory;
    if (!action || !memory || entry.state !== "done") return null;
    const number =
      action === "save"
        ? undefined
        : memoryNumber(await this.#options.output(entry.runId, entry.toolCallId).catch(() => null));
    if (action !== "save" && number === undefined) return null;
    const described = await memory
      .describe(action, `${entry.runId}:${entry.toolCallId}`, number)
      .catch(() => undefined);
    if (!described) return null;
    const text = clip(described.text, ACTION_TARGET_CHARACTERS);
    if (text.length === 0) return null;
    const before =
      described.before === null ? null : clip(described.before, ACTION_TARGET_CHARACTERS);
    return { text, before: before && before.length > 0 ? before : null };
  }

  async #basisNote(entry: ActionLedgerEntry): Promise<Wording | null> {
    if (entry.basis !== "rule" || entry.basisRef === null) return null;
    const builtIn = BUILT_IN_RULE_NOTES.get(entry.basisRef);
    if (builtIn) return builtIn;
    const summary = await this.#options.ruleSummary(entry.basisRef).catch(() => null);
    if (summary === null || summary.trim().length === 0) return null;
    const kept = clip(summary, ACTION_ASK_CHARACTERS);
    return {
      zh: `${OWNER_RULE_NOTE.zh}${kept}`,
      en: `${OWNER_RULE_NOTE.en}${kept}`,
      ja: `${OWNER_RULE_NOTE.ja}${kept}`,
    };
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
