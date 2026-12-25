import { realpath } from "node:fs/promises";
import {
  type ClockPort,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProductConfiguration,
  SKILLS_CONFIGURATION_DEFAULTS,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import { configuredWorkspaceGrant } from "./production-run-policy.js";
import { ProductionSkillBook } from "./production-skill-book.js";
import { ProductionSkillControl } from "./production-skill-control.js";
import { ProductionSkillWriter } from "./production-skill-writer.js";
import { ProductionSkillTools } from "./production-skills.js";
import type { ProductionTrials } from "./production-trials.js";
import { loadSkillCatalog } from "./skill-catalog.js";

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
  readonly diagnostic: (event: Readonly<Record<string, string | number>>) => void;
}): ProductionSkills {
  const { configuration, computer, clock, payloads, protector, diagnostic } = input;
  const scope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
  const limits = configuration.runPolicy?.skills ?? SKILLS_CONFIGURATION_DEFAULTS;
  const workspaceGrant = configuredWorkspaceGrant(configuration, input.repository, clock);
  const failureCode = (error: unknown) => (error instanceof Error ? error.message : "UNKNOWN");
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
          deadlineAt:
            deadlineAt ??
            new Date(
              Date.parse(clock.now()) + configuration.deadlines.workerRequestMs,
            ).toISOString(),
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
    }),
    control: new ProductionSkillControl({
      book,
      clock,
      ...(configuration.runPolicy?.fileDiff ? { fileDiff: configuration.runPolicy.fileDiff } : {}),
    }),
  };
}
