import { realpath } from "node:fs/promises";
import {
  type ActionLedgerLocale,
  type ClockPort,
  FILE_DIFF_CONFIGURATION_DEFAULTS,
  type OwnerTimeZoneReader,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProductConfiguration,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  SKILL_TRIALS_CONFIGURATION_DEFAULTS,
  SKILLS_CONFIGURATION_DEFAULTS,
  type ThreadRepositoryPort,
  type ToolActionRegistry,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import type { OwnerScopeAuthorization } from "./owner-scope-authorization.js";
import { ProductionAcceptance } from "./production-acceptance.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import { configuredWorkspaceGrant } from "./production-run-policy.js";
import { ProductionSkillBook } from "./production-skill-book.js";
import { ProductionSkillControl } from "./production-skill-control.js";
import { ProductionSkillImports } from "./production-skill-imports.js";
import { SkillTrialReports, skillTrialAsker } from "./production-skill-trial-reports.js";
import { ProductionSkillTrials, SKILL_TRIAL_KIND } from "./production-skill-trials.js";
import { ProductionSkillWriter, SKILL_WRITE_CAPABILITY_REF } from "./production-skill-writer.js";
import { ProductionSkillTools } from "./production-skills.js";
import { ProductionTrialChecks, TRIAL_CHECK_KIND } from "./production-trial-checks.js";
import type { ProductionTrials } from "./production-trials.js";
import { loadSkillCatalog } from "./skill-catalog.js";
import {
  SKILL_CHOICE_CAPABILITY_REF,
  SKILL_DESCRIPTION_CAPABILITY_REF,
  SKILL_READING_KIND,
  SkillReadingTest,
} from "./skill-reading-test.js";
import {
  SKILL_PLANNING_KIND,
  SKILL_TRIAL_PLAN_CAPABILITY_REF,
  SkillTrialPlanner,
} from "./skill-trial-planner.js";

export interface SkillTrialParts {
  readonly trials: ProductionTrials;
  readonly threadOf: (runId: string) => Promise<string | null | undefined>;
  readonly onKept: (threadId: string) => void;
  readonly timeZone: OwnerTimeZoneReader;
  readonly ownerScope: Pick<OwnerScopeAuthorization, "authorize">;
  readonly registry: ToolActionRegistry;
}

export interface SkillTrialServices {
  readonly trials: ProductionSkillTrials;
  readonly checks: ProductionTrialChecks;
  readonly reports: SkillTrialReports;
  readonly tools: {
    descriptors(runId: string): Promise<readonly RuntimeToolDescriptor[]>;
    run(invocation: RuntimeToolInvocation): Promise<unknown>;
  };
}

export function createSkillTrials(
  input: SkillTrialParts & {
    readonly configuration: ProductConfiguration;
    readonly repository: Pick<
      SqliteProductStateRepository,
      "skillTrials" | "acceptance" | "actionLedger" | "traceStore"
    >;
    readonly book: ProductionSkillBook;
    readonly payloads: PayloadStorePort;
    readonly protector: PayloadProtectorPort;
    readonly clock: ClockPort;
    readonly diagnostic: (event: Readonly<Record<string, string | number>>) => void;
  },
): SkillTrialServices {
  const { configuration, repository, trials, payloads, protector, clock, registry } = input;
  const scope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
  const limits = configuration.runPolicy?.skills?.trials ?? SKILL_TRIALS_CONFIGURATION_DEFAULTS;
  const checks = new ProductionTrialChecks({
    ...scope,
    trials,
    acceptance: new ProductionAcceptance({
      ...scope,
      store: repository.acceptance(),
      payloads,
      protector,
      clock,
    }),
    traces: repository.traceStore(),
    payloads,
    protector,
  });
  const reading = new SkillReadingTest({ ...scope, trials, payloads, protector, clock });
  const planner = new SkillTrialPlanner({
    ...scope,
    trials,
    payloads,
    protector,
    clock,
    skillOf: (id) => skillTrials.files(id),
  });
  const reports = new SkillTrialReports();
  const row = registry.forCapability(SKILL_WRITE_CAPABILITY_REF);
  if (!row) throw new Error("SKILL_WRITE_ROW_MISSING");
  const skillTrials: ProductionSkillTrials = new ProductionSkillTrials({
    ...scope,
    store: repository.skillTrials(),
    trials,
    checks,
    reading,
    planner,
    book: input.book,
    ledger: repository.actionLedger(),
    threadOf: input.threadOf,
    onKept: input.onKept,
    ledgerRow: {
      tool: row.tool,
      capabilityRef: SKILL_WRITE_CAPABILITY_REF,
      detail: (title) => {
        const words = (locale: ActionLedgerLocale) =>
          row.detail({ action: "propose", title }, locale);
        return { zh: words("zh"), en: words("en"), ja: words("ja") };
      },
    },
    payloads,
    protector,
    timeZone: input.timeZone,
    clock,
    limits,
    report: (outcomes) => reports.report(outcomes),
    ask: skillTrialAsker({
      ownerScope: input.ownerScope,
      registry,
      clock,
      askForDays: limits.askForDays,
    }),
    onFailure: (error) =>
      input.diagnostic({
        event: "skill-trial.failed",
        code: error instanceof Error ? error.message : "UNKNOWN",
      }),
  });
  for (const kind of [SKILL_TRIAL_KIND, TRIAL_CHECK_KIND, SKILL_READING_KIND, SKILL_PLANNING_KIND])
    trials.onSettled(kind, () => skillTrials.wake());
  const byCapability = new Map<string, Pick<SkillReadingTest, "run">>([
    [SKILL_CHOICE_CAPABILITY_REF, reading],
    [SKILL_DESCRIPTION_CAPABILITY_REF, reading],
    [SKILL_TRIAL_PLAN_CAPABILITY_REF, planner],
  ]);
  const offers = [checks, reading, planner];
  return {
    trials: skillTrials,
    checks,
    reports,
    tools: {
      descriptors: async (runId) =>
        (await Promise.all(offers.map((offer) => offer.descriptors(runId)))).flat(),
      run: (invocation) => (byCapability.get(invocation.capabilityRef) ?? checks).run(invocation),
    },
  };
}

export interface ProductionSkills {
  readonly book: ProductionSkillBook;
  readonly tools: ProductionSkillTools;
  readonly writer: ProductionSkillWriter;
  readonly control: ProductionSkillControl;
}

export function createProductionSkills(input: {
  readonly configuration: ProductConfiguration;
  readonly repository: Pick<SqliteProductStateRepository, "ownerSkills" | "readScopedState">;
  readonly threads: ThreadRepositoryPort;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly computer: ProductionComputerTools | undefined;
  readonly trials?: Pick<ProductionTrials, "skillIn" | "noteSkillRead">;
  readonly skillTrials?: Pick<ProductionSkillTrials, "open" | "kept" | "shown" | "made">;
  readonly diagnostic: (event: Readonly<Record<string, string | number>>) => void;
}): ProductionSkills {
  const { configuration, computer, clock, payloads, protector, diagnostic } = input;
  const scope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
  const limits = configuration.runPolicy?.skills ?? SKILLS_CONFIGURATION_DEFAULTS;
  const workspaceGrant = configuredWorkspaceGrant(configuration, input.repository, clock);
  const failureCode = (error: unknown) => (error instanceof Error ? error.message : "UNKNOWN");
  const requestDeadline = () =>
    new Date(Date.parse(clock.now()) + configuration.deadlines.workerRequestMs).toISOString();
  const book = new ProductionSkillBook({
    scope,
    store: input.repository.ownerSkills(),
    payloads,
    protector,
    bundled: loadSkillCatalog(),
    indexWindowShare: limits.indexWindowShare,
    onBroken: (name, version, error) =>
      diagnostic({ event: "skill.broken", skill: name, version, code: failureCode(error) }),
  });
  const fileDiff = configuration.runPolicy?.fileDiff ?? FILE_DIFF_CONFIGURATION_DEFAULTS;
  return {
    book,
    tools: new ProductionSkillTools({
      book,
      commandPath: async (directory) => {
        if (!configuration.runPolicy?.coding) return null;
        const real = await realpath(directory);
        return computer?.computerPath ? computer.computerPath(real) : real;
      },
      place: async ({ deadlineAt, ...skill }) => {
        if (!computer?.placeSkill) return null;
        const grant = await workspaceGrant();
        if (!grant) return null;
        return computer.placeSkill({
          ...skill,
          ownerId: configuration.ownerId,
          grant,
          deadlineAt: deadlineAt ?? requestDeadline(),
        });
      },
      now: () => clock.now(),
      ...(input.trials ? { trials: input.trials } : {}),
      onPlaceFailure: (error) =>
        diagnostic({ event: "skill.place-failed", code: failureCode(error) }),
    }),
    writer: new ProductionSkillWriter({
      book,
      threads: input.threads,
      payloads,
      protector,
      clock,
      limits,
      ...(input.skillTrials ? { trials: input.skillTrials } : {}),
      checkScripts: async (files) => {
        try {
          return (
            (await computer?.checkScripts?.({
              ownerId: configuration.ownerId,
              files,
              deadlineAt: requestDeadline(),
            })) ?? []
          );
        } catch (error) {
          diagnostic({ event: "skill.script-check-failed", code: failureCode(error) });
          return [];
        }
      },
    }),
    control: new ProductionSkillControl({
      book,
      clock,
      ...(input.skillTrials ? { trials: input.skillTrials } : {}),
      fileDiff,
      imports: new ProductionSkillImports({
        book,
        payloads,
        protector,
        clock,
        limits,
        fileDiff,
        ...(input.skillTrials ? { trials: input.skillTrials } : {}),
      }),
    }),
  };
}
