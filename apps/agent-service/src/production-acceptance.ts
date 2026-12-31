import { createHash } from "node:crypto";
import type {
  AcceptanceAnswer,
  AcceptanceCheckRecord,
  AcceptanceEvidenceKind,
  AcceptanceOutcome,
  AcceptanceStorePort,
  AcceptanceSubject,
  ClockPort,
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadStorePort,
} from "@himawari-agent/application";
import {
  ACCEPTANCE_BRIEF,
  ACCEPTANCE_NOT_REPORTED,
  ACCEPTANCE_USER_WORDS,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export interface AcceptanceRequirement {
  readonly id: string;
  readonly text: string;
  readonly quotes?: readonly {
    readonly text: string;
    readonly messageId: string;
    readonly runId: string;
    readonly saidAt: string;
  }[];
}

export interface AcceptanceEvidenceContent {
  readonly title: string;
  readonly text?: string;
  readonly images?: readonly { readonly mimeType: string; readonly data: string }[];
}

export interface AcceptanceEvidence {
  readonly kind: AcceptanceEvidenceKind;
  readonly toolCallId: string;
  readonly content: AcceptanceEvidenceContent;
}

export interface AcceptanceOutcomeItem {
  readonly number: number;
  readonly requirement: AcceptanceRequirement;
  readonly outcome: AcceptanceOutcome | null;
  readonly reason: string | null;
}

export interface AcceptanceItem extends AcceptanceOutcomeItem {
  readonly evidence: readonly AcceptanceEvidence[];
}

export interface AcceptanceOutcomes {
  readonly check: AcceptanceCheckRecord;
  readonly items: readonly AcceptanceOutcomeItem[];
}

export interface AcceptanceView {
  readonly check: AcceptanceCheckRecord;
  readonly items: readonly AcceptanceItem[];
}

export interface AcceptanceMade {
  readonly title: string;
  readonly text: string;
}

export interface ProductionAcceptanceOptions {
  readonly ownerId: OwnerRuleScope["ownerId"];
  readonly agentId: OwnerRuleScope["agentId"];
  readonly store: AcceptanceStorePort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
}

export function acceptanceBrief(input: {
  readonly goal: string;
  readonly words?: string | undefined;
  readonly requirements: readonly AcceptanceRequirement[];
  readonly made: readonly AcceptanceMade[];
}): string {
  return renderPrompt(ACCEPTANCE_BRIEF, {
    goal: input.goal,
    words:
      input.words === undefined ? "" : renderPrompt(ACCEPTANCE_USER_WORDS, { words: input.words }),
    requirements: input.requirements
      .map((requirement, index) => `${index + 1}. ${requirement.text}`)
      .join("\n"),
    made: input.made.map(({ title, text }) => `${title}：\n${text}`).join("\n\n"),
  });
}

export class ProductionAcceptance {
  readonly #options: ProductionAcceptanceOptions;

  constructor(options: ProductionAcceptanceOptions) {
    this.#options = options;
  }

  get #scope() {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId };
  }

  async begin(input: {
    readonly id: string;
    readonly subject: AcceptanceSubject;
    readonly version: string | null;
    readonly makerRunId: string;
    readonly requirements: readonly AcceptanceRequirement[];
    readonly alongside?: readonly string[];
  }): Promise<AcceptanceCheckRecord> {
    const requirementsRef = `acceptance-requirements:${digest([input.id])}`;
    await this.#put(requirementsRef, input.requirements);
    return this.#options.store.begin({
      ...this.#scope,
      id: input.id,
      subject: input.subject,
      version: input.version,
      makerRunId: input.makerRunId,
      requirementsRef,
      requirementIds: input.requirements.map((requirement) => requirement.id),
      ...(input.alongside ? { alongside: input.alongside } : {}),
      now: this.#options.clock.now(),
    });
  }

  addRun(id: string, runId: string): Promise<AcceptanceAnswer> {
    return this.#options.store.addRun({
      ...this.#scope,
      id,
      runId,
      now: this.#options.clock.now(),
    });
  }

  async report(input: {
    readonly id: string;
    readonly runId: string;
    readonly number: number;
    readonly outcome: AcceptanceOutcome;
    readonly reason: string;
    readonly evidence: readonly AcceptanceEvidence[];
  }): Promise<AcceptanceAnswer> {
    const check = await this.#options.store.read({ ...this.#scope, id: input.id });
    if (!check) return { accepted: false, reason: "ACCEPTANCE_CHECK_MISSING" };
    const requirementId = check.requirementIds[input.number - 1];
    if (requirementId === undefined)
      return { accepted: false, reason: "ACCEPTANCE_REQUIREMENT_UNKNOWN" };
    const said = [input.id, input.runId, requirementId];
    const reasonRef = `acceptance-reason:${digest([...said, input.outcome, input.reason])}`;
    await this.#put(reasonRef, input.reason);
    const evidence = [];
    for (const { kind, toolCallId, content } of input.evidence) {
      const contentRef = `acceptance-evidence:${digest([input.id, input.runId, toolCallId, kind])}`;
      await this.#put(contentRef, content);
      evidence.push({ kind, toolCallId, contentRef });
    }
    return this.#options.store.report({
      ...this.#scope,
      id: input.id,
      runId: input.runId,
      requirementId,
      outcome: input.outcome,
      reasonRef,
      evidence,
      now: this.#options.clock.now(),
    });
  }

  async finish(id: string, version: string | null): Promise<AcceptanceOutcomes> {
    const unreportedReasonRef = `acceptance-reason:${digest(["not-reported"])}`;
    await this.#put(unreportedReasonRef, ACCEPTANCE_NOT_REPORTED.text);
    const answer = await this.#options.store.finish({
      ...this.#scope,
      id,
      version,
      unreportedReasonRef,
      now: this.#options.clock.now(),
    });
    if (!answer.accepted) throw new Error(answer.reason);
    return this.#outcomes(answer.check);
  }

  async read(id: string): Promise<AcceptanceView | undefined> {
    const outcomes = await this.outcomes(id);
    if (!outcomes) return undefined;
    const { check } = outcomes;
    const items: AcceptanceItem[] = [];
    for (const item of outcomes.items) {
      const result = check.results.find(
        ({ requirementId }) => requirementId === item.requirement.id,
      );
      const evidence: AcceptanceEvidence[] = [];
      for (const { kind, toolCallId, contentRef } of result?.evidence ?? [])
        evidence.push({ kind, toolCallId, content: await this.#get(contentRef) });
      items.push({ ...item, evidence });
    }
    return { check, items };
  }

  async outcomes(id: string): Promise<AcceptanceOutcomes | undefined> {
    const check = await this.#options.store.read({ ...this.#scope, id });
    return check && this.#outcomes(check);
  }

  async list(subject: AcceptanceSubject, limit: number): Promise<readonly AcceptanceOutcomes[]> {
    const checks = await this.#options.store.list({ ...this.#scope, subject, limit });
    return Promise.all(checks.map((check) => this.#outcomes(check)));
  }

  async #outcomes(check: AcceptanceCheckRecord): Promise<AcceptanceOutcomes> {
    const requirements = await this.#get<readonly AcceptanceRequirement[]>(check.requirementsRef);
    const items: AcceptanceOutcomeItem[] = [];
    for (const [index, id] of check.requirementIds.entries()) {
      const requirement = requirements.find((item) => item.id === id);
      if (!requirement) throw new Error("ACCEPTANCE_REQUIREMENTS_CHANGED");
      const result = check.results.find((item) => item.requirementId === id);
      items.push({
        number: index + 1,
        requirement,
        outcome: result?.outcome ?? null,
        reason: result ? await this.#get<string>(result.reasonRef) : null,
      });
    }
    return { check, items };
  }

  async #get<Value>(ref: string): Promise<Value> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) throw new Error("ACCEPTANCE_CONTENT_MISSING");
    return JSON.parse(
      new TextDecoder().decode(
        await this.#options.protector.unprotect({ ...this.#scope, payload }),
      ),
    ) as Value;
  }

  async #put(ref: string, value: unknown): Promise<void> {
    if (await this.#options.payloads.get(ref as never)) return;
    await this.#options.payloads.put(
      await this.#options.protector.protect({
        ...this.#scope,
        ref,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(JSON.stringify(value)),
        createdAt: this.#options.clock.now(),
      }),
    );
  }
}
