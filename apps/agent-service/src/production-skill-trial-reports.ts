import {
  type ApprovalRequest,
  approvalBodyPreview,
  type ClockPort,
  type GovernedActionIntent,
  MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
  type SkillTrialSettledState,
  type ToolActionRegistry,
} from "@himawari-agent/application";
import {
  renderPrompt,
  SKILL_IMPORT_REPORT_EVENT,
  SKILL_TRIAL_REPORT_EVENT,
  SKILL_TRIAL_VERDICT_BETTER,
  SKILL_TRIAL_VERDICT_NOT_BETTER,
  SKILL_TRIAL_VERDICT_NOT_NEEDED,
  SKILL_TRIAL_VERDICT_NOT_READ,
  SKILL_TRIAL_VERDICT_UNDECIDED,
  SKILL_TRIAL_VERDICT_UNTRIED,
} from "@himawari-agent/prompt-catalog";
import type { OwnerScopeAuthorization } from "./owner-scope-authorization.js";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";
import type {
  ProductionSkillTrials,
  SkillTrialAsk,
  SkillTrialOutcome,
} from "./production-skill-trials.js";
import {
  proposalOrigin,
  SKILL_WRITE_CAPABILITY_REF,
  skillCardText,
} from "./production-skill-writer.js";
import { skillTrialRow } from "./production-tool-actions.js";
import { type WaitingCardScope, withdrawApprovals } from "./production-waiting-cards.js";

export const SKILL_TRIAL_EVENT_KIND = "skill_trial";
export const SKILL_TRIAL_TARGET = "skill-trial";
const REPORT_PRIORITY = 3;
const DAY_MS = 86_400_000;

const VERDICTS: Readonly<Record<Exclude<SkillTrialSettledState, "stopped">, string>> = {
  better: SKILL_TRIAL_VERDICT_BETTER.text,
  not_better: SKILL_TRIAL_VERDICT_NOT_BETTER.text,
  not_needed: SKILL_TRIAL_VERDICT_NOT_NEEDED.text,
  not_read: SKILL_TRIAL_VERDICT_NOT_READ.text,
  undecided: SKILL_TRIAL_VERDICT_UNDECIDED.text,
};

function verdictOf({ state, result }: SkillTrialOutcome): string {
  if (state === "stopped") throw new Error("SKILL_TRIAL_STOPPED");
  if (result.untried === undefined) return VERDICTS[state];
  return [SKILL_TRIAL_VERDICT_UNTRIED.text, result.untried].filter(Boolean).join("原因：");
}

function checkLines({ result }: SkillTrialOutcome): string {
  return result.checks
    .map(({ text, candidate, baseline, tasks }) =>
      result.compared
        ? `- ${text}：带着它 ${candidate}/${tasks}，不带它 ${baseline}/${tasks}`
        : `- ${text}：不带它 ${baseline}/${tasks}`,
    )
    .join("\n");
}

export function skillTrialReport(outcomes: readonly SkillTrialOutcome[]): string | undefined {
  const settled = outcomes.filter(({ state }) => state !== "stopped");
  const [first] = settled;
  if (!first) return undefined;
  if (first.trial.source !== "imported")
    return renderPrompt(SKILL_TRIAL_REPORT_EVENT, {
      title: first.title,
      verdict: verdictOf(first),
      checks: checkLines(first),
    });
  return renderPrompt(SKILL_IMPORT_REPORT_EVENT, {
    skills: settled
      .map((outcome) =>
        [`“${outcome.title}”：${verdictOf(outcome)}`, checkLines(outcome)]
          .filter(Boolean)
          .join("\n"),
      )
      .join("\n\n"),
  });
}

export class SkillTrialReports {
  #inbox: Pick<ProductionInbox, "submit"> | undefined;

  registerSource(registry: InboxSourceRegistry): void {
    registry.register({
      kind: SKILL_TRIAL_EVENT_KIND,
      describe: "用户让你存的或装进来的技能在后台试完了",
      externalContent: false,
      fromOwner: false,
      priority: REPORT_PRIORITY,
      verbatim: true,
    });
  }

  attach(inbox: Pick<ProductionInbox, "submit">): void {
    this.#inbox = inbox;
  }

  async report(outcomes: readonly SkillTrialOutcome[]): Promise<void> {
    const summary = skillTrialReport(outcomes);
    const last = outcomes.at(-1);
    if (summary === undefined || !last) return;
    if (!this.#inbox) throw new Error("SKILL_TRIAL_INBOX_UNAVAILABLE");
    await this.#inbox.submit({
      sourceKind: SKILL_TRIAL_EVENT_KIND,
      sourceRef: last.trial.id,
      sourceVersion: last.state,
      summary,
      externalContent: false,
      threadId: null,
    });
  }
}

const unfrozen = async (_key: string, value: unknown) => value;

export function skillTrialAsker(options: {
  readonly ownerScope: Pick<OwnerScopeAuthorization, "authorize">;
  readonly registry: ToolActionRegistry;
  readonly clock: ClockPort;
  readonly askForDays: number;
}): (request: SkillTrialAsk) => Promise<void> {
  return async ({ trial, title, files }) => {
    const row = options.registry.forCapability(SKILL_WRITE_CAPABILITY_REF);
    if (!row) throw new Error("SKILL_WRITE_ROW_MISSING");
    const askUntil = new Date(
      Date.parse(options.clock.now()) + options.askForDays * DAY_MS,
    ).toISOString();
    const body = `${proposalOrigin("后台试过了，有几条没能验成。")}\n\n${skillCardText(files)}`;
    const permission = await options.ownerScope.authorize(
      {
        runId: trial.runId as never,
        toolCallId: trial.toolCallId,
        capabilityRef: SKILL_WRITE_CAPABILITY_REF,
        arguments: { action: "propose", name: trial.name, title },
        dataClassification: "private",
        executionDeadlineAt: askUntil,
      },
      skillTrialRow(row),
      unfrozen,
      undefined,
      {
        step: `skill:${trial.digest}`,
        ask: { until: askUntil, answerGoesTo: "program" },
        targets: [
          { type: "skill", ref: trial.name },
          { type: SKILL_TRIAL_TARGET, ref: trial.id },
        ],
        display: async () => ({
          displayTitle: title,
          bodyPreview: approvalBodyPreview(body, MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS),
          bodyQuotes: true,
          origin: null,
        }),
      },
    );
    if (permission.decision !== "ASK") throw new Error("SKILL_TRIAL_CARD_REFUSED");
  };
}

const askedTrial = ({ intentSnapshot }: Pick<ApprovalRequest, "intentSnapshot">) =>
  (intentSnapshot as Partial<GovernedActionIntent>).targets?.find(
    ({ type }) => type === SKILL_TRIAL_TARGET,
  )?.ref;

export async function withdrawSkillTrialCards(
  scope: WaitingCardScope,
  trialIds: readonly string[],
): Promise<void> {
  await withdrawApprovals(scope, (approval) => {
    const trial = askedTrial(approval);
    return trial !== undefined && trialIds.includes(trial);
  });
}

export async function skillTrialAnswered(
  approval: Pick<ApprovalRequest, "status" | "intentSnapshot">,
  trials: Pick<ProductionSkillTrials, "approved">,
): Promise<boolean> {
  const { capabilityRef } = approval.intentSnapshot as Partial<GovernedActionIntent>;
  if (approval.status !== "approved" || capabilityRef !== SKILL_WRITE_CAPABILITY_REF) return false;
  const trial = askedTrial(approval);
  return trial === undefined ? false : trials.approved(trial);
}
