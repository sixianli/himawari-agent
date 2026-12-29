import { createHash } from "node:crypto";
import type { DataClassification, OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  ACTION_KIND_RISK_BASELINE,
  ApplicationPortError,
  type AuthorityFence,
  type ClockPort,
  type GatewayAuthenticationContext,
  type IdempotentAgentCommand,
  type JsonObject,
  OPTION_CHOICE_MESSAGE_PREFIX,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type ThreadCommandService,
  type ThreadRepositoryPort,
  type ToolActionRegistry,
  type ToolActionRow,
  tappedOption,
} from "@himawari-agent/application";
import {
  MESSAGE_OPTION_DISMISS_ID,
  type MESSAGE_OPTION_LAUNCHES,
  type MessageOptionsV3,
} from "@himawari-agent/gateway-contracts";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  OPTION_DISMISS_LABEL,
  OPTION_LAUNCH_CONNECT_GMAIL_LABEL,
  OPTION_LAUNCH_DELETE_CHATS_LABEL,
  TOOL_OFFER_OPTIONS,
  TOOL_OFFER_OPTIONS_ANSWER_DONE,
  TOOL_OWED_OPTION,
} from "@himawari-agent/prompt-catalog";
import { isConflict } from "./context-external-content.js";
import { parameterFingerprint } from "./parameter-fingerprint.js";
import type { ChosenRounds, ProductionChatDays } from "./production-chat-days.js";
import { OWED_ID_PATTERN, type OwedOption, type ProductionOwed } from "./production-owed.js";
import {
  ProductionProposals,
  parseProposal,
  RECORD_PROPOSAL_OUTCOME_CAPABILITY_REF,
} from "./production-proposals.js";
import { isProjectMessage } from "./production-subthreads.js";

type Admission = Parameters<ThreadCommandService["admitOwnerMessage"]>[0];
type OwnerId = Admission["ownerId"];
type AgentId = Admission["agentId"];
type ThreadId = Admission["threadId"];
type MessageId = NonNullable<Admission["messageId"]>;
type ProductThreadMessage = Awaited<ReturnType<ThreadRepositoryPort["listMessages"]>>[number];

export const OFFER_OPTIONS_CAPABILITY_REF = "owner.options.offer";

const LABEL_LIMIT = 200;
const REASON_LIMIT = 500;
const SUMMARY_LIMIT = 1000;
const BECAUSE_LIMIT = 300;
type MessageOptionLaunch = (typeof MESSAGE_OPTION_LAUNCHES)[number];

const OPTION_LAUNCH_LABELS: Readonly<Record<MessageOptionLaunch, { readonly text: string }>> = {
  connect_gmail: OPTION_LAUNCH_CONNECT_GMAIL_LABEL,
  delete_chats: OPTION_LAUNCH_DELETE_CHATS_LABEL,
};

const OPTION_LIMIT = 3;
const DECLINE_LIMIT = 20;
const ARGUMENT_LIMIT = 8000;
const LATER_MESSAGES = 200;
const WRITE_ATTEMPTS = 3;
const ADMIT_ATTEMPTS = 3;
const SET_PREFIX = "message-options:set:";
const RUN_PREFIX = "message-options:run:";
const MESSAGE_PREFIX = "message-options:message:";
const CHOICE_PREFIX = "message-options:choice:";
const GRANT_PREFIX = "message-options:grant:";
const GRANT_USE_PREFIX = "message-options:grant-use:";

const digest = (value: unknown, length = 32) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);

export class OfferOptionsInputError extends Error {
  readonly code: "OFFER_OPTIONS_INPUT_INVALID" | "OFFER_OPTIONS_NOT_AVAILABLE";

  constructor(code: OfferOptionsInputError["code"]) {
    super(code);
    this.name = "OfferOptionsInputError";
    this.code = code;
  }
}

