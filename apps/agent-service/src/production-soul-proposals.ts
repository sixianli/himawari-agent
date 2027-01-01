import { createHash } from "node:crypto";
import {
  ApplicationPortError,
  type ApprovalRequest,
  type AuthorizationStorePort,
  approvalBodyPreview,
  type ClockPort,
  type GovernedActionIntent,
  MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  SOUL_PROPOSAL_DAYS,
  type SoulProposal,
  type SoulProposalKind,
  type SoulStorePort,
  type SoulVersion,
  type ThreadRepositoryPort,
  type ToolActionRow,
} from "@himawari-agent/application";
import {
  TOOL_RESULT_SOUL_EVIDENCE,
  TOOL_RESULT_SOUL_INVALID,
  TOOL_RESULT_SOUL_PROPOSAL_WAITING,
  TOOL_RESULT_SOUL_PROPOSED,
  TOOL_SOUL_PROPOSE,
} from "@himawari-agent/prompt-catalog";
import { findOwnerQuotes, type OwnerQuote } from "./owner-quotes.js";
import type { OwnerScopeAuthorization } from "./owner-scope-authorization.js";
import {
  type CurrentSoul,
  type ProductionSoulBook,
  soulProposalKey,
} from "./production-soul-book.js";
import {
  changedSoul,
  SOUL_CHANGES_SCHEMA,
  SoulToolError,
  soulChangesArgument,
} from "./production-soul-writer.js";
import { withdrawApprovals } from "./production-waiting-cards.js";
import {
  applySoulChanges,
  type SoulChange,
  SoulTextError,
  soulChangesBetween,
  soulDigest,
} from "./soul-text.js";
import { quotesWholeSentences } from "./standing-request.js";

export const SOUL_PROPOSE_TOOL = "soul_propose";
export const SOUL_PROPOSE_CAPABILITY_REF = "soul.propose";
export const SOUL_PROPOSAL_TARGET = "soul-proposal";

const KINDS: readonly SoulProposalKind[] = ["noticed", "rules", "factory"];
const DAY_MS = 86_400_000;
const LIST_LIMIT = 20;
const ACCEPT_ATTEMPTS = 3;

export interface SoulRule {
  readonly number: number;
  readonly text: string;
}

export interface SoulProposalContent {
  readonly baseVersion: number;
  readonly text: string;
  readonly changes: readonly SoulChange[];
  readonly quotes: readonly OwnerQuote[];
  readonly rules: readonly SoulRule[];
  readonly factory: string | null;
}

export interface WaitingSoulProposal {
  readonly proposal: SoulProposal;
  readonly content: SoulProposalContent;
  readonly approvalId: string | null;
}

export interface AcceptedSoulProposal {
  readonly proposal: SoulProposal;
  readonly version: SoulVersion;
  readonly changes: readonly SoulChange[];
}

export interface ProductionSoulProposalsOptions {
  readonly book: ProductionSoulBook;
  readonly store: Pick<SoulStorePort, "proposals" | "propose" | "settleProposal">;
  readonly threads: Pick<ThreadRepositoryPort, "read" | "listMessages" | "readMain">;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
  readonly clock: ClockPort;
  readonly factory: string;
  readonly approvals: Pick<AuthorizationStorePort, "listApprovals" | "resolveApproval">;
  readonly ownerScope: Pick<OwnerScopeAuthorization, "authorize">;
  readonly row: ToolActionRow;
  readonly rules: {
    read(number: number): Promise<string | undefined>;
    withdraw(number: number, reason: string): Promise<void>;
  };
  readonly record: (accepted: AcceptedSoulProposal, approvalId: string) => Promise<void>;
  readonly report: (accepted: AcceptedSoulProposal) => Promise<void>;
}

export function soulProposeDescriptor(): RuntimeToolDescriptor {
  return {
    name: SOUL_PROPOSE_TOOL,
    capabilityRef: SOUL_PROPOSE_CAPABILITY_REF,
    description: TOOL_SOUL_PROPOSE.text,
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", enum: [...KINDS] },
        edits: SOUL_CHANGES_SCHEMA,
        quotes: {
          type: "array",
          minItems: 2,
          maxItems: LIST_LIMIT,
          items: { type: "string", minLength: 1, maxLength: 2_000 },
        },
        rules: {
          type: "array",
          minItems: 1,
          maxItems: LIST_LIMIT,
          items: { type: "integer", minimum: 1 },
        },
      },
      required: ["reason"],
      additionalProperties: false,
    },
  };
}

