import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { VITEST_MIGRATION_BUDGET, validateVitestProjects } from "../../scripts/ci/check-policy.mjs";
import { readJson, repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { migrationHistoriesPerTestFile } from "../../scripts/ci/vitest-migration-budget.mjs";
import configuration from "../../vitest.workspace.ts";

const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const moduleUrl = (file) => pathToFileURL(path.join(repositoryRoot, file)).href;
const literal = (file) => JSON.stringify(moduleUrl(file));
const casesUpTo = (count) => JSON.stringify(Array.from({ length: count }, (_, index) => index + 1));

const everyCaseMigratesFromEmpty = `
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, it } from "vitest";
import { SqliteProductStateRepository } from ${literal("packages/persistence-sqlite/src/index.ts")};

const directories = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function developer() {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-screens-"));
  directories.push(stateRoot);
  return await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
}

it.each(${casesUpTo(migrationHistoriesPerTestFile + 1)})("case %i opens its own product database", async () => {
  const repository = await developer();
  await repository.close();
}, 20_000);
`;

const firstFileOnTheMachine = `
import { mkdtemp } from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { applyMigrations, loadBundledMigrations, openQualifiedDatabase } from ${literal("packages/persistence-sqlite/src/index.ts")};
import { migratedDatabaseTemplate } from ${literal("packages/persistence-sqlite/test/support/migrated-database.ts")};

it("builds the machine's shared template before copying it", async () => {
  vi.stubEnv("TMPDIR", await mkdtemp(path.join(process.cwd(), "machine-")));
  expect(await migratedDatabaseTemplate()).toContain("himawari-sqlite-templates-");
}, 20_000);

it.each(${casesUpTo(migrationHistoriesPerTestFile)})("migrates from empty as often as the budget allows, time %i", async (time) => {
  const database = openQualifiedDatabase(path.join(process.cwd(), \`\${time}.sqlite\`));
  applyMigrations(database, await loadBundledMigrations());
  database.close();
}, 20_000);
`;

const templateMissingUnderTheDefaultLimit = `
import { mkdtemp } from "node:fs/promises";
import path from "node:path";
import { it, vi } from "vitest";
import { copyMigratedDatabase } from ${literal("packages/persistence-sqlite/test/support/migrated-database.ts")};

it("pays for the machine's template inside its own time", async () => {
  vi.stubEnv("TMPDIR", await mkdtemp(path.join(process.cwd(), "machine-")));
  await copyMigratedDatabase(path.join(process.cwd(), "first.sqlite"));
});
it("copies the template that is already there", () => copyMigratedDatabase(path.join(process.cwd(), "second.sqlite")));
`;

const everyCaseCopiesOneTemplate = `
import { expect, it } from "vitest";
import { applyMigrations, loadBundledMigrations } from ${literal("packages/persistence-sqlite/src/index.ts")};
import { databaseBuiltOnce } from ${literal("packages/persistence-sqlite/test/support/database-built-once.ts")};

const openCurrent = databaseBuiltOnce("migration-budget", async ({ database }) => {
  applyMigrations(database, await loadBundledMigrations());
});

it.each([1, 2, 3, 4, 5, 6])("case %i copies the migrated database", async () => {
  const { database } = await openCurrent();
  expect(database.prepare("SELECT count(*) FROM schema_migration_ledger").pluck().get()).toBeGreaterThan(0);
  database.close();
});
`;

const casesThatMigrateFromEmpty = `
import path from "node:path";
import { it } from "vitest";
import { applyMigrations, loadBundledMigrations, openQualifiedDatabase } from ${literal("packages/persistence-sqlite/src/index.ts")};

const migrate = async (name, count) => {
  const database = openQualifiedDatabase(path.join(process.cwd(), \`\${name}.sqlite\`));
  applyMigrations(database, (await loadBundledMigrations()).slice(0, count));
  database.close();
};

it("runs every migration under the default limit", () => migrate("default"));
it("runs every migration with room to spare", () => migrate("roomy"), 60_000);
it("runs a few migrations under the default limit", () => migrate("few", 20));
`;

function runSuite(files) {
  const root = mkdtempSync(path.join(tmpdir(), "vitest-migration-budget-"));
  directories.push(root);
  for (const [name, source] of Object.entries(files)) writeFileSync(path.join(root, name), source);
  const report = path.join(root, "report.json");
  writeFileSync(
    path.join(root, "vitest.config.mjs"),
    `export default ${JSON.stringify({
      server: { fs: { strict: false } },
      test: {
        pool: "forks",
        include: ["*.test.mjs"],
        execArgv: ["--import", moduleUrl("scripts/ci/ts-load-register.mjs")],
        setupFiles: [path.join(repositoryRoot, "scripts/ci/vitest-migration-budget.mjs")],
      },
    })};\n`,
  );
  const run = spawnSync(
    process.execPath,
    [
      path.join(repositoryRoot, "node_modules/vitest/vitest.mjs"),
      "run",
      "--root",
      root,
      "--config",
      path.join(root, "vitest.config.mjs"),
      "--reporter=json",
      `--outputFile.json=${report}`,
    ],
    { cwd: root, encoding: "utf8" },
  );
  const { testResults } = JSON.parse(readFileSync(report, "utf8"));
  return {
    status: run.status,
    suites: Object.fromEntries(
      testResults.map(({ name, status, message, assertionResults }) => [
        path.basename(name),
        {
          status,
          message,
          cases: assertionResults.map((entry) => entry.status),
          failures: assertionResults.flatMap((entry) => entry.failureMessages),
        },
      ]),
    ),
  };
}

describe("[I-261216-2qxj] a test file may not migrate an empty database in every case", () => {
  it("fails the file whose cases each open a fresh product database and passes the ones that copy a template or build the shared one once", () => {
    const { status, suites } = runSuite({
      "fresh.test.mjs": everyCaseMigratesFromEmpty,
      "copied.test.mjs": everyCaseCopiesOneTemplate,
      "template.test.mjs": firstFileOnTheMachine,
    });
    expect(status).toBe(1);
    expect(suites["fresh.test.mjs"].cases).toEqual(
      Array(migrationHistoriesPerTestFile + 1).fill("passed"),
    );
    expect(suites["fresh.test.mjs"].status).toBe("failed");
    expect(suites["fresh.test.mjs"].message).toContain("TEST_MIGRATION_BUDGET_EXCEEDED");
    expect(suites["fresh.test.mjs"].message).toContain("fresh.test.mjs");
    expect(suites["copied.test.mjs"].status).toBe("passed");
    expect(suites["copied.test.mjs"].cases).toHaveLength(6);
    expect(suites["template.test.mjs"].status).toBe("passed");
    expect(suites["template.test.mjs"].cases).toHaveLength(migrationHistoriesPerTestFile + 1);
  }, 60_000);

  it("fails a case that runs the whole history under the 5 second limit even when this machine was fast enough", () => {
    const { suites } = runSuite({ "limits.test.mjs": casesThatMigrateFromEmpty });
    const { cases, failures } = suites["limits.test.mjs"];
    expect(cases).toEqual(["failed", "passed", "passed"]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("TEST_MIGRATION_CASE_LIMIT");
    expect(failures[0]).toContain("runs every migration under the default limit");
  }, 60_000);

  it("[I-261216-2qxj] fails a case that has to build the shared template itself, and builds that template before any case starts", () => {
    const { suites } = runSuite({ "missing.test.mjs": templateMissingUnderTheDefaultLimit });
    const { cases, failures } = suites["missing.test.mjs"];
    expect(cases).toEqual(["failed", "passed"]);
    expect(failures[0]).toContain("TEST_MIGRATION_CASE_LIMIT");
    expect(configuration.test.globalSetup).toContain("scripts/ci/vitest-sqlite-template.ts");
  }, 60_000);

  it("counts migrations in every project whose tests keep the 5 second limit", () => {
    const policy = readJson(path.join(repositoryRoot, "ci/policy.json"));
    const counting = configuration.test.projects.filter(({ test }) =>
      test.setupFiles?.includes(VITEST_MIGRATION_BUDGET),
    );
    expect(counting.map(({ test }) => test.name)).toEqual([
      "unit",
      "contracts",
      "pi-compat",
      "admin-cli",
      "node-services",
      "workspace-scaffolds",
    ]);
    expect(() => validateVitestProjects(policy, configuration)).not.toThrow();
    for (const { test } of counting) {
      const changed = structuredClone(configuration);
      const project = changed.test.projects.find((entry) => entry.test.name === test.name).test;
      project.setupFiles = project.setupFiles.filter((file) => file !== VITEST_MIGRATION_BUDGET);
      expect(() => validateVitestProjects(policy, changed)).toThrow(
        "TEST_MIGRATION_BUDGET_NOT_ENFORCED",
      );
    }
  });
});
