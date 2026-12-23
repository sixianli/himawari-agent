import { createHash } from "node:crypto";
import {
  ACTION_HOLD_MAXIMUM_SECONDS,
  ACTION_HOLD_SETTING_KEY,
  ACTION_UNDO_CHANGED_ERROR_CODE,
  ACTION_UNDO_GONE_ERROR_CODE,
  ACTION_WITHDRAWN_ERROR_CODE,
  type ActionLedgerEntry,
  type ActionLedgerStorePort,
  ApplicationPortError,
  type AuthorityFence,
  type ClockPort,
  type GatewayAuthenticationContext,
  type IdempotentAgentCommand,
  PORT_ERROR_CODES,
  type ProductConfiguration,
} from "@himawari-agent/application";
import {
  ACTION_LIST_LIMIT,
  type GatewayV2Command,
  type GatewayV2Query,
  type GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { ACTION_TRY_UNDO_EVENT, renderPrompt } from "@himawari-agent/prompt-catalog";
import type { ActionEntryDescriber } from "./action-entry-details.js";
import { type ActionUndoService, undoEntryId } from "./action-undo.js";
import { isConflict } from "./context-external-content.js";
import { ownerActionHoldSeconds } from "./owner-scope-authorization.js";
import type { InboxSource, InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";

export const PRODUCTION_ACTION_OPERATIONS = Object.freeze([
  "actions.read",
  "actions.change",
  "actions.hold.set",
] as const);

export const ACTION_HOLD_CHOICES = Object.freeze([0, 5, 10, 20, ACTION_HOLD_MAXIMUM_SECONDS]);

const THREAD_PAGE = 100;
const TITLE_LIMIT = 200;

type ActionsQuery = Extract<GatewayV2Query, { type: "actions.read" }>;
type ActionsChange = Extract<GatewayV2Command, { type: "actions.change" }>;
type ActionsHold = Extract<GatewayV2Command, { type: "actions.hold.set" }>;
type Scope = { readonly ownerId: string; readonly agentId: string };

export interface ActionHoldSetting {
  read(): Promise<number>;
  write(seconds: number): Promise<void>;
}

const HOLD_WRITE_ATTEMPTS = 3;

export const ACTION_TRY_UNDO_EVENT_KIND = "action_try_undo";

export class ProductionActionTryUndo {
  #inbox: Pick<ProductionInbox, "submit"> | undefined;
  #sources: Pick<InboxSourceRegistry, "get"> | undefined;

  sourceLabel(kind: string): InboxSource["label"] {
    return this.#sources?.get(kind)?.label;
  }

  registerSource(registry: InboxSourceRegistry): void {
    this.#sources = registry;
    registry.register({
      kind: ACTION_TRY_UNDO_EVENT_KIND,
      describe: "用户在“做过的事”里点了“试着撤回”",
      label: {
        zh: "你点了“试着撤回”后",
        en: "After you asked to try undoing",
        ja: "取り消しを頼まれたあと",
      },
      externalContent: false,
      fromOwner: true,
      priority: 1,
    });
  }

  attach(inbox: Pick<ProductionInbox, "submit">): void {
    this.#inbox = inbox;
  }

  async submit(entry: ActionLedgerEntry): Promise<boolean> {
    if (!this.#inbox) return false;
    const submitted = await this.#inbox.submit({
      sourceKind: ACTION_TRY_UNDO_EVENT_KIND,
      sourceRef: entry.id,
      sourceVersion: "1",
      summary: renderPrompt(ACTION_TRY_UNDO_EVENT, {
        title: entry.title ?? entry.detail.zh,
        detail: entry.detail.zh,
        time: entry.settledAt ?? entry.createdAt,
      }),
      externalContent: false,
      threadId: null,
    });
    return submitted.accepted;
  }
}

export function ownerActionHold(options: {
  readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly authority: () => AuthorityFence;
  readonly clock: ClockPort;
}): ActionHoldSetting {
  const { state, configuration } = options;
  const write = async (seconds: number) => {
    const { ownerId, agentId } = configuration;
    const record = await state.readScopedState(ownerId, agentId, ACTION_HOLD_SETTING_KEY);
    if (record?.value["seconds"] === seconds) return;
    const value = { seconds, actorId: ownerId };
    await state.commitStateAndEvents({
      command: {
        ownerId,
        agentId,
        commandType: "actions.hold.set",
        idempotencyKey:
          `${ACTION_HOLD_SETTING_KEY}:${record?.revision ?? 0}:${seconds}` as IdempotentAgentCommand["idempotencyKey"],
        commandFingerprint: createHash("sha256")
          .update(JSON.stringify([record?.revision ?? 0, value]))
          .digest("hex"),
        authority: options.authority(),
      },
      state: { key: ACTION_HOLD_SETTING_KEY, expectedRevision: record?.revision ?? null, value },
      events: [],
      resultRef: ACTION_HOLD_SETTING_KEY,
      committedAt: options.clock.now(),
    });
  };
  return {
    read: ownerActionHoldSeconds(state, configuration),
    write: async (seconds) => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await write(seconds);
        } catch (error) {
          if (!isConflict(error) || attempt >= HOLD_WRITE_ATTEMPTS - 1) throw error;
        }
      }
    },
  };
}