export function offerOptionsDescriptor(): RuntimeToolDescriptor {
  return {
    name: "reply_options_create",
    capabilityRef: OFFER_OPTIONS_CAPABILITY_REF,
    description: TOOL_OFFER_OPTIONS.text,
    parameters: {
      type: "object",
      properties: {
        proposal: {
          type: "object",
          properties: {
            summary: { type: "string", minLength: 1, maxLength: 300 },
            basis: { type: "string", minLength: 1, maxLength: 500 },
          },
          required: ["summary", "basis"],
          additionalProperties: false,
        },
        options: {
          type: "array",
          minItems: 1,
          maxItems: OPTION_LIMIT,
          items: {
            type: "object",
            properties: {
              label: { type: "string", minLength: 1, maxLength: LABEL_LIMIT },
              reason: { type: "string", minLength: 1, maxLength: REASON_LIMIT },
              owed: {
                type: "object",
                description: TOOL_OWED_OPTION.text,
                properties: {
                  item: { type: "string", pattern: OWED_ID_PATTERN.source },
                  because: { type: "string", minLength: 1, maxLength: BECAUSE_LIMIT },
                },
                required: ["item", "because"],
                additionalProperties: false,
              },
              action: {
                type: "object",
                properties: {
                  tool: { type: "string", minLength: 1, maxLength: 128 },
                  arguments: { type: "object" },
                },
                required: ["tool", "arguments"],
                additionalProperties: false,
              },
            },
            required: ["label"],
            additionalProperties: false,
          },
        },
        decline: { type: "string", minLength: 1, maxLength: DECLINE_LIMIT },
        answer_done: { type: "boolean", description: TOOL_OFFER_OPTIONS_ANSWER_DONE.text },
      },
      required: ["options", "answer_done"],
      additionalProperties: false,
    },
  };
}

interface StoredAction {
  readonly tool: string;
  readonly arguments: JsonObject;
  readonly fingerprint: string;
  readonly summary: string;
}

interface StoredItem {
  readonly optionId: string;
  readonly label: string;
  readonly reason: string | null;
  readonly action: StoredAction | null;
  readonly launch?: MessageOptionLaunch;
  readonly chatDeletion?: ChosenRounds;
  readonly owed?: OwedOption;
}

interface StoredSet {
  readonly setId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly createdAt: string;
  readonly items: readonly StoredItem[];
  readonly decline?: string;
  readonly plain?: true;
  readonly alsoIn?: string;
}

interface StoredChoice {
  readonly setId: string;
  readonly optionId: string;
}

interface StoredGrant {
  readonly enabled: true;
  readonly tool: string;
  readonly fingerprint: string;
  readonly setId: string;
  readonly optionId: string;
}

export interface MessageOptionsDecoration {
  readonly options: MessageOptionsV3 | null;
  readonly chosenFrom: StoredChoice | null;
}

export interface ProductionMessageOptionsOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
  readonly authority: () => AuthorityFence;
  readonly registry: Pick<ToolActionRegistry, "forTool">;
  readonly threads: Pick<
    ThreadRepositoryPort,
    "read" | "listMessages" | "readCommittedMessagesByIds"
  >;
  readonly commands: Pick<ThreadCommandService, "admitOwnerMessage">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly mainThread: { readonly read: () => Promise<string | undefined> };
  readonly timeZone: OwnerTimeZoneReader;
  readonly chats?: Pick<ProductionChatDays, "remaining">;
  readonly owed?: () => Pick<ProductionOwed, "ask" | "chose" | "awaitingAnswer"> | undefined;
}

function clip(text: string, limit: number): string {
  const characters = [...text.replace(/\s+/gu, " ").trim()];
  return characters.length <= limit
    ? characters.join("")
    : `${characters.slice(0, limit - 1).join("")}…`;
}

function declineLabel(set: Pick<StoredSet, "decline">): string {
  return set.decline ?? OPTION_DISMISS_LABEL.text;
}

function plainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function argumentText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function optionActionAllowed(row: ToolActionRow | undefined): row is ToolActionRow {
  return (
    row !== undefined &&
    row.authorization === "owner_scope" &&
    row.actionKind !== "READ" &&
    row.capabilityRef !== OFFER_OPTIONS_CAPABILITY_REF &&
    row.capabilityRef !== RECORD_PROPOSAL_OUTCOME_CAPABILITY_REF &&
    row.targetType !== "owner-message" &&
    row.targetType !== "owner-chats"
  );
}

export function optionActionNeedsPresence(row: ToolActionRow | undefined): boolean {
  if (row === undefined) return true;
  return (
    row.family === "device_action" ||
    row.ownerPresenceRequired ||
    ACTION_KIND_RISK_BASELINE[row.actionKind] === "CRITICAL" ||
    (row.actionKind === "DELETE" && !row.reversible) ||
    row.disclosure === "public"
  );
}

