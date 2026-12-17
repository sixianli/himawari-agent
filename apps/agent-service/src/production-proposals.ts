import { createHash } from "node:crypto";
import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  type AuthorityFence,
  type ClockPort,
  type IdempotentAgentCommand,
  type JsonObject,
  ownerLocalDay,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type ThreadCommandService,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  PROPOSAL_BOARD_HEADER,
  PROPOSAL_BOARD_LINE,
  PROPOSAL_BOARD_OMITTED,
  PROPOSAL_STATE_CHOSE,
  PROPOSAL_STATE_DISMISSED,
  PROPOSAL_STATE_REJECTED,
  PROPOSAL_STATE_UNANSWERED,
  renderPrompt,
  TOOL_RECORD_PROPOSAL_OUTCOME,
} from "@himawari-agent/prompt-catalog";
import { isConflict } from "./context-external-content.js";

type Admission = Parameters<ThreadCommandService["admitOwnerMessage"]>[0];
type OwnerId = Admission["ownerId"];
type AgentId = Admission["agentId"];

export const RECORD_PROPOSAL_OUTCOME_CAPABILITY_REF = "owner.options.record-proposal-outcome";

const INDEX_KEY = "proposals:index";
const RECORD_PREFIX = "proposal:";
const RUN_PREFIX = "proposal-run:";
const SUMMARY_LIMIT = 300;
const BASIS_LIMIT = 500;
const NOTE_LIMIT = 300;
const BOARD_SCAN = 200;
const BOARD_CHARACTERS = 6000;
const WRITE_ATTEMPTS = 4;
const ID_PATTERN = /^p-[0-9a-f]{10}$/u;

export type ProposalOutcomeKind = "dismissed" | "chose" | "accepted" | "rejected";

interface StoredOutcome {
  readonly kind: ProposalOutcomeKind;
  readonly by: "button" | "model";
  readonly at: string;
  readonly label?: string;
  readonly note?: string;
}

interface StoredProposal {
  readonly id: string;
  readonly setId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly summary: string;
  readonly basis: string;
  readonly createdAt: string;
  readonly superseded: boolean;
  readonly outcome: StoredOutcome | null;
}

export interface ProposalInput {
  readonly summary: string;
  readonly basis: string;
}

export class ProposalInputError extends Error {
  readonly code: "PROPOSAL_INPUT_INVALID" | "PROPOSAL_OUTCOME_INVALID";

  constructor(code: ProposalInputError["code"]) {
    super(code);
    this.name = "ProposalInputError";
    this.code = code;
  }
}

export interface ProductionProposalsOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
  readonly authority: () => AuthorityFence;
  readonly clock: ClockPort;
  readonly timeZone: OwnerTimeZoneReader;
}

const digest = (value: unknown, length = 32) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);

function oneLine(text: string, limit: number): string {
  const characters = [...text.replace(/\s+/gu, " ").trim()];
  return characters.length <= limit
    ? characters.join("")
    : `${characters.slice(0, limit - 1).join("")}…`;
}

function plainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function proposalId(setId: string): string {
  return `p-${digest(["proposal", setId], 10)}`;
}

export function recordProposalOutcomeDescriptor(): RuntimeToolDescriptor {
  return {
    name: "proposal_outcome_record",
    capabilityRef: RECORD_PROPOSAL_OUTCOME_CAPABILITY_REF,
    capabilityHandleRef: null,
    description: TOOL_RECORD_PROPOSAL_OUTCOME.text,
    parameters: {
      type: "object",
      properties: {
        proposal: { type: "string", minLength: 1, maxLength: 32 },
        outcome: { type: "string", enum: ["rejected", "accepted"] },
        note: { type: "string", minLength: 1, maxLength: NOTE_LIMIT },
      },
      required: ["proposal", "outcome", "note"],
      additionalProperties: false,
    },
  };
}

export function parseProposal(value: unknown): ProposalInput | undefined {
  if (value === undefined) return undefined;
  const invalid = () => new ProposalInputError("PROPOSAL_INPUT_INVALID");
  if (!plainObject(value)) throw invalid();
  if (Object.keys(value).some((name) => name !== "summary" && name !== "basis")) throw invalid();
  const { summary, basis } = value;
  if (typeof summary !== "string" || typeof basis !== "string") throw invalid();
  const cleanSummary = oneLine(summary, SUMMARY_LIMIT);
  const cleanBasis = oneLine(basis, BASIS_LIMIT);
  if (cleanSummary.length === 0 || cleanBasis.length === 0) throw invalid();
  return { summary: cleanSummary, basis: cleanBasis };
}

