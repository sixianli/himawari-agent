import { defineConfig } from "vitest/config";
import coveragePolicy from "./ci/coverage-policy.json" with { type: "json" };
import policy from "./ci/policy.json" with { type: "json" };
import { testWorkerCount } from "./scripts/ci/test-concurrency.mjs";

const typeStrippingHook = new URL("./scripts/ci/ts-load-register.mjs", import.meta.url).href;
const execArgv = ["--import", typeStrippingHook];
const exitTrace = "scripts/ci/vitest-exit-trace.mjs";
const migrationBudget = "scripts/ci/vitest-migration-budget.mjs";

const toolingEnvironment = {
  ...Object.fromEntries(
    Object.keys(process.env)
      .filter((name) => name.startsWith("GITHUB_"))
      .map((name) => [name, ""]),
  ),
  GITHUB_ACTIONS: "false",
  HIMAWARI_REVIEW_GATEWAY: "",
  HIMAWARI_REVIEW_SELFCHECK_CACHE: "off",
};

export default defineConfig({
  test: {
    allowOnly: false,
    passWithNoTests: false,
    retry: 0,
    globalSetup: ["scripts/ci/vitest-sqlite-worker.mjs"],
    coverage: {
      provider: "v8",
      include: coveragePolicy.include,
      exclude: coveragePolicy.exclude,
      reporter: ["json", "lcov", "text-summary"],
      reportsDirectory: ".ci-output/coverage",
      reportOnFailure: true,
    },
    projects: [
      ...policy.testProjects.map((project) => ({
        test: {
          name: project.id,
          environment: "node",
          execArgv,
          include: project.include,
          exclude: project.exclude,
          fileParallelism: project.fileParallelism,
          retry: 0,
          setupFiles: ["integration", "tooling"].includes(project.id)
            ? [exitTrace]
            : [exitTrace, migrationBudget],
          ...(project.id === "integration"
            ? {
                testTimeout: 30_000,
                chaiConfig: { truncateThreshold: 600 },
                maxWorkers: testWorkerCount(project),
                isolate: true,
                globalSetup: ["test/integration/global-setup.ts"],
                sequence: { groupOrder: 1 },
              }
            : {}),
          ...(project.id === "tooling" ? { env: toolingEnvironment, testTimeout: 30_000 } : {}),
        },
      })),
      ...policy.registeredTests
        .filter(({ kind }) => kind === "qualification")
        .map(({ path, project }) => ({
          test: {
            name: project,
            environment: "node",
            execArgv,
            include: [path],
            fileParallelism: false,
            retry: 0,
          },
        })),
      {
        test: {
          environment: "node",
          execArgv,
          include: ["apps/admin-cli/**/*.unit.test.ts"],
          name: "admin-cli",
          setupFiles: [migrationBudget],
        },
      },
      {
        test: {
          environment: "node",
          execArgv,
          include: [
            "apps/agent-service/**/*.{unit,contract}.test.ts",
            "apps/execution-worker/**/*.{unit,contract}.test.ts",
          ],
          name: "node-services",
          setupFiles: [migrationBudget],
        },
      },
      {
        test: {
          environment: "node",
          execArgv,
          include: ["packages/persistence-sqlite/**/*.unit.test.ts"],
          name: "workspace-scaffolds",
          setupFiles: [migrationBudget],
        },
      },
    ],
  },
});
