import { createHash } from "node:crypto";
import type {
  ClockPort,
  DataClassification,
  DecisionLedgerPort,
  InboxStorePort,
  PayloadProtectorPort,
  PayloadStorePort,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
  ThreadCommandService,
  WebPushStorePort,
} from "@himawari-agent/application";
import {
  herWordsPushKey,
  isMessageUrgency,
  MESSAGE_URGENCIES,
  type MessageUrgency,
  SPOKEN_REASON_CODES,
} from "@himawari-agent/application";
import { TOOL_TELL_OWNER } from "@himawari-agent/prompt-catalog";
import { type ArgumentProblem, missingArguments } from "./production-action-arguments.js";
import {
  decisionDurationMs,
  type InboxRunEvent,
  type InboxRunRegistry,
  spokenDecisionId,
} from "./production-inbox-delivery.js";
import type { ProductionOwed } from "./production-owed.js";
import {
  type ProductionProposals,
  type ProposalInput,
  parseProposal,
} from "./production-proposals.js";
import { isReminderEvent, reminderMessageId } from "./production-reminder-inbox.js";

type Post = Parameters<ThreadCommandService["postAgentMessage"]>[0];

export const TELL_OWNER_TOOL = "user_notify";
export const TELL_OWNER_CAPABILITY_REF = "owner.tell";
const TEXT_LIMIT = 4000;
const REASON_LIMIT = 1000;
const ARGUMENTS = ["text", "push", "urgency", "about", "reason", "proposal"];
const REQUIRED_ARGUMENTS = ["text", "push", "urgency", "reason"];
const PUSH_WINDOW_MS = 24 * 3_600_000;

export class TellOwnerInputError extends Error {
  readonly code:
    | "TELL_OWNER_INPUT_INVALID"
    | "TELL_OWNER_NOT_AVAILABLE"
    | "TELL_OWNER_OWED_NOT_OFFERED";
  readonly problems: readonly ArgumentProblem[];
  readonly events: readonly string[];

  constructor(code: "TELL_OWNER_NOT_AVAILABLE" | "TELL_OWNER_OWED_NOT_OFFERED");
  constructor(
    code: "TELL_OWNER_INPUT_INVALID",
    problems: readonly [ArgumentProblem, ...ArgumentProblem[]],
    events?: readonly string[],
  );
  constructor(
    code: TellOwnerInputError["code"],
    problems: readonly ArgumentProblem[] = [],
    events: readonly string[] = [],
  ) {
    super(code);
    this.name = "TellOwnerInputError";
    this.code = code;
    this.problems = problems;
    this.events = events;
  }
}

function argumentProblems(args: Readonly<Record<string, unknown>>): readonly ArgumentProblem[] {
  const { text, push, urgency, reason, about } = args;
  const missing = missingArguments(args, REQUIRED_ARGUMENTS);
  const fits: Readonly<Record<string, boolean>> = {
    text: typeof text === "string" && [...text].length <= TEXT_LIMIT,
    push: typeof push === "boolean",
    urgency: isMessageUrgency(urgency),
    reason: typeof reason === "string" && [...reason].length <= REASON_LIMIT,
    about:
      about === undefined ||
      (Array.isArray(about) && about.length > 0 && about.every((id) => typeof id === "string")),
  };
  return [
    ...missing,
    ...Object.keys(fits)
      .filter((field) => !fits[field] && !missing.some((problem) => problem.field === field))
      .map((field) => ({ field, problem: "not_allowed_value" as const })),
    ...Object.keys(args)
      .filter((field) => !ARGUMENTS.includes(field))
      .map((field) => ({ field, problem: "not_for_this_action" as const })),
  ];
}

export function tellOwnerDescriptor(): RuntimeToolDescriptor {
  return {
    name: TELL_OWNER_TOOL,
    capabilityRef: TELL_OWNER_CAPABILITY_REF,
    description: TOOL_TELL_OWNER.text,
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", minLength: 1, maxLength: TEXT_LIMIT },
        push: { type: "boolean" },
        urgency: { type: "string", enum: [...MESSAGE_URGENCIES] },
        about: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 128 },
          uniqueItems: true,
        },
        reason: { type: "string", minLength: 1, maxLength: REASON_LIMIT },
        proposal: {
          type: "object",
          properties: {
            summary: { type: "string", minLength: 1 },
            basis: { type: "string", minLength: 1 },
          },
          required: ["summary", "basis"],
          additionalProperties: false,
        },
      },
      required: ["text", "push", "urgency", "reason"],
      additionalProperties: false,
    },
  };
}

interface TellOwnerArguments {
  readonly text: string;
  readonly push: boolean;
  readonly reason: string;
  readonly urgency: MessageUrgency;
  readonly about?: readonly string[];
}

export interface ProductionTellOwnerOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly registry: InboxRunRegistry;
  readonly commands: Pick<ThreadCommandService, "postAgentMessage">;
  readonly ledger: Pick<DecisionLedgerPort, "recordSpoken">;
  readonly proposals: Pick<ProductionProposals, "recordSaid">;
  readonly push: Pick<WebPushStorePort, "enqueue">;
  readonly urgency: Pick<InboxStorePort, "recordUrgency">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly owed?: Pick<ProductionOwed, "mayTell">;
  readonly answersInChatApp: (runId: string) => Promise<boolean>;
  readonly messageExists?: (threadId: string, messageId: string) => Promise<boolean>;
}

export class ProductionTellOwner {
  readonly #options: ProductionTellOwnerOptions;

  constructor(options: ProductionTellOwnerOptions) {
    this.#options = options;
  }