export class ProductionProposals {
  readonly #options: ProductionProposalsOptions;

  constructor(options: ProductionProposalsOptions) {
    this.#options = options;
  }

  async record(input: {
    readonly setId: string;
    readonly runId: string;
    readonly threadId: string;
    readonly proposal: ProposalInput | undefined;
  }): Promise<string | undefined> {
    const id = proposalId(input.setId);
    await this.#supersedeRun(input.runId, input.proposal ? id : undefined);
    if (!input.proposal) return undefined;
    const value: StoredProposal = {
      id,
      setId: input.setId,
      runId: input.runId,
      threadId: input.threadId,
      summary: input.proposal.summary,
      basis: input.proposal.basis,
      createdAt: this.#options.clock.now(),
      superseded: false,
      outcome: null,
    };
    if (!(await this.#read(`${RECORD_PREFIX}${id}`)))
      await this.#write(`${RECORD_PREFIX}${id}`, () => value);
    await this.#index(id);
    await this.#write(`${RUN_PREFIX}${input.runId}`, () => ({ id }));
    return id;
  }

  async recordSaid(input: {
    readonly key: string;
    readonly runId: string;
    readonly threadId: string;
    readonly proposal: ProposalInput;
  }): Promise<string> {
    const id = proposalId(`said:${input.key}`);
    const value: StoredProposal = {
      id,
      setId: `said:${input.key}`,
      runId: input.runId,
      threadId: input.threadId,
      summary: input.proposal.summary,
      basis: input.proposal.basis,
      createdAt: this.#options.clock.now(),
      superseded: false,
      outcome: null,
    };
    if (!(await this.#read(`${RECORD_PREFIX}${id}`)))
      await this.#write(`${RECORD_PREFIX}${id}`, () => value);
    await this.#index(id);
    return id;
  }

  async chose(input: {
    readonly setId: string;
    readonly dismissed: boolean;
    readonly accepted: boolean;
    readonly label: string;
  }): Promise<void> {
    const key = `${RECORD_PREFIX}${proposalId(input.setId)}`;
    if (!(await this.#read(key))) return;
    const kind: ProposalOutcomeKind = input.dismissed
      ? "dismissed"
      : input.accepted
        ? "accepted"
        : "chose";
    await this.#write(key, (current) => {
      const proposal = current as unknown as StoredProposal;
      if (proposal.outcome?.by === "button" && proposal.outcome.kind !== "chose") return proposal;
      return {
        ...proposal,
        outcome: {
          kind,
          by: "button",
          at: this.#options.clock.now(),
          ...(kind === "chose" ? { label: oneLine(input.label, SUMMARY_LIMIT) } : {}),
        },
      } as unknown as JsonObject;
    });
    const settled = (await this.#read(key))?.value as unknown as StoredProposal | undefined;
    if (settled?.outcome?.kind === "accepted") await this.#unindex(settled.id);
  }

  async recordOutcome(invocation: RuntimeToolInvocation): Promise<unknown> {
    const invalid = () => new ProposalInputError("PROPOSAL_OUTCOME_INVALID");
    const args = invocation.arguments;
    if (Object.keys(args).some((name) => !["proposal", "outcome", "note"].includes(name)))
      throw invalid();
    const { proposal: id, outcome, note } = args;
    if (typeof id !== "string" || !ID_PATTERN.test(id)) throw invalid();
    if (outcome !== "rejected" && outcome !== "accepted") throw invalid();
    if (typeof note !== "string" || note.trim().length === 0) throw invalid();
    const key = `${RECORD_PREFIX}${id}`;
    const existing = await this.#read(key);
    if (!existing) throw invalid();
    const found = existing.value as unknown as StoredProposal;
    if (found.threadId !== invocation.context?.threadId) throw invalid();
    if (found.outcome?.by === "button" && found.outcome.kind !== "chose") throw invalid();
    await this.#write(key, (current) => {
      const proposal = current as unknown as StoredProposal;
      if (proposal.outcome?.by === "button" && proposal.outcome.kind !== "chose") throw invalid();
      return {
        ...proposal,
        outcome: {
          kind: outcome,
          by: "model",
          at: this.#options.clock.now(),
          note: oneLine(note, NOTE_LIMIT),
        },
      } as unknown as JsonObject;
    });
    if (outcome === "accepted") await this.#unindex(id);
    else await this.#index(id);
    return { recorded: true, proposal: id, outcome };
  }

  async board(): Promise<string | undefined> {
    const index = await this.#read(INDEX_KEY);
    const ids = this.#ids(index?.value);
    if (ids.length === 0) return undefined;
    const scanned = ids.slice(-BOARD_SCAN).reverse();
    const lines: string[] = [];
    let used = 0;
    let omitted = ids.length - scanned.length;
    for (const id of scanned) {
      const record = await this.#read(`${RECORD_PREFIX}${id}`);
      const proposal = record?.value as unknown as StoredProposal | undefined;
      if (!proposal || proposal.superseded || proposal.outcome?.kind === "accepted") continue;
      const line = renderPrompt(PROPOSAL_BOARD_LINE, {
        id: proposal.id,
        date: ownerLocalDay(proposal.createdAt, this.#options.timeZone.current()),
        summary: proposal.summary,
        basis: proposal.basis,
        state: this.#state(proposal.outcome),
      });
      if (used + line.length > BOARD_CHARACTERS) {
        omitted += 1;
        continue;
      }
      used += line.length;
      lines.push(line);
    }
    if (lines.length === 0) return undefined;
    if (omitted > 0) lines.push(renderPrompt(PROPOSAL_BOARD_OMITTED, { count: String(omitted) }));
    return [PROPOSAL_BOARD_HEADER.text, ...lines].join("\n");
  }

  #state(outcome: StoredOutcome | null): string {
    if (!outcome) return PROPOSAL_STATE_UNANSWERED.text;
    if (outcome.kind === "dismissed") return PROPOSAL_STATE_DISMISSED.text;
    if (outcome.kind === "chose")
      return renderPrompt(PROPOSAL_STATE_CHOSE, { label: outcome.label ?? "" });
    return renderPrompt(PROPOSAL_STATE_REJECTED, { note: outcome.note ?? "" });
  }

  async #supersedeRun(runId: string, next: string | undefined): Promise<void> {
    const pointer = await this.#read(`${RUN_PREFIX}${runId}`);
    const earlier = pointer?.value["id"];
    if (typeof earlier !== "string" || earlier === next) return;
    const key = `${RECORD_PREFIX}${earlier}`;
    const record = await this.#read(key);
    if (!record || (record.value as unknown as StoredProposal).outcome !== null) return;
    await this.#write(key, (current) => {
      const proposal = current as unknown as StoredProposal;
      return proposal.outcome === null
        ? ({ ...proposal, superseded: true } as unknown as JsonObject)
        : proposal;
    });
    await this.#unindex(earlier);
  }