function thin(detail: string): never {
  throw new SoulToolError(
    "SOUL_EVIDENCE_MISSING",
    `${TOOL_RESULT_SOUL_EVIDENCE.text}（${detail}）`,
  );
}

function waitingAlready(): never {
  throw new SoulToolError("SOUL_PROPOSAL_WAITING", TOOL_RESULT_SOUL_PROPOSAL_WAITING.text);
}

export function soulChangeLines(changes: readonly SoulChange[]): string {
  return changes
    .map(({ before, after }) => {
      if (before === null) return `加上：${after}`;
      if (after === null) return `删掉：${before}`;
      return `改前：${before}\n改后：${after}`;
    })
    .join("\n\n");
}

export function soulProposalCard(content: SoulProposalContent): string {
  const reason =
    content.factory !== null
      ? "依据：系统更新了出厂的 Soul。"
      : content.rules.length > 0
        ? `同意后，这几条规矩从记忆搬到 Soul：\n${content.rules.map(({ text }) => `“${text}”`).join("\n")}`
        : `依据，你说过：\n${content.quotes.map(({ text }) => `“${text}”`).join("\n")}`;
  return `${soulChangeLines(content.changes)}\n\n${reason}`;
}

function targetOf(approval: Pick<ApprovalRequest, "intentSnapshot">): string | undefined {
  const { capabilityRef, targets } = approval.intentSnapshot as Partial<GovernedActionIntent>;
  if (capabilityRef !== SOUL_PROPOSE_CAPABILITY_REF) return undefined;
  return targets?.find(({ type }) => type === SOUL_PROPOSAL_TARGET)?.ref;
}

const unfrozen = async (_key: string, value: unknown) => value;

export class ProductionSoulProposals {
  readonly #options: ProductionSoulProposalsOptions;

  constructor(options: ProductionSoulProposalsOptions) {
    this.#options = options;
  }