  async run(invocation: RuntimeToolInvocation): Promise<unknown> {
    const args = invocation.arguments;
    const [problem, ...others] = argumentProblems(args);
    if (problem) throw new TellOwnerInputError("TELL_OWNER_INPUT_INVALID", [problem, ...others]);
    const { text, push, reason, urgency, about } = args as unknown as TellOwnerArguments;
    const proposal = this.#proposal(args["proposal"]);
    const run = this.#options.registry.get(invocation.runId);
    if (!run) throw new TellOwnerInputError("TELL_OWNER_NOT_AVAILABLE");
    if (
      this.#options.owed &&
      !(await this.#options.owed.mayTell({ runId: invocation.runId, events: run.events }))
    )
      throw new TellOwnerInputError("TELL_OWNER_OWED_NOT_OFFERED");
    const offered = run.events.map(({ entryId }) => entryId);
    const isNamed = (event: InboxRunEvent, id: string) =>
      event.entryId === id || event.sourceRef === id;
    const unknown = about?.some((id) => !run.events.some((event) => isNamed(event, id)));
    const targets = about
      ? run.events.filter((event) => about.some((id) => isNamed(event, id)))
      : run.events;
    const reminder = targets.find(isReminderEvent);
    if (unknown || (reminder && targets.length !== 1))
      throw new TellOwnerInputError(
        "TELL_OWNER_INPUT_INVALID",
        [{ field: "about", problem: about ? "not_allowed_value" : "missing" }],
        offered,
      );
    const { ownerId, agentId, clock, commands, ledger } = this.#options;
    const key = createHash("sha256")
      .update(JSON.stringify([invocation.runId, invocation.toolCallId]))
      .digest("hex")
      .slice(0, 32);
    const messageId = reminder
      ? reminderMessageId(reminder.sourceRef, reminder.sourceVersion)
      : `message:said:${key}`;
    if (reminder && (await this.#options.messageExists?.(run.threadId, messageId)))
      return { said: false, messageId, pushed: false, alreadyTold: true };
    const contentRef = `said:${key}`;
    const dataClassification = await this.#write(contentRef, text.trim());
    await commands.postAgentMessage({
      ownerId: ownerId as Post["ownerId"],
      agentId: agentId as Post["agentId"],
      threadId: run.threadId as Post["threadId"],
      runId: invocation.runId as Post["runId"],
      messageId: messageId as Post["messageId"],
      idempotencyKey: `tell-owner:${key}`,
      contentRef: contentRef as Post["contentRef"],
      dataClassification,
      resultRef: contentRef as Post["resultRef"],
    });
    const now = clock.now();
    await this.#options.urgency.recordUrgency({
      ownerId: ownerId as Post["ownerId"],
      agentId: agentId as Post["agentId"],
      messageId,
      urgency,
      now,
    });
    const only = targets.length === 1 ? targets[0] : undefined;
    const pushed = push && !(await this.#options.answersInChatApp(invocation.runId));
    const pushSourceKey = pushed
      ? await herWordsPushKey({
          messageId,
          ...(only
            ? { source: { kind: only.sourceKind, id: only.sourceRef, version: only.sourceVersion } }
            : {}),
        })
      : null;
    if (pushSourceKey)
      await this.#options.push.enqueue({
        ownerId: ownerId as Post["ownerId"],
        agentId: agentId as Post["agentId"],
        items: [
          {
            ownerId: ownerId as Post["ownerId"],
            agentId: agentId as Post["agentId"],
            sourceKey: pushSourceKey,
            kind: "reminder",
            sourceRef: messageId,
            threadId: run.threadId,
            createdAt: now,
            expiresAt: new Date(Date.parse(now) + PUSH_WINDOW_MS).toISOString(),
          },
        ],
        cursor: null,
        now,
      });
    const reasonRef = `decision-reason:${key}`;
    await this.#write(reasonRef, reason.trim());
    for (const event of targets)
      await ledger.recordSpoken({
        id: spokenDecisionId(event.entryId),
        ownerId: ownerId as Post["ownerId"],
        agentId: agentId as Post["agentId"],
        scenario: event.sourceKind,
        decidedAt: now,
        verdict: pushed ? "pushed" : "silent",
        reasonCode: pushed ? SPOKEN_REASON_CODES.pushed : SPOKEN_REASON_CODES.inApp,
        subjectRef: event.entryId,
        runId: invocation.runId,
        messageId,
        reasonRef,
        pushSourceKey,
        sourceIds: [event.sourceRef],
        durationMs: decisionDurationMs(event.createdAt, now),
      });
    const proposalId = proposal
      ? await this.#options.proposals.recordSaid({
          key,
          runId: invocation.runId,
          threadId: run.threadId,
          proposal,
        })
      : undefined;
    return {
      said: true,
      messageId,
      pushed,
      urgency,
      ...(proposalId ? { proposal: proposalId } : {}),
    };
  }

  #proposal(value: unknown): ProposalInput | undefined {
    try {
      return parseProposal(value);
    } catch {
      throw new TellOwnerInputError("TELL_OWNER_INPUT_INVALID", [
        { field: "proposal", problem: "not_allowed_value" },
      ]);
    }
  }

  async #write(ref: string, text: string) {
    const { payloads, protector, clock } = this.#options;
    const dataClassification: DataClassification = "private";
    if (!(await payloads.get(ref as never)))
      await payloads.put(
        await protector.protect({
          ownerId: this.#options.ownerId as Post["ownerId"],
          agentId: this.#options.agentId as Post["agentId"],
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