  async #index(id: string): Promise<void> {
    await this.#write(INDEX_KEY, (current) => {
      const ids = this.#ids(current);
      return ids.includes(id) ? { ids } : { ids: [...ids, id] };
    });
  }

  async #unindex(id: string): Promise<void> {
    await this.#write(INDEX_KEY, (current) => ({
      ids: this.#ids(current).filter((listed) => listed !== id),
    }));
  }

  #ids(value: unknown): string[] {
    const ids = plainObject(value) ? value["ids"] : undefined;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  }

  #read(key: string) {
    return this.#options.state.readScopedState(
      this.#options.ownerId as OwnerId,
      this.#options.agentId as AgentId,
      key,
    );
  }

  async #write(key: string, change: (current: JsonObject) => JsonObject | object): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      const record = await this.#read(key);
      const value = change(record?.value ?? {}) as JsonObject;
      if (record && digest(record.value) === digest(value)) return;
      const expectedRevision = record?.revision ?? null;
      try {
        await this.#options.state.commitStateAndEvents({
          command: {
            ownerId: this.#options.ownerId as OwnerId,
            agentId: this.#options.agentId as AgentId,
            commandType: "proposals.record",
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
        return;
      } catch (error) {
        if (!isConflict(error) || attempt >= WRITE_ATTEMPTS - 1) throw error;
      }
    }
  }
}