  async #content(proposal: SoulProposal): Promise<SoulProposalContent> {
    const stored = await this.#options.book.read(proposal.contentRef);
    if (stored === undefined) throw new Error("SOUL_PROPOSAL_CONTENT_MISSING");
    return JSON.parse(stored) as SoulProposalContent;
  }

  async #proposals(): Promise<readonly SoulProposal[]> {
    return this.#options.store.proposals(this.#options.book.scope);
  }

  async #open(): Promise<SoulProposal | undefined> {
    const waiting = (await this.#proposals()).find(({ state }) => state === "waiting");
    if (!waiting || waiting.expiresAt > this.#options.clock.now()) return waiting;
    await this.#settle(waiting, "expired");
    return undefined;
  }

  async #settle(
    { id }: SoulProposal,
    state: Exclude<SoulProposal["state"], "waiting">,
  ): Promise<void> {
    const { store, book, clock } = this.#options;
    await store.settleProposal({ ...book.scope, id, state, now: clock.now() });
  }

  async #approvalOf(proposal: SoulProposal): Promise<ApprovalRequest | undefined> {
    const { ownerId, agentId } = this.#options.book.scope;
    return (await this.#options.approvals.listApprovals(ownerId, agentId)).find(
      (approval) => targetOf(approval) === proposal.id,
    );
  }

  async waiting(): Promise<WaitingSoulProposal | undefined> {
    const proposal = await this.#open();
    if (!proposal) return undefined;
    const approval = await this.#approvalOf(proposal);
    return {
      proposal,
      content: await this.#content(proposal),
      approvalId: approval?.status === "pending" ? approval.id : null,
    };
  }

  async run(invocation: RuntimeToolInvocation): Promise<unknown> {
    const id = `soul-proposal:${createHash("sha256")
      .update(JSON.stringify([invocation.runId, invocation.toolCallId]))
      .digest("hex")
      .slice(0, 32)}`;
    const open = await this.#open();
    if (open && open.id !== id) waitingAlready();
    const proposal = open ?? (await this.#propose(invocation, id));
    const content = await this.#content(proposal);
    try {
      await this.#ask(invocation, proposal, content);
    } catch (error) {
      await this.#settle(proposal, "withdrawn");
      throw error;
    }
    return { proposal: id, changes: content.changes, note: TOOL_RESULT_SOUL_PROPOSED.text };
  }

  async #propose(invocation: RuntimeToolInvocation, id: string): Promise<SoulProposal> {
    const { book, store, clock } = this.#options;
    const args = invocation.arguments;
    const kind = KINDS.find((known) => known === args["reason"]);
    if (!kind)
      throw new SoulToolError("SOUL_INVALID", `${TOOL_RESULT_SOUL_INVALID.text}（reason 不对）`);
    const soul = await book.current();
    const content = await this.#argued(kind, invocation, soul);
    const contentRef = `soul-proposal-content:${id.slice(id.indexOf(":") + 1)}`;
    const subject =
      content.factory ??
      JSON.stringify([kind, content.quotes.map(({ messageId }) => messageId), content.rules]);
    await book.write(contentRef, JSON.stringify(content));
    try {
      return await store.propose({
        ...book.scope,
        id,
        kind,
        subjectDigest: soulDigest(subject),
        contentRef,
        runId: invocation.runId,
        toolCallId: invocation.toolCallId,
        expiresAt: new Date(Date.parse(clock.now()) + SOUL_PROPOSAL_DAYS * DAY_MS).toISOString(),
        now: clock.now(),
      });
    } catch (error) {
      if (error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.CONFLICT)
        waitingAlready();
      throw error;
    }
  }

  async #argued(
    kind: SoulProposalKind,
    invocation: RuntimeToolInvocation,
    soul: CurrentSoul,
  ): Promise<SoulProposalContent> {
    const nothing = { baseVersion: soul.version, quotes: [], rules: [], factory: null };
    if (kind === "factory") {
      const news = await this.factoryNews();
      return news ? { ...nothing, ...news } : thin("出厂的 Soul 没有新改动");
    }
    const changes = soulChangesArgument(invocation.arguments);
    const text = changedSoul(soul, changes);
    const content = { ...nothing, text, changes: soulChangesBetween(soul.text, text) };
    return kind === "noticed"
      ? { ...content, quotes: await this.#quotes(invocation) }
      : { ...content, rules: await this.#rules(invocation) };
  }

  async #quotes(invocation: RuntimeToolInvocation): Promise<readonly OwnerQuote[]> {
    const given = invocation.arguments["quotes"];
    const wanted = [...new Set((Array.isArray(given) ? given : []).map(String))];
    if (wanted.length < 2) thin("至少两句原话");
    const { threads, payloads, protector, book } = this.#options;
    const { ownerId, agentId } = book.scope;
    const threadId = await threads.readMain(ownerId, agentId);
    if (!threadId) thin("找不到原话");
    const found = await findOwnerQuotes({
      threads,
      payloads,
      protector,
      scope: book.scope,
      threadId,
      wanted,
      matches: quotesWholeSentences,
    });
    const missing = wanted.find((quote) => !found.has(quote));
    if (missing !== undefined) thin(`找不到“${missing.slice(0, 80)}”`);
    const quotes = [...found.values()];
    if (new Set(quotes.map(({ messageId }) => messageId)).size < 2)
      thin("这几句出自同一条消息，要在不同的话里说过");
    const declined = new Set<string>();
    for (const proposal of await this.#proposals())
      if (proposal.kind === "noticed" && proposal.state === "declined")
        for (const { messageId } of (await this.#content(proposal)).quotes) declined.add(messageId);
    const refused = quotes.find(({ messageId }) => declined.has(messageId));
    if (refused) thin(`用户对“${refused.text.slice(0, 80)}”点过“不改”`);
    return quotes;
  }

  async #rules(invocation: RuntimeToolInvocation): Promise<readonly SoulRule[]> {
    const given = invocation.arguments["rules"];
    const numbers = [...new Set((Array.isArray(given) ? given : []).map(Number))];
    if (numbers.length === 0) thin("要写规矩编号");
    return Promise.all(
      numbers.map(async (number) => ({
        number,
        text: (await this.#options.rules.read(number)) ?? thin(`没有第 ${number} 号在用的规矩`),
      })),
    );
  }

  async factoryNews(): Promise<
    Pick<SoulProposalContent, "text" | "changes" | "factory"> | undefined
  > {
    const { book, factory } = this.#options;
    const digest = soulDigest(factory);
    const seen = (await this.#proposals()).filter(
      ({ kind, state }) => kind === "factory" && (state === "accepted" || state === "declined"),
    );
    if (seen.some(({ subjectDigest }) => subjectDigest === digest)) return undefined;
    const [last] = seen;
    const first = (await book.versions()).at(-1);
    if (!first) return undefined;
    const known = last ? (await this.#content(last)).factory : await book.text(first);
    if (known === null || known === factory) return undefined;
    const soul = await book.current();
    let text = soul.text;
    if (soul.text === known) text = factory;
    else
      for (const change of soulChangesBetween(known, factory))
        try {
          text = applySoulChanges(text, [change]);
        } catch (error) {
          if (!(error instanceof SoulTextError)) throw error;
        }
    const changes = soulChangesBetween(soul.text, text);
    return changes.length === 0 ? undefined : { text, changes, factory };
  }

  async #ask(
    invocation: RuntimeToolInvocation,
    proposal: SoulProposal,
    content: SoulProposalContent,
  ): Promise<void> {
    const permission = await this.#options.ownerScope.authorize(
      invocation,
      this.#options.row,
      unfrozen,
      undefined,
      {
        step: proposal.id,
        ask: { until: proposal.expiresAt, answerGoesTo: "program" },
        targets: [{ type: SOUL_PROPOSAL_TARGET, ref: proposal.id }],
        display: async () => ({
          displayTitle: "改 Himawari 的 Soul",
          bodyPreview: approvalBodyPreview(
            soulProposalCard(content),
            MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
          ),
          bodyQuotes: true,
          origin: null,
        }),
      },
    );
    if (permission.decision !== "ASK") throw new Error("SOUL_PROPOSAL_CARD_REFUSED");
  }

  async answered(
    approval: Pick<ApprovalRequest, "id" | "status" | "intentSnapshot">,
  ): Promise<boolean> {
    const id = targetOf(approval);
    if (id === undefined || approval.status === "pending") return false;
    const proposal = (await this.#proposals()).find((known) => known.id === id);
    if (proposal?.state !== "waiting") return false;
    if (approval.status === "approved") await this.#accept(proposal, approval.id);
    else await this.#settle(proposal, approval.status === "denied" ? "declined" : "expired");
    return true;
  }

  async #accept(proposal: SoulProposal, approvalId: string): Promise<void> {
    const { rules, record, report } = this.#options;
    const content = await this.#content(proposal);
    const version = await this.#save(proposal, content);
    if (!version) return this.#settle(proposal, "withdrawn");
    for (const { number } of content.rules)
      await rules.withdraw(number, `${proposal.id}:${number}`);
    const accepted = { proposal, version, changes: content.changes };
    await record(accepted, approvalId);
    await report(accepted);
    await this.#settle(proposal, "accepted");
  }

  async #save(
    proposal: SoulProposal,
    content: SoulProposalContent,
  ): Promise<SoulVersion | undefined> {
    const { book } = this.#options;
    const key = soulProposalKey(proposal.id);
    for (let attempt = 0; attempt < ACCEPT_ATTEMPTS; attempt++) {
      const soul = await book.current();
      const saved = await book.savedAs(key);
      if (saved) return saved;
      const text = this.#onto(soul, content);
      if (text === undefined) return undefined;
      const version = await book.save({
        expectedVersion: soul.version,
        text,
        source: "proposal",
        key,
        runId: proposal.runId,
        evidence: {
          quotes: [
            ...content.quotes.map(({ text: quote, saidAt }) => ({ text: quote, saidAt })),
            ...content.rules.map((rule) => ({ text: rule.text, saidAt: null })),
          ],
        },
      });
      if (version) return version;
    }
    throw new Error("SOUL_KEEPS_CHANGING");
  }

  #onto(soul: CurrentSoul, content: SoulProposalContent): string | undefined {
    if (soul.version === content.baseVersion) return content.text;
    try {
      return applySoulChanges(soul.text, content.changes);
    } catch (error) {
      if (error instanceof SoulTextError) return undefined;
      throw error;
    }
  }

  async soulChanged(): Promise<void> {
    const proposal = await this.#open();
    if (!proposal) return;
    if (this.#onto(await this.#options.book.current(), await this.#content(proposal))) return;
    await withdrawApprovals(
      {
        ...this.#options.book.scope,
        approvals: this.#options.approvals,
        clock: this.#options.clock,
      },
      (approval) => targetOf(approval) === proposal.id,
    );
    await this.#settle(proposal, "withdrawn");
  }

  async catchUp(): Promise<void> {
    const proposal = await this.#open();
    const approval = proposal && (await this.#approvalOf(proposal));
    if (approval) await this.answered(approval);
  }

  async movedRules(version: SoulVersion): Promise<readonly number[]> {
    const proposal = (await this.#proposals()).find(
      ({ id }) => soulProposalKey(id) === version.requestKey,
    );
    return proposal ? (await this.#content(proposal)).rules.map(({ number }) => number) : [];
  }
}