export interface ProductionActionControlOptions {
  readonly scope: Scope;
  readonly ledger: Pick<ActionLedgerStorePort, "get" | "list" | "withdraw">;
  readonly undo: Pick<ActionUndoService, "undo" | "handles">;
  readonly hold: ActionHoldSetting;
  readonly threadTitle: (threadId: string) => Promise<string | null>;
  readonly tryUndo?: Pick<ProductionActionTryUndo, "submit">;
  readonly describer?: () => Pick<ActionEntryDescriber, "describe">;
  readonly clock: ClockPort;
}

function entryState(entry: ActionLedgerEntry, now: number) {
  if (entry.state === "not_done" && entry.errorCode === ACTION_WITHDRAWN_ERROR_CODE)
    return "withdrawn";
  if (entry.state === "started")
    return entry.holdUntil !== null && Date.parse(entry.holdUntil) > now ? "waiting" : "running";
  if (entry.state === "asked") return "waiting";
  return entry.state;
}

export class ProductionActionControl {
  readonly #options: ProductionActionControlOptions;

  constructor(options: ProductionActionControlOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    if (query.type !== "actions.read") throw new Error("ACTION_OPERATION_NOT_INSTALLED");
    const { threadId, before } = (query as ActionsQuery).payload;
    const { entries, more } = await this.#page(
      threadId,
      before ? { createdAt: before.createdAt, id: before.entryId } : undefined,
    );
    const titles = new Map<string, string | null>();
    for (const entry of entries)
      if (!titles.has(entry.threadId))
        titles.set(entry.threadId, await this.#options.threadTitle(entry.threadId));
    const now = Date.parse(this.#options.clock.now());
    const describer = this.#options.describer?.();
    const views = [];
    for (const entry of entries) {
      const undone = await this.#options.ledger.get({
        ...this.#options.scope,
        id: undoEntryId(entry.id),
      });
      const details = describer
        ? await describer.describe(entry, { undone: undone?.state === "done" })
        : {
            runId: entry.runId,
            ask: null,
            target: null,
            basisNote: null,
            file: null,
            name: null,
            thing: null,
            source: null,
            reason: null,
            grant: null,
            undoAction: null,
          };
      views.push({
        entryId: entry.id,
        threadId: entry.threadId,
        threadTitle: titles.get(entry.threadId)?.slice(0, TITLE_LIMIT) || null,
        tool: entry.tool,
        detail: entry.detail,
        title: entry.title,
        preview: entry.preview,
        state: entryState(entry, now),
        undo: this.#undo(entry, undone, now),
        basis: entry.basis,
        errorCode: entry.errorCode,
        createdAt: entry.createdAt,
        settledAt: entry.settledAt,
        holdUntil: entry.holdUntil,
        undoneAt: undone?.state === "done" ? undone.settledAt : null,
        ...details,
      });
    }
    return {
      ...query,
      kind: "snapshot",
      type: "actions.snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
      payload: {
        entries: views,
        more,
        holdSeconds: await this.#options.hold.read(),
        holdChoices: [...ACTION_HOLD_CHOICES],
        generatedAt: this.#options.clock.now(),
      },
    } as GatewayV2Snapshot;
  }

  async execute(
    command: GatewayV2Command,
    authentication?: Pick<GatewayAuthenticationContext, "sessionId">,
  ): Promise<{ resultRef: string; replayed: boolean }> {
    const { scope } = this.#options;
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== scope.ownerId ||
      command.scope.agentId !== scope.agentId
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "ACTION_OWNER_REQUIRED");
    if (command.type === "actions.hold.set") return this.#hold((command as ActionsHold).payload);
    if (command.type !== "actions.change") throw new Error("ACTION_OPERATION_NOT_INSTALLED");
    const { entryIds, action } = (command as ActionsChange).payload;
    if (
      entryIds.length === 0 ||
      entryIds.length > ACTION_LIST_LIMIT ||
      new Set(entryIds).size !== entryIds.length
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ACTION_ENTRIES_INVALID");
    if (action === "withdraw") return this.#withdraw(entryIds);
    if (action === "undo") return this.#undoAll(entryIds, authentication?.sessionId);
    return this.#tryUndo(entryIds);
  }

  async #page(
    threadId: string | null,
    before: { readonly createdAt: string; readonly id: string } | undefined,
  ): Promise<{ entries: readonly ActionLedgerEntry[]; more: boolean }> {
    const { ledger, scope } = this.#options;
    const kept: ActionLedgerEntry[] = [];
    let cursor = before;
    for (;;) {
      const page = await ledger.list({
        ...scope,
        limit: THREAD_PAGE,
        ...(cursor ? { before: cursor } : {}),
      });
      for (const entry of page) {
        if (entry.undoOf !== null || entry.state === "asked") continue;
        if (threadId !== null && entry.threadId !== threadId) continue;
        if (kept.length === ACTION_LIST_LIMIT) return { entries: kept, more: true };
        kept.push(entry);
      }
      const last = page.at(-1);
      if (page.length < THREAD_PAGE || !last || threadId !== null)
        return { entries: kept, more: false };
      cursor = { createdAt: last.createdAt, id: last.id };
    }
  }

  #undo(entry: ActionLedgerEntry, undone: ActionLedgerEntry | undefined, now: number) {
    if (undone) {
      if (undone.state === "done") return "undone";
      if (undone.state === "started") return "undoing";
      if (undone.errorCode === ACTION_UNDO_CHANGED_ERROR_CODE) return "changed";
      if (undone.errorCode === ACTION_UNDO_GONE_ERROR_CODE) return "gone";
      return "failed";
    }
    if (entry.state === "started" && entry.holdUntil !== null && Date.parse(entry.holdUntil) > now)
      return "withdrawable";
    if (entry.state !== "done") return "none";
    if (entry.undo === "program" && this.#options.undo.handles(entry.capabilityRef))
      return "available";
    if (entry.undo === "assisted") return "try";
    return "none";
  }

  async #withdraw(entryIds: readonly string[]): Promise<{ resultRef: string; replayed: boolean }> {
    const { ledger, scope, clock } = this.#options;
    const at = clock.now();
    const results: string[] = [];
    for (const id of entryIds) {
      const entry = await ledger.withdraw({ ...scope, id, at });
      if (!entry)
        throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ACTION_NOT_FOUND");
      if (entry.errorCode !== ACTION_WITHDRAWN_ERROR_CODE)
        throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ACTION_ALREADY_SENT");
      results.push(`${entry.id}:withdrawn`);
    }
    return { resultRef: results.join(","), replayed: false };
  }

  async #undoAll(
    entryIds: readonly string[],
    sessionId: string | undefined,
  ): Promise<{ resultRef: string; replayed: boolean }> {
    const results: string[] = [];
    for (const id of entryIds) {
      const outcome = await this.#options.undo.undo(id, sessionId ? { sessionId } : {});
      if (outcome.kind === "not_found")
        throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ACTION_NOT_FOUND");
      if (outcome.kind === "not_undoable")
        throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ACTION_NOT_UNDOABLE");
      results.push(
        `${id}:${outcome.kind === "pending" ? "undoing" : outcome.entry.state}:${outcome.entry.errorCode ?? ""}`,
      );
    }
    return { resultRef: results.join(","), replayed: false };
  }

  async #tryUndo(entryIds: readonly string[]): Promise<{ resultRef: string; replayed: boolean }> {
    const { ledger, scope, tryUndo } = this.#options;
    if (!tryUndo)
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ACTION_NOT_SUPPORTED");
    const entries: ActionLedgerEntry[] = [];
    for (const id of entryIds) {
      const entry = await ledger.get({ ...scope, id });
      if (!entry || entry.undoOf !== null)
        throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ACTION_NOT_FOUND");
      if (entry.state !== "done" || entry.undo !== "assisted")
        throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ACTION_NOT_UNDOABLE");
      entries.push(entry);
    }
    for (const entry of entries)
      if (!(await tryUndo.submit(entry)))
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          "ACTION_TRY_UNDO_UNAVAILABLE",
        );
    return { resultRef: entries.map(({ id }) => `${id}:try`).join(","), replayed: false };
  }

  async #hold({ seconds }: { readonly seconds: number }) {
    if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > ACTION_HOLD_MAXIMUM_SECONDS)
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "ACTION_HOLD_INVALID");
    await this.#options.hold.write(seconds);
    return { resultRef: `${ACTION_HOLD_SETTING_KEY}:${seconds}`, replayed: false };
  }
}

export function announcingHolds(
  ledger: ActionLedgerStorePort,
  held: (threadId: string) => void,
): ActionLedgerStorePort {
  const announce = (entry: ActionLedgerEntry | undefined) => {
    if (entry?.state === "started" && entry.holdUntil !== null) held(entry.threadId);
    return entry;
  };
  return {
    record: async (input) => announce(await ledger.record(input)) as ActionLedgerEntry,
    start: async (input) => announce(await ledger.start(input)),
    withdraw: (input) => ledger.withdraw(input),
    settle: (input) => ledger.settle(input),
    get: (input) => ledger.get(input),
    list: (input) => ledger.list(input),
  };
}