function notFound(reason: string): never {
  throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, reason);
}

function stale(): never {
  throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "OPTION_STALE");
}

export class ProductionMessageOptions {
  readonly #options: ProductionMessageOptionsOptions;

  readonly #proposals: ProductionProposals;

  constructor(options: ProductionMessageOptionsOptions) {
    this.#options = options;
    this.#proposals = new ProductionProposals(options);
  }

  async proposalBoard(threadId: string): Promise<string | undefined> {
    return (await this.#options.mainThread.read()) === threadId
      ? this.#proposals.board()
      : undefined;
  }

  recordProposalOutcome(invocation: RuntimeToolInvocation): Promise<unknown> {
    return this.#proposals.recordOutcome(invocation);
  }

  async offer(invocation: RuntimeToolInvocation): Promise<unknown> {
    const args = invocation.arguments;
    const listed = args["options"];
    if (
      Object.keys(args).some(
        (name) => !["options", "proposal", "decline", "answer_done"].includes(name),
      ) ||
      !Array.isArray(listed) ||
      listed.length === 0 ||
      listed.length > OPTION_LIMIT
    )
      throw new OfferOptionsInputError("OFFER_OPTIONS_INPUT_INVALID");
    const threadId = invocation.context?.threadId;
    if (!threadId) throw new OfferOptionsInputError("OFFER_OPTIONS_NOT_AVAILABLE");
    const items = listed.map((entry, index) => this.#item(entry, index));
    if (new Set(items.map(({ label }) => label)).size < items.length)
      throw new OfferOptionsInputError("OFFER_OPTIONS_INPUT_INVALID");
    const decline = this.#decline(args["decline"], items);
    const proposal = parseProposal(args["proposal"]);
    const setId = `set:${digest([invocation.runId, invocation.toolCallId], 24)}`;
    const asks = items.flatMap(({ optionId, owed }) => (owed ? [{ ...owed, optionId }] : []));
    if (asks.length > 0) {
      const owed = this.#options.owed?.();
      if (!owed) throw new OfferOptionsInputError("OFFER_OPTIONS_INPUT_INVALID");
      await owed.ask({ runId: invocation.runId, setId, asks });
    }
    const value: StoredSet = {
      setId,
      threadId,
      runId: invocation.runId,
      createdAt: this.#options.clock.now(),
      items,
      ...(decline ? { decline } : {}),
    };
    await this.#writeOnce(`${SET_PREFIX}${setId}`, value as unknown as JsonObject);
    await this.#put(`${RUN_PREFIX}${invocation.runId}`, { setId }, "message_options.run");
    const proposalId = await this.#proposals.record({
      setId,
      runId: invocation.runId,
      threadId,
      proposal,
    });
    return {
      offered: true,
      ...(proposalId ? { proposal: proposalId } : {}),
      setId,
      options: [
        ...items.map(({ optionId, label, action }) => ({
          optionId,
          label,
          action: action ? action.tool : null,
        })),
        { optionId: MESSAGE_OPTION_DISMISS_ID, label: declineLabel(value), action: null },
      ],
    };
  }

  async offerUnder(input: {
    readonly messageId?: string;
    readonly runId: string;
    readonly threadId: string;
    readonly alsoIn?: string;
    readonly labels: readonly string[];
  }): Promise<void> {
    const { messageId, runId, threadId, alsoIn, labels } = input;
    const setId = `set:${digest([messageId ?? runId, labels], 24)}`;
    const value: StoredSet = {
      setId,
      threadId,
      runId,
      createdAt: this.#options.clock.now(),
      items: labels.map((label, index) => ({
        optionId: `o${index + 1}`,
        label: clip(label, LABEL_LIMIT),
        reason: null,
        action: null,
      })),
      plain: true,
      ...(alsoIn === undefined ? {} : { alsoIn }),
    };
    await this.#writeOnce(`${SET_PREFIX}${setId}`, value as unknown as JsonObject);
    await this.#put(
      messageId === undefined ? `${RUN_PREFIX}${runId}` : `${MESSAGE_PREFIX}${messageId}`,
      { setId },
      "message_options.run",
    );
  }

  async labelsOfRun(runId: string): Promise<readonly string[]> {
    const set = await this.#pointed(`${RUN_PREFIX}${runId}`);
    return set?.plain ? set.items.map(({ label }) => label) : [];
  }

  async offerLaunch(
    invocation: RuntimeToolInvocation,
    launch: MessageOptionLaunch,
    chatDeletion?: ChosenRounds,
  ): Promise<boolean> {
    const threadId = invocation.context?.threadId;
    if (!threadId) return false;
    const setId = `set:${digest([invocation.runId, invocation.toolCallId, launch], 24)}`;
    const value: StoredSet = {
      setId,
      threadId,
      runId: invocation.runId,
      createdAt: this.#options.clock.now(),
      items: [
        {
          optionId: `launch:${launch}`,
          label: OPTION_LAUNCH_LABELS[launch].text,
          reason: null,
          action: null,
          launch,
          ...(chatDeletion ? { chatDeletion } : {}),
        },
      ],
    };
    await this.#writeOnce(`${SET_PREFIX}${setId}`, value as unknown as JsonObject);
    await this.#put(`${RUN_PREFIX}${invocation.runId}`, { setId }, "message_options.run");
    return true;
  }

  #decline(value: unknown, items: readonly StoredItem[]): string | undefined {
    if (value !== undefined && typeof value !== "string")
      throw new OfferOptionsInputError("OFFER_OPTIONS_INPUT_INVALID");
    const decline = value === undefined ? undefined : clip(value, DECLINE_LIMIT);
    const shown = decline ?? OPTION_DISMISS_LABEL.text;
    if (shown.length === 0 || items.some(({ label }) => label === shown))
      throw new OfferOptionsInputError("OFFER_OPTIONS_INPUT_INVALID");
    return decline;
  }

  #item(entry: unknown, index: number): StoredItem {
    const invalid = () => new OfferOptionsInputError("OFFER_OPTIONS_INPUT_INVALID");
    if (!plainObject(entry)) throw invalid();
    if (Object.keys(entry).some((name) => !["label", "reason", "action", "owed"].includes(name)))
      throw invalid();
    const label = entry["label"];
    const reason = entry["reason"];
    const action = entry["action"];
    if (typeof label !== "string" || label.trim().length === 0) throw invalid();
    if (reason !== undefined && (typeof reason !== "string" || reason.trim().length === 0))
      throw invalid();
    const optionId = `o${index + 1}`;
    const owed = this.#owedOption(entry["owed"]);
    const base = {
      optionId,
      reason: typeof reason === "string" ? clip(reason, REASON_LIMIT) : null,
      ...(owed ? { owed } : {}),
    };
    if (action === undefined) return { ...base, label: clip(label, LABEL_LIMIT), action: null };
    if (
      !plainObject(action) ||
      Object.keys(action).some((name) => !["tool", "arguments"].includes(name))
    )
      throw invalid();
    const tool = action["tool"];
    const parameters = action["arguments"];
    if (typeof tool !== "string" || !plainObject(parameters)) throw invalid();
    if (JSON.stringify(parameters).length > ARGUMENT_LIMIT) throw invalid();
    const row = this.#options.registry.forTool(tool);
    if (!optionActionAllowed(row) || row.toolIsPrefix) throw invalid();
    const detail = row.detail(parameters, "zh");
    const lines = Object.entries(parameters).map(
      ([name, value]) => `${name}：${argumentText(value)}`,
    );
    return {
      ...base,
      label: clip(detail, LABEL_LIMIT),
      action: {
        tool,
        arguments: parameters,
        fingerprint: parameterFingerprint(parameters),
        summary: clip([detail, ...lines].join("\n"), SUMMARY_LIMIT),
      },
    };
  }

  #owedOption(value: unknown): OwedOption | undefined {
    if (value === undefined) return undefined;
    const item = plainObject(value) ? value["item"] : undefined;
    const because = plainObject(value) ? value["because"] : undefined;
    if (
      !plainObject(value) ||
      Object.keys(value).some((name) => !["item", "because"].includes(name)) ||
      typeof item !== "string" ||
      !OWED_ID_PATTERN.test(item) ||
      typeof because !== "string" ||
      because.length === 0 ||
      because.length > BECAUSE_LIMIT
    )
      throw new OfferOptionsInputError("OFFER_OPTIONS_INPUT_INVALID");
    return { item, because };
  }

  async decorate(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly threadId: string;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlyMap<string, MessageOptionsDecoration>> {
    const decorations = new Map<string, MessageOptionsDecoration>();
    if (input.ownerId !== this.#options.ownerId || input.agentId !== this.#options.agentId)
      return decorations;
    const lastByRun = new Map<string, ProductThreadMessage>();
    for (const message of input.messages) {
      if (message.role !== "agent") continue;
      if (!isProjectMessage(message.id)) {
        if (message.runId) lastByRun.set(message.runId, message);
        continue;
      }
      const set = await this.#pointed(`${MESSAGE_PREFIX}${message.id}`);
      if (set && [set.threadId, set.alsoIn].includes(input.threadId))
        decorations.set(message.id, {
          options: await this.#view(set, message),
          chosenFrom: null,
        });
    }
    for (const [runId, message] of lastByRun) {
      const set = await this.#setForRun(runId);
      if (!set || set.threadId !== input.threadId) continue;
      decorations.set(message.id, {
        options: await this.#view(set, message),
        chosenFrom: null,
      });
    }
    for (const message of input.messages) {
      if (message.role !== "owner" || !tappedOption(message.id)) continue;
      const choice = await this.#choice(message.id);
      if (choice) decorations.set(message.id, { options: null, chosenFrom: choice });
    }
    return decorations;
  }

  async choose(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly threadId: ThreadId;
    readonly messageId: string;
    readonly setId: string;
    readonly optionId: string;
    readonly idempotencyKey: string;
    readonly authentication: GatewayAuthenticationContext;
  }): ReturnType<ThreadCommandService["admitOwnerMessage"]> {
    const { ownerId, agentId, threadId } = input;
    if (ownerId !== this.#options.ownerId || agentId !== this.#options.agentId)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "OPTION_SCOPE_MISMATCH");
    const set = await this.#set(input.setId);
    if (!set || ![set.threadId, set.alsoIn].includes(threadId)) notFound("OPTION_SET_NOT_FOUND");
    const [message] = await this.#options.threads.readCommittedMessagesByIds({
      ownerId,
      agentId,
      threadId: set.threadId as ThreadId,
      messageIds: [input.messageId as MessageId],
    });
    if (!message || message.role !== "agent" || message.runId !== set.runId)
      notFound("OPTION_MESSAGE_NOT_FOUND");
    const dismiss = input.optionId === MESSAGE_OPTION_DISMISS_ID;
    const item = dismiss
      ? undefined
      : set.items.find(({ optionId }) => optionId === input.optionId);
    if (!dismiss && !item) notFound("OPTION_NOT_FOUND");
    let action = item?.action ?? null;
    if (action && item?.owed && !(await this.#actionOpen(set, message, input.optionId)))
      action = null;
    if (
      action &&
      !input.authentication.recentAuthenticationEvidence &&
      optionActionNeedsPresence(this.#options.registry.forTool(action.tool))
    )
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "OPTION_OWNER_PRESENCE_REQUIRED",
      );
    const key = action
      ? digest(["action", set.setId, input.optionId])
      : digest(["say", set.setId, input.optionId, input.idempotencyKey]);
    const ownerMessageId = `${OPTION_CHOICE_MESSAGE_PREFIX}${key}`;
    const runId = `run:option:${key}`;
    if (
      action &&
      !(await this.#choice(ownerMessageId)) &&
      !(await this.#actionOpen(set, message, input.optionId))
    )
      stale();
    const label = item ? item.label : declineLabel(set);
    const contentRef = `option-content:${key}`;
    const resultRef = `option-result:${key}`;
    const dataClassification = await this.#write(contentRef, label);
    await this.#write(resultRef, "thread-action:option");
    await this.#writeOnce(`${CHOICE_PREFIX}${ownerMessageId}`, {
      setId: set.setId,
      optionId: input.optionId,
    });
    await this.#proposals.chose({
      setId: set.setId,
      dismissed: dismiss,
      accepted: action !== null,
      label,
    });
    if (set.items.some(({ owed }) => owed))
      await this.#options.owed?.()?.chose({
        setId: set.setId,
        optionId: dismiss ? null : input.optionId,
        key,
      });
    if (action)
      await this.#writeOnce(`${GRANT_PREFIX}${runId}`, {
        tool: action.tool,
        fingerprint: action.fingerprint,
        setId: set.setId,
        optionId: input.optionId,
        enabled: true,
      });
    let lastError: unknown;
    for (let attempt = 0; attempt < ADMIT_ATTEMPTS; attempt += 1) {
      const thread = await this.#options.threads.read(ownerId, agentId, threadId);
      if (!thread) notFound("THREAD_NOT_FOUND");
      try {
        return await this.#options.commands.admitOwnerMessage({
          ownerId,
          agentId,
          threadId,
          expectedThreadRevision: thread.revision,
          sessionId: (input.authentication.sessionId ??
            `session:option:${digest(input.authentication.deviceId, 24)}`) as Admission["sessionId"],
          idempotencyKey: `option:${key}`,
          contentRef: contentRef as Admission["contentRef"],
          sourceProofRef: `option:${set.setId}:${input.optionId}`,
          dataClassification,
          resultRef: resultRef as Admission["resultRef"],
          messageId: ownerMessageId as MessageId,
          turnId: `turn:option:${key}` as NonNullable<Admission["turnId"]>,
          runId: runId as NonNullable<Admission["runId"]>,
          occurredAt: this.#options.clock.now(),
        });
      } catch (error) {
        lastError = error;
        if (!isConflict(error)) throw error;
      }
    }
    throw lastError;
  }

  async #actionOpen(
    set: StoredSet,
    message: ProductThreadMessage,
    optionId: string,
  ): Promise<boolean> {
    if ((await this.#setForRun(set.runId))?.setId !== set.setId) return false;
    return (await this.#states(set, message)).get(optionId) === "open";
  }

  async ownerChose(invocation: RuntimeToolInvocation, tool: string): Promise<boolean> {
    const record = await this.#read(`${GRANT_PREFIX}${invocation.runId}`);
    const grant = record?.value as Partial<StoredGrant> | undefined;
    return (
      grant?.enabled === true &&
      grant.tool === tool &&
      grant.fingerprint === parameterFingerprint(invocation.arguments)
    );
  }

  async claimGrant(input: {
    readonly runId: string;
    readonly tool: string;
    readonly parameterFingerprint: string;
    readonly intentId: string;
  }): Promise<{ readonly key: string; readonly revision: number } | undefined> {
    const key = `${GRANT_PREFIX}${input.runId}`;
    const record = await this.#read(key);
    const grant = record?.value as Partial<StoredGrant> | undefined;
    if (
      !record ||
      !grant ||
      grant.enabled !== true ||
      grant.tool !== input.tool ||
      grant.fingerprint !== input.parameterFingerprint
    )
      return undefined;
    const useKey = `${GRANT_USE_PREFIX}${input.runId}`;
    await this.#writeOnce(useKey, { intentId: input.intentId });
    const use = await this.#read(useKey);
    return use?.value["intentId"] === input.intentId
      ? { key, revision: record.revision }
      : undefined;
  }

  async #view(set: StoredSet, message: ProductThreadMessage): Promise<MessageOptionsV3> {
    const states = new Map(
      set.items.some(({ action }) => action) ? await this.#states(set, message) : [],
    );
    for (const { optionId, action, owed } of set.items)
      if (
        action &&
        owed &&
        states.get(optionId) === "stale" &&
        (await this.#options.owed?.()?.awaitingAnswer(owed.item))
      )
        states.set(optionId, "open");
    const items = await Promise.all(
      set.items.map(async (item) => {
        const chatDeletion = item.chatDeletion
          ? ((await this.#options.chats?.remaining(item.chatDeletion)) ?? null)
          : null;
        return {
          optionId: item.optionId,
          label: item.label,
          reason: item.reason,
          action: item.action ? { tool: item.action.tool, summary: item.action.summary } : null,
          ownerPresence: item.action
            ? optionActionNeedsPresence(this.#options.registry.forTool(item.action.tool))
            : false,
          launch: item.launch ?? null,
          chatDeletion,
          state: item.action
            ? (states.get(item.optionId) ?? "stale")
            : item.chatDeletion && chatDeletion === null
              ? ("stale" as const)
              : ("open" as const),
        };
      }),
    );
    return {
      setId: set.setId,
      items: [
        ...items,
        ...(set.plain
          ? []
          : [
              {
                optionId: MESSAGE_OPTION_DISMISS_ID,
                label: declineLabel(set),
                reason: null,
                action: null,
                ownerPresence: false,
                launch: null,
                chatDeletion: null,
                state: "open" as const,
              },
            ]),
      ],
    };
  }

  async #states(
    set: StoredSet,
    message: ProductThreadMessage,
  ): Promise<ReadonlyMap<string, "open" | "chosen" | "stale">> {
    const actions = set.items.filter(({ action }) => action).map(({ optionId }) => optionId);
    const all = (state: "open" | "stale") => new Map(actions.map((id) => [id, state] as const));
    const later = await this.#options.threads.listMessages(
      this.#options.ownerId as OwnerId,
      this.#options.agentId as AgentId,
      message.threadId,
      message.sequence,
      LATER_MESSAGES,
    );
    const owner = later.find(({ role }) => role === "owner");
    if (owner) {
      const choice = tappedOption(owner.id) ? await this.#choice(owner.id) : undefined;
      const chosen = choice?.setId === set.setId ? choice.optionId : undefined;
      return new Map(actions.map((id) => [id, id === chosen ? "chosen" : "stale"] as const));
    }
    if (later.length >= LATER_MESSAGES) return all("stale");
    const runs = new Set(
      later.flatMap(({ role, runId }) =>
        role === "agent" && runId && runId !== set.runId ? [runId] : [],
      ),
    );
    for (const runId of runs) if (await this.#setForRun(runId)) return all("stale");
    return all("open");
  }

  #setForRun(runId: string): Promise<StoredSet | undefined> {
    return this.#pointed(`${RUN_PREFIX}${runId}`);
  }

  async #pointed(key: string): Promise<StoredSet | undefined> {
    const pointer = await this.#read(key);
    const setId = pointer?.value["setId"];
    return typeof setId === "string" ? this.#set(setId) : undefined;
  }

  async #set(setId: string): Promise<StoredSet | undefined> {
    const record = await this.#read(`${SET_PREFIX}${setId}`);
    return record ? (record.value as unknown as StoredSet) : undefined;
  }

  async #choice(messageId: string): Promise<StoredChoice | undefined> {
    const record = await this.#read(`${CHOICE_PREFIX}${messageId}`);
    const setId = record?.value["setId"];
    const optionId = record?.value["optionId"];
    return typeof setId === "string" && typeof optionId === "string"
      ? { setId, optionId }
      : undefined;
  }

  #read(key: string) {
    return this.#options.state.readScopedState(
      this.#options.ownerId as OwnerId,
      this.#options.agentId as AgentId,
      key,
    );
  }

  async #commit(
    key: string,
    expectedRevision: number | null,
    value: JsonObject,
    commandType: string,
  ): Promise<void> {
    await this.#options.state.commitStateAndEvents({
      command: {
        ownerId: this.#options.ownerId as OwnerId,
        agentId: this.#options.agentId as AgentId,
        commandType,
        idempotencyKey:
          `${key}:${expectedRevision ?? 0}:${digest(value, 16)}` as IdempotentAgentCommand["idempotencyKey"],
        commandFingerprint: digest([expectedRevision, value], 64),
        authority: this.#options.authority(),
      },
      state: { key, expectedRevision, value },
      events: [],
      resultRef: key,
      committedAt: this.#options.clock.now(),
    });
  }

  async #writeOnce(key: string, value: JsonObject): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      if (await this.#read(key)) return;
      try {
        await this.#commit(key, null, value, "message_options.record");
        return;
      } catch (error) {
        if (!isConflict(error) || attempt >= WRITE_ATTEMPTS - 1) throw error;
      }
    }
  }

  async #put(key: string, value: JsonObject, commandType: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      const record = await this.#read(key);
      if (record && digest(record.value) === digest(value)) return;
      try {
        await this.#commit(key, record?.revision ?? null, value, commandType);
        return;
      } catch (error) {
        if (!isConflict(error) || attempt >= WRITE_ATTEMPTS - 1) throw error;
      }
    }
  }

  async #write(ref: string, text: string) {
    const { payloads, protector, clock } = this.#options;
    const dataClassification: DataClassification = "private";
    if (!(await payloads.get(ref as never)))
      await payloads.put(
        await protector.protect({
          ownerId: this.#options.ownerId as OwnerId,
          agentId: this.#options.agentId as AgentId,
          ref,
          contentType: "text/plain",
          dataClassification,
          plaintext: new TextEncoder().encode(text),
          createdAt: clock.now(),
        }),
      );
    return dataClassification;
  }
}
