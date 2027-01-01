import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import {
  admitNewQualificationTests,
  chromiumInstall,
  evaluateTestHygiene,
  eventMatrixInclude,
  inspectTestSource,
  jobCondition,
  parseTestHygieneBaseline,
  planTestInventory,
  main as policyMain,
  REPORT_AFTER_PUBLISH,
  REPORT_COMMAND,
  REQUIRED_CANCELLED,
  REQUIRED_CONDITION,
  REQUIRED_DRAFT,
  REQUIRED_ENTRY_SCRIPT,
  REQUIRED_GATE_COMMAND,
  REQUIRED_NAME,
  REQUIRED_UNLESS_DRAFT,
  resolvePolicySource,
  resolveTestHygieneBaseline,
  retireDeletedRegisteredTests,
  VITEST_MIGRATION_BUDGET,
  validateHostedRunners,
  validatePolicy,
  validateTestFileSource,
  validateTestHygiene,
  validateTestInventory,
  validateTestPlacement,
  validateVitestProjects,
  validateWorkflow,
  withoutRetiredE2eProject,
} from "../../scripts/ci/check-policy.mjs";
import {
  armRunnerLabel,
  expectedMembers,
  githubExpression,
  hostedRunnerLabels,
  readJson,
  repositoryRoot,
  validateRecord,
} from "../../scripts/ci/contracts.mjs";
import { testWorkerCount } from "../../scripts/ci/test-concurrency.mjs";

const policy = readJson(path.join(repositoryRoot, "ci/policy.json"));
const clone = () => structuredClone(policy);
const withRetiredE2e = (value) => {
  value.testProjects.push({
    id: "e2e",
    include: ["test/e2e/**/*.test.ts"],
    exclude: [],
    fileParallelism: true,
  });
  return value;
};
const checkout = {
  repository: "actions/checkout",
  version: "v4",
  sha: "a".repeat(40),
  license: "MIT",
};
const cacheAction = { repository: "actions/cache", sha: "c".repeat(40) };
const lock = {
  actions: [
    checkout,
    cacheAction,
    {
      repository: "actions/download-artifact",
      sha: "d3f86a106a0bac45b974a628896c90dbdf5c8093",
    },
    {
      repository: "actions/upload-artifact",
      sha: "ea165f8d65b6e75b540449e92b4886f43607fa02",
    },
  ],
};
const fixtures = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

function policyFixtureRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), "himawari-quality-policy-entry-"));
  fixtures.push(root);
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("commit", "--allow-empty", "-qm", "quality policy fixture");
  for (const filename of [
    "ci/policy.json",
    "ci/toolchain-lock.json",
    "ci/quality-policy.json",
    "package.json",
    "package-lock.json",
    ".github/workflows/ci.yml",
  ]) {
    mkdirSync(path.dirname(path.join(root, filename)), { recursive: true });
    copyFileSync(path.join(repositoryRoot, filename), path.join(root, filename));
  }
  return root;
}

it("policy入口在测试发现前拒绝质量工作流漏项", async () => {
  const root = policyFixtureRoot();
  const document = parse(
    readFileSync(path.join(repositoryRoot, ".github/workflows/quality.yml"), "utf8"),
  );
  delete document.jobs.dependencies;
  writeFileSync(path.join(root, ".github/workflows/quality.yml"), stringify(document));
  await expect(policyMain(["--root", root])).rejects.toThrow("CI_QUALITY_WORKFLOW_MISMATCH:jobs");
});

it("[I-91] policy入口拒绝与 package-lock.json 不符的安装脚本审阅记录", async () => {
  const root = policyFixtureRoot();
  const lockPath = path.join(root, "ci/toolchain-lock.json");
  const toolchain = JSON.parse(readFileSync(lockPath, "utf8"));
  toolchain.nativeDependencies[0].version = "0.0.1";
  writeFileSync(lockPath, JSON.stringify(toolchain));
  await expect(policyMain(["--root", root])).rejects.toThrow(
    "Install-script review version differs from package-lock",
  );
});

const reportStep = () => ({ id: "report", if: REPORT_AFTER_PUBLISH, run: REPORT_COMMAND });
const gateStep = () => ({
  if: REQUIRED_UNLESS_DRAFT,
  env: { CI_NEEDS: githubExpression("toJSON(needs)") },
  run: REQUIRED_GATE_COMMAND,
});
const diagnosticSummary = (check) => ({
  if: githubExpression("always() && steps.publish.outcome == 'success'"),
  run: `.ci-output/tools/bin/node scripts/ci/ci-summary.mjs --title "${check.id}/$CI_MATRIX 失败诊断" --from .ci-output/public/diagnostics --failed-logs .ci-output/public/reports`,
});
const requiredEntry = () => ({
  name: "草稿不跑检查也不算红，被取消的运行直接判失败",
  id: "entry",
  env: {
    CI_DRAFT: githubExpression(REQUIRED_DRAFT),
    CI_CANCELLED: githubExpression(REQUIRED_CANCELLED),
  },
  run: REQUIRED_ENTRY_SCRIPT,
});

function workflow() {
  return {
    name: "CI",
    on: {
      pull_request: {
        types: ["opened", "synchronize", "reopened", "ready_for_review"],
      },
      workflow_dispatch: { inputs: { base_sha: { required: true, type: "string" } } },
    },
    permissions: { contents: "read" },
    concurrency: {
      group: [
        "github.workflow",
        "github.event_name",
        "github.event.pull_request.number || github.ref",
        "github.event.pull_request.draft == true && 'draft' || 'ready'",
      ]
        .map(githubExpression)
        .join("-"),
      "cancel-in-progress": githubExpression("github.event_name == 'pull_request'"),
    },
    jobs: Object.fromEntries(
      policy.checks.map((check) => [
        check.id,
        {
          needs: check.needs,
          "runs-on":
            check.members.length > 1 ? githubExpression("matrix.runner") : check.members[0].runner,
          "timeout-minutes": check.timeoutMinutes,
          ...(check.members.length > 1
            ? {
                strategy: {
                  "fail-fast": false,
                  matrix: {
                    include: check.members.every((member) => member.events?.[0] === "pull_request")
                      ? check.members.map(({ key, runner, node }) => ({ key, runner, node }))
                      : eventMatrixInclude(check),
                  },
                },
              }
            : {}),
          ...(check.id === "required"
            ? { name: REQUIRED_NAME, if: REQUIRED_CONDITION }
            : {
                if: githubExpression(jobCondition(policy, check)),
                outputs: Object.fromEntries(
                  check.members.map((member) => [
                    member.key,
                    githubExpression(`steps.report.outputs.${member.key}`),
                  ]),
                ),
              }),
          steps: [
            ...(check.id === "required" ? [requiredEntry()] : []),
            {
              ...(check.id === "required" ? { if: REQUIRED_UNLESS_DRAFT } : {}),
              uses: `actions/checkout@${checkout.sha}`,
              with: { "persist-credentials": false },
            },
            ...(["build", "tests", "tooling"].includes(check.id) ? [{ run: chromiumInstall }] : []),
            {
              ...(check.id === "required" ? { if: REQUIRED_UNLESS_DRAFT } : {}),
              run:
                check.id === "tests"
                  ? '.ci-output/tools/bin/node scripts/ci/run.mjs --check tests --matrix "$CI_MATRIX" --base "$CI_BASE" --tools .ci-output/tools --output .ci-output/check'
                  : "node scripts/ci/run.mjs",
            },
            ...(check.id === "required" ? [gateStep()] : [reportStep(), diagnosticSummary(check)]),
          ],
        },
      ]),
    ),
  };
}

function inventory() {
  return [
    "apps/a/src/a.unit.test.ts",
    "packages/a/src/a.contract.test.ts",
    "test/integration/a.test.ts",
    "packages/runtime-pi/a.compat.test.ts",
    "test/tooling/a.test.mjs",
    ...policy.registeredTests.map((entry) => entry.path),
  ];
}
const testSource = 'import { it } from "vitest"; it("works", () => {});';

function reviewedCoverage() {
  const value = readJson(path.join(repositoryRoot, "ci/coverage-policy.json"));
  value.baseline = {
    sourceSha: "a".repeat(40),
    sourceTreeSha256: "b".repeat(64),
    reportSha256: "c".repeat(64),
    groups: {
      "scripts/ci": Object.fromEntries(
        ["lines", "branches", "functions", "statements"].map((metric) => [
          metric,
          { total: 10, covered: 8, pct: 80 },
        ]),
      ),
    },
  };
  return value;
}

function vitestConfig() {
  return {
    test: {
      allowOnly: false,
      retry: 0,
      projects: [
        ...policy.testProjects.map((project) => ({
          test: {
            name: project.id,
            include: project.include,
            exclude: project.exclude,
            fileParallelism: project.fileParallelism,
            environment: "node",
            retry: 0,
            ...(["integration", "tooling"].includes(project.id)
              ? {}
              : { setupFiles: [VITEST_MIGRATION_BUDGET] }),
            ...(project.id === "integration"
              ? {
                  maxWorkers: testWorkerCount(project),
                  isolate: true,
                  sequence: { groupOrder: 1 },
                }
              : {}),
          },
        })),
        ...policy.registeredTests
          .filter((test) => test.kind === "qualification")
          .map((test) => ({
            test: {
              name: test.project,
              include: [test.path],
              exclude: [],
              fileParallelism: false,
              environment: "node",
              retry: 0,
            },
          })),
      ],
    },
  };
}

function fixtureRepository() {
  const root = mkdtempSync(path.join(os.tmpdir(), "ci-policy-"));
  fixtures.push(root);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "--quiet");
  git("config", "user.name", "CI fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("commit", "--quiet", "--allow-empty", "-m", "fixture");
  mkdirSync(path.join(root, "ci"));
  writeFileSync(path.join(root, "ci/policy.json"), JSON.stringify(policy));
  return { root, git };
}

describe("[ci-new-qualification] accepted policy admits only brand-new qualification tests", () => {
  const added = "test/integration/memory-benchmark/live.test.ts";
  const withoutAdded = () => {
    const value = clone();
    value.registeredTests = value.registeredTests.filter((entry) => entry.path !== added);
    const integration = value.testProjects.find((entry) => entry.id === "integration");
    integration.exclude = integration.exclude.filter((entry) => entry !== added);
    return value;
  };
  const existing = "test/integration/memory-page-and-rules.test.ts";

  it("admits a qualification test whose file is new, so the accepted policy matches Vitest", () => {
    const accepted = withoutAdded();
    expect(() => validateVitestProjects(accepted, vitestConfig())).toThrow(
      "Vitest file selection differs from policy: integration",
    );
    const admitted = admitNewQualificationTests(accepted, policy, [existing]);
    expect(validateVitestProjects(admitted, vitestConfig()).projects).toBe(15);
    expect(accepted.registeredTests.some((entry) => entry.path === added)).toBe(false);
  });

  it("REVERSE: does not admit a registration whose file already exists at the base", () => {
    const accepted = withoutAdded();
    expect(admitNewQualificationTests(accepted, policy, [existing, added])).toBe(accepted);
  });

  it("REVERSE: does not let a proposal exclude an existing integration test by registering it", () => {
    const accepted = withoutAdded();
    const proposed = structuredClone(policy);
    proposed.registeredTests.push({
      path: existing,
      kind: "qualification",
      project: "qualification-hidden",
      reason: "hide an existing test",
      allowedModifiers: ["skip"],
    });
    proposed.testProjects.find((entry) => entry.id === "integration").exclude.push(existing);
    const admitted = admitNewQualificationTests(accepted, proposed, [existing]);
    expect(admitted.registeredTests.some((entry) => entry.path === existing)).toBe(false);
    expect(admitted.testProjects.find((entry) => entry.id === "integration").exclude).not.toContain(
      existing,
    );
  });

  it("REVERSE: does not admit a new registration that is not a qualification test", () => {
    const accepted = withoutAdded();
    const proposed = structuredClone(policy);
    proposed.registeredTests.find((entry) => entry.path === added).kind = "type-check";
    expect(admitNewQualificationTests(accepted, proposed, [existing])).toBe(accepted);
  });

  it("REVERSE: does not admit a new qualification file that integration still runs", () => {
    const accepted = withoutAdded();
    const proposed = structuredClone(policy);
    const integration = proposed.testProjects.find((entry) => entry.id === "integration");
    integration.exclude = integration.exclude.filter((entry) => entry !== added);
    expect(admitNewQualificationTests(accepted, proposed, [existing])).toBe(accepted);
  });
});

describe("[ci-retired-qualification] accepted policy drops only registered tests whose file is deleted", () => {
  const retired = "test/integration/browser-vault.test.ts";
  const withoutRetired = () => {
    const value = clone();
    value.registeredTests = value.registeredTests.filter((entry) => entry.path !== retired);
    const integration = value.testProjects.find((entry) => entry.id === "integration");
    integration.exclude = integration.exclude.filter((entry) => entry !== retired);
    return value;
  };
  const tracked = () =>
    policy.registeredTests.map((entry) => entry.path).filter((entry) => entry !== retired);

  it("drops the registration and its integration exclusion when the file is gone", () => {
    const proposed = withoutRetired();
    const narrowed = retireDeletedRegisteredTests(policy, proposed, tracked());
    expect(narrowed.registeredTests.some((entry) => entry.path === retired)).toBe(false);
    expect(narrowed.testProjects.find((entry) => entry.id === "integration").exclude).not.toContain(
      retired,
    );
    expect(policy.registeredTests.some((entry) => entry.path === retired)).toBe(true);
  });

  it("drops a child fixture that no test starts any more once its file is gone", () => {
    const child = "test/fixtures/sqlite-transaction-child.test.ts";
    const proposed = clone();
    proposed.registeredTests = proposed.registeredTests.filter((entry) => entry.path !== child);
    const present = policy.registeredTests
      .map((entry) => entry.path)
      .filter((entry) => entry !== child);
    const narrowed = retireDeletedRegisteredTests(policy, proposed, present);
    expect(narrowed.registeredTests.some((entry) => entry.path === child)).toBe(false);
    expect(retireDeletedRegisteredTests(policy, proposed, [...present, child])).toBe(policy);
  });

  it("REVERSE: keeps the registration while the file still exists", () => {
    expect(retireDeletedRegisteredTests(policy, withoutRetired(), [...tracked(), retired])).toBe(
      policy,
    );
  });

  it("REVERSE: keeps the registration when the proposal still lists it", () => {
    expect(retireDeletedRegisteredTests(policy, policy, tracked())).toBe(policy);
  });

  it("REVERSE: does not drop a type-check registration", () => {
    const accepted = clone();
    accepted.registeredTests.find((entry) => entry.path === retired).kind = "type-check";
    expect(retireDeletedRegisteredTests(accepted, withoutRetired(), tracked())).toBe(accepted);
  });
});

describe("CI policy contract", () => {
  it("accepts Vitest main and qualification projects only when they agree with policy", () => {
    expect(validateVitestProjects(policy, vitestConfig()).projects).toBe(15);
  });
  it.each([
    [
      "wrong qualification identity",
      (config) => {
        config.test.projects[6].test.name = "scale";
      },
    ],
    [
      "omitted project",
      (config) => {
        config.test.projects.pop();
      },
    ],
    [
      "wrong include",
      (config) => {
        config.test.projects[0].test.include = ["apps/**"];
      },
    ],
    [
      "hidden opt-in inclusion",
      (config) => {
        config.test.projects[2].test.exclude = [];
      },
    ],
    [
      "wrong tooling concurrency",
      (config) => {
        config.test.projects[4].test.fileParallelism = !policy.testProjects[4].fileParallelism;
      },
    ],
    [
      "allow focused tests",
      (config) => {
        config.test.allowOnly = true;
      },
    ],
    [
      "allow project focus",
      (config) => {
        config.test.projects[0].test.allowOnly = true;
      },
    ],
    [
      "global retries",
      (config) => {
        config.test.retry = 1;
      },
    ],
    [
      "project retries",
      (config) => {
        config.test.projects[0].test.retry = 1;
      },
    ],
    [
      "empty project success",
      (config) => {
        config.test.projects[0].test.passWithNoTests = true;
      },
    ],
    [
      "filtered tests",
      (config) => {
        config.test.projects[0].test.testNamePattern = "green";
      },
    ],
  ])("rejects Vitest %s", (_name, mutate) => {
    const config = structuredClone(vitestConfig());
    mutate(config);
    expect(() => validateVitestProjects(policy, config)).toThrow();
  });
  it.each([null, {}])("rejects an accepted unmeasured or malformed coverage policy", (baseline) => {
    const { root, git } = fixtureRepository();
    const coverage = reviewedCoverage();
    coverage.baseline = baseline;
    writeFileSync(path.join(root, "ci/coverage-policy.json"), JSON.stringify(coverage));
    git("add", "ci");
    git("commit", "--quiet", "-m", "broken coverage");
    expect(() => resolvePolicySource({ root })).toThrow();
  });

  it("accepts the repository policy and the workflow written from it", () => {
    expect(validatePolicy(policy)).toBe(policy);
    expect(validateWorkflow(policy, stringify(workflow()), lock)).toEqual({
      jobs: policy.checks.length,
      members: policy.checks.flatMap((check) => check.members).length,
    });
  });
  it.each([
    [
      "unknown property",
      (value) => {
        value.unreviewed = true;
      },
    ],
    [
      "duplicate identity",
      (value) => {
        value.checks[1].id = value.checks[0].id;
      },
    ],
    [
      "missing matrix",
      (value) => {
        value.checks.find((check) => check.id === "tests").members.pop();
      },
    ],
    [
      "duplicate matrix",
      (value) => {
        const check = value.checks.find((check) => check.id === "tests");
        check.members[2] = check.members[1];
      },
    ],
    [
      "unbounded parallel integration",
      (value) => {
        delete value.testProjects.find((project) => project.id === "integration").workerLimits;
      },
    ],
    [
      "broad exclusion",
      (value) => {
        value.testProjects[0].exclude.push("apps/**");
      },
    ],
    [
      "missing project",
      (value) => {
        value.checks.find((check) => check.id === "tests").projects.pop();
      },
    ],
    [
      "an arm machine recorded as x64",
      (value) => {
        value.checks.find((check) => check.id === "static").members[0].runner = armRunnerLabel;
      },
    ],
  ])("rejects %s", (_name, mutate) => {
    const value = clone();
    mutate(value);
    expect(() => validatePolicy(value)).toThrow();
  });
  it.each([
    [
      "fake concurrency tokens",
      (value) => {
        value.concurrency.group =
          "github.workflow-github.event_name-github.event.pull_request.number-github.run_id";
      },
    ],
    [
      "edited events rerunning CI",
      (value) => {
        value.on.pull_request.types.push("edited");
      },
    ],
    [
      "draft and ready runs sharing one concurrency group",
      (value) => {
        value.concurrency.group = value.concurrency.group.replace(
          /-\$\{\{ github\.event\.pull_request\.draft[^}]*\}\}$/,
          "",
        );
      },
    ],
    [
      "concurrency with an extra segment",
      (value) => {
        value.concurrency.group += "-x";
      },
    ],
    [
      "missing job",
      (value) => {
        delete value.jobs.static;
      },
    ],
    [
      "unknown job",
      (value) => {
        value.jobs.extra = value.jobs.static;
      },
    ],
    [
      "wrong DAG",
      (value) => {
        value.jobs.tests.needs = ["static"];
      },
    ],
    [
      "matrix omission",
      (value) => {
        value.jobs.tests.strategy.matrix.include = policy.checks
          .find((check) => check.id === "tests")
          .members.slice(1);
      },
    ],
    [
      "matrix expression",
      (value) => {
        value.jobs.tests.strategy.matrix = githubExpression(
          "fromJSON(needs.static.outputs.matrix)",
        );
      },
    ],
    [
      "工具测试少开一份",
      (value) => {
        value.jobs.tooling.strategy.matrix.include.pop();
      },
    ],
    [
      "工具测试的一份换了机器",
      (value) => {
        value.jobs.tooling.strategy.matrix.include[1].runner = "ubuntu-24.04";
      },
    ],
    [
      "matrix early stop",
      (value) => {
        value.jobs.tests.strategy["fail-fast"] = true;
      },
    ],
    [
      "required skip",
      (value) => {
        value.jobs.required.if = "success()";
      },
    ],
    [
      "other condition on tests",
      (value) => {
        value.jobs.tests.if = githubExpression("!github.event.pull_request.draft");
      },
    ],
    [
      "missing draft condition on static",
      (value) => {
        delete value.jobs.static.if;
      },
    ],
    [
      "other condition on security",
      (value) => {
        value.jobs.security.if = githubExpression("always()");
      },
    ],
    [
      "required that still waits for a machine after a newer push cancelled the round",
      (value) => {
        value.jobs.required.if = githubExpression("always()");
      },
    ],
    [
      "required that takes a machine on a draft round just to fail",
      (value) => {
        value.jobs.required.if = githubExpression("!cancelled()");
      },
    ],
    [
      "required named by an expression, which GitHub leaves unread on a skipped draft round",
      (value) => {
        value.jobs.required.name = githubExpression(
          "github.event.pull_request.draft == true && 'ci/draft' || 'ci/required'",
        );
      },
    ],
    [
      "required without the entry check",
      (value) => {
        value.jobs.required.steps.shift();
      },
    ],
    [
      "required entry check after checkout",
      (value) => {
        const [entry, checkoutStep] = value.jobs.required.steps;
        value.jobs.required.steps.splice(0, 2, checkoutStep, entry);
      },
    ],
    [
      "required entry check ignoring cancelled upstream",
      (value) => {
        value.jobs.required.steps[0].env.CI_CANCELLED = githubExpression("false");
      },
    ],
    [
      "required entry check that passes a round it cannot recognise",
      (value) => {
        value.jobs.required.steps[0].run = REQUIRED_ENTRY_SCRIPT.replace("exit 1; fi", "fi");
      },
    ],
    [
      "required running a step after a failed entry check",
      (value) => {
        value.jobs.required.steps.push({ if: "always()", run: "echo late" });
      },
    ],
    [
      "required checking out on a draft round",
      (value) => {
        delete value.jobs.required.steps[1].if;
      },
    ],
    [
      "required judging results after a failed entry check",
      (value) => {
        value.jobs.required.steps.find((step) => step.run === REQUIRED_GATE_COMMAND).if =
          "always()";
      },
    ],
    [
      "missing draft condition on tests",
      (value) => {
        delete value.jobs.tests.if;
      },
    ],
    [
      "path filtering",
      (value) => {
        value.on.pull_request.paths = ["apps/**"];
      },
    ],
    [
      "write token",
      (value) => {
        value.permissions.contents = "write";
      },
    ],
    [
      "ID token",
      (value) => {
        value.jobs.static.permissions = { "id-token": "write" };
      },
    ],
    [
      "artifact write on a check job",
      (value) => {
        value.jobs.static.permissions = { contents: "read", actions: "write" };
      },
    ],
    [
      "artifact write on the gate job",
      (value) => {
        value.jobs.required.permissions = {
          contents: "read",
          actions: "write",
        };
      },
    ],
    [
      "floating action",
      (value) => {
        value.jobs.static.steps[0].uses = "actions/checkout@v4";
      },
    ],
    [
      "unlocked SHA",
      (value) => {
        value.jobs.static.steps[0].uses = `actions/checkout@${"b".repeat(40)}`;
      },
    ],
    [
      "credential persistence",
      (value) => {
        value.jobs.static.steps[0].with["persist-credentials"] = true;
      },
    ],
    [
      "shell interpolation",
      (value) => {
        value.jobs.static.steps[1].run = `echo ${githubExpression("github.event.pull_request.title")}`;
      },
    ],
    [
      "hidden command failure",
      (value) => {
        value.jobs.static.steps[1]["continue-on-error"] = true;
      },
    ],
    [
      "production secret",
      (value) => {
        value.jobs.static.env = {
          TOKEN: githubExpression("secrets.PRODUCTION"),
        };
      },
    ],
  ])("rejects workflow %s", (_name, mutate) => {
    const value = workflow();
    mutate(value);
    expect(() => validateWorkflow(policy, stringify(value), lock)).toThrow();
  });
  const formerArtifactActions = [
    "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
    "actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093",
  ];
  it.each(
    ["static", "tests", "tooling", "required"].flatMap((id) =>
      formerArtifactActions.map((uses) => [id, uses]),
    ),
  )("[I-95] rejects a GitHub artifact step in %s: %s", (id, uses) => {
    const value = workflow();
    value.jobs[id].steps.push({
      uses,
      with: { name: "x", path: ".ci-output/gate/" },
    });
    expect(() => validateWorkflow(policy, stringify(value), lock)).toThrow(
      `GitHub artifacts are not used; reports travel as job outputs and diagnostics go to the job summary: ${id}`,
    );
  });
  it("rejects artifact steps even when the actions are locked, and the repository no longer locks them", () => {
    const repositoryLock = readJson(path.join(repositoryRoot, "ci/toolchain-lock.json"));
    expect(repositoryLock.actions.filter((entry) => entry.repository.includes("artifact"))).toEqual(
      [],
    );
  });
  it.each(["missing", "different output"])(
    "rejects a gate job that does not print its gate into the log: %s",
    (change) => {
      const value = workflow();
      const steps = value.jobs.required.steps;
      const index = steps.findIndex((step) => step.run === REQUIRED_GATE_COMMAND);
      if (change === "missing") steps.splice(index, 1);
      if (change === "different output")
        steps[index].run = steps[index].run.replace(".ci-output/gate", ".ci-output/other");
      expect(() => validateWorkflow(policy, stringify(value), lock)).toThrow(
        "Required must print its gate into the ci/required log, where main reads it",
      );
    },
  );
  it.each([
    "missing",
    "duplicated",
    "only on success",
    "wrong folder",
    "wrong title",
    "no failed logs",
    "wrong failed logs folder",
  ])("rejects a check job whose diagnostics do not reach the job summary: %s", (change) => {
    const value = workflow();
    const steps = value.jobs.static.steps;
    const index = steps.findIndex((step) => step.run?.includes("ci-summary.mjs"));
    if (change === "missing") steps.splice(index, 1);
    if (change === "duplicated") steps.push({ ...steps[index] });
    if (change === "only on success") delete steps[index].if;
    if (change === "wrong folder")
      steps[index].run = steps[index].run.replace("public/diagnostics", "check");
    if (change === "wrong title") steps[index].run = steps[index].run.replace("static/", "x/");
    if (change === "no failed logs")
      steps[index].run = steps[index].run.replace(" --failed-logs .ci-output/public/reports", "");
    if (change === "wrong failed logs folder")
      steps[index].run = steps[index].run.replace("public/reports", "public/other");
    expect(() => validateWorkflow(policy, stringify(value), lock)).toThrow(
      "Job must write its diagnostics into the job summary exactly once: static",
    );
  });
  it("accepts read-only permissions on the gate job", () => {
    const value = workflow();
    value.jobs.required.permissions = { contents: "read", actions: "read" };
    expect(() => validateWorkflow(policy, stringify(value), lock)).not.toThrow();
  });
  it.each(["build", "tests", "tooling"])(
    "rejects a %s job that runs browser tests without installing Chromium",
    (id) => {
      const value = workflow();
      value.jobs[id].steps = value.jobs[id].steps.filter((step) => step.run !== chromiumInstall);
      expect(() => validateWorkflow(policy, stringify(value), lock)).toThrow(
        `without installing Chromium: ${id}`,
      );
    },
  );
  it.each([
    ["after the checks", (steps, index) => steps.push(...steps.splice(index, 1))],
    ["with a condition", (steps, index) => Object.assign(steps[index], { if: "false" })],
    [
      "without a check step",
      (steps) =>
        steps.splice(
          steps.findIndex((step) => step.run?.includes("scripts/ci/run.mjs")),
          1,
        ),
    ],
  ])("rejects a tooling Chromium install %s", (_name, change) => {
    const value = workflow();
    const steps = value.jobs.tooling.steps;
    change(
      steps,
      steps.findIndex((step) => step.run === chromiumInstall),
    );
    expect(() => validateWorkflow(policy, stringify(value), lock)).toThrow(
      "Chromium must install unconditionally before the checks run: tooling",
    );
  });
  it("accepts a Chromium install that states it may not fail", () => {
    const value = workflow();
    const steps = value.jobs.tooling.steps;
    steps.find((step) => step.run === chromiumInstall)["continue-on-error"] = false;
    expect(() => validateWorkflow(policy, stringify(value), lock)).not.toThrow();
  });
  it.each([
    "waits for a build from another job",
    "conditional runner",
    "duplicate runner",
    "direct baseline write",
  ])("rejects a tests job that does not run the shared runner exactly once: %s", (change) => {
    const value = workflow();
    const steps = value.jobs.tests.steps;
    const runner = steps.find((step) => step.run?.includes("scripts/ci/run.mjs"));
    if (change === "waits for a build from another job")
      runner.run += " --artifact .ci-output/input/runtime.tar.gz";
    if (change === "conditional runner") runner.if = "false";
    if (change === "duplicate runner") steps.push({ ...runner });
    if (change === "direct baseline write")
      runner.run =
        "node scripts/ci/check-coverage.mjs --mode measure --baseline-output ci/coverage-policy.json";
    expect(() => validateWorkflow(policy, stringify(value), lock)).toThrow(
      "Tests must use the shared runner",
    );
  });
  it.each([
    "import { test } from 'vitest'; const { only } = test; test('normal', () => {}); only('focused', () => {});",
    "import { test } from 'vitest'; const { only: focus } = test; focus('focused', () => {});",
    "import * as v from 'vitest'; const { test: check } = v; const { skip: omit } = check; omit('skipped', () => {});",
  ])("rejects destructured focused or skipped aliases", (source) => {
    expect(inspectTestSource(source, "a.test.ts").modifiers.length).toBeGreaterThan(0);
    expect(() => validateTestInventory(policy, inventory(), () => source)).toThrow();
  });
  it("keeps ordinary destructured parameterized tests and namespace assertions valid", () => {
    const source =
      "import * as v from 'vitest'; const { test: check } = v; const { each } = check; each([1])('normal', () => { v.expect(1).toBe(1); });";
    expect(inspectTestSource(source, "a.test.ts").modifiers).toEqual([]);
    expect(inspectTestSource(source, "a.test.ts").declarations).toBe(1);
  });

  it("counts a test that ends with its own time limit, so a file of such tests is not refused as empty", () => {
    const source = `it("a", async () => { expect(1).toBe(1); }, 30_000); it.each([1])("b %i", function () { expect(1).toBe(1); }, 30_000);`;
    expect(inspectTestSource(source, "a.test.ts").declarations).toBe(2);
    expect(inspectTestSource(`describe("a", () => {}, 30_000);`, "a.test.ts").emptySuites).toEqual([
      1,
    ]);
    expect(inspectTestSource(`it("a", { timeout: 30_000 });`, "a.test.ts").declarations).toBe(0);
  });
  it("resolves lexical bindings so local report objects do not become Vitest globals", () => {
    const source =
      "import { it, test } from 'vitest'; it('report', () => { const test = { artifacts: [{}], only: 'metadata' }; inspect(test.artifacts[0], test.only); });";
    for (const filename of ["a.test.ts", "a.test.mjs"]) {
      expect(inspectTestSource(source, filename).modifiers).toEqual([]);
      expect(inspectTestSource(source, filename).declarations).toBe(1);
    }
  });
  it("tracks assigned Vitest aliases in their lexical scope", () => {
    const source =
      "import { test as declare } from 'vitest'; let focused; focused = declare; focused.only('bad', () => {});";
    expect(
      inspectTestSource(source, "a.test.mjs").modifiers.map((entry) => entry.modifier),
    ).toContain("only");
  });
  it("rejects empty suites through an import alias", () => {
    expect(
      inspectTestSource(
        "import { describe as group } from 'vitest'; group('empty', () => {});",
        "a.test.ts",
      ).emptySuites,
    ).toHaveLength(1);
  });
  it("rejects duplicate YAML keys before object parsing", () => {
    expect(() => validateWorkflow(policy, "on: {}\non: {}\n", lock)).toThrow(
      "Invalid workflow YAML",
    );
  });
  it("accepts full test ownership including exact qualification and type fixtures", () => {
    expect(validateTestInventory(policy, inventory(), () => testSource).projects).toEqual({
      unit: 1,
      contracts: 1,
      integration: 1,
      "pi-compat": 1,
      tooling: 1,
    });
  });
  it.each([
    ["unowned", (files) => [...files, "test/unowned.test.ts"]],
    ["empty project", (files) => files.filter((file) => !file.startsWith("apps/"))],
    [
      "stale fixture",
      (files) => files.filter((file) => !file.includes("sqlite-transaction-child")),
    ],
  ])("rejects %s test inventory", (_name, mutate) => {
    expect(() => validateTestInventory(policy, mutate(inventory()), () => testSource)).toThrow();
  });
  it("rejects duplicate test ownership", () => {
    const value = clone();
    value.testProjects[1].include.push("apps/**/*.unit.test.ts");
    expect(() => validateTestInventory(value, inventory(), () => testSource)).toThrow(
      "exactly one owner",
    );
  });
  it("does not treat comments, strings, and unrelated .only methods as test declarations", () => {
    const source = `${testSource}\n// test.only('bad', () => {})\nconst fixture = "describe.skip('text')"; const object = { only() {} }; object.only();`;
    expect(inspectTestSource(source, "a.test.ts").modifiers).toEqual([]);
  });
  it.each(["only", "skip", "todo", "skipIf", "runIf"])(
    "finds actual %s modifiers, including Vitest aliases and computed properties",
    (modifier) => {
      const source = `import { test as check } from 'vitest'; check['${modifier}']('case', () => {});`;
      expect(
        inspectTestSource(source, "a.test.ts").modifiers.map((item) => item.modifier),
      ).toContain(modifier);
      expect(() => validateTestInventory(policy, inventory(), () => source)).toThrow();
    },
  );
  it("allows an explicitly registered opt-in modifier and refuses focused qualification tests", () => {
    const readSource = (file) =>
      file.endsWith("scale-qualification.test.ts")
        ? `import { describe } from 'vitest'; const suite = true ? describe : describe.skip; suite('case', () => { it('works', () => {}); });`
        : testSource;
    expect(() => validateTestInventory(policy, inventory(), readSource)).not.toThrow();
    expect(() =>
      validateTestInventory(policy, inventory(), (file) =>
        file.endsWith("scale-qualification.test.ts")
          ? "describe.only('focused', () => { it('works', () => {}); });"
          : testSource,
      ),
    ).toThrow("only");
  });
  it("rejects a file with no test declarations or an empty suite", () => {
    expect(() =>
      validateTestInventory(policy, inventory(), () => "export const data = 'test.only';"),
    ).toThrow("No executable");
    expect(() =>
      validateTestInventory(policy, inventory(), () => "describe('empty', () => {});"),
    ).toThrow("Empty suite");
  });
  it("initializes only when git proves both accepted policy files are absent", () => {
    const { root } = fixtureRepository();
    const selected = resolvePolicySource({ root });
    expect(selected.initialization).toBe(true);
    expect(selected.coverage).toBeNull();
  });
  it.each(["ci/policy.json", "ci/coverage-policy.json"])(
    "fails closed when only %s exists at base",
    (filename) => {
      const { root, git } = fixtureRepository();
      if (filename.includes("coverage")) writeFileSync(path.join(root, filename), "{}");
      git("add", filename);
      git("commit", "--quiet", "-m", "partial");
      expect(() => resolvePolicySource({ root })).toThrow("Damaged accepted policy");
    },
  );
  it("reads reviewed policy from base and rejects invalid base refs", () => {
    const { root, git } = fixtureRepository();
    writeFileSync(path.join(root, "ci/coverage-policy.json"), JSON.stringify(reviewedCoverage()));
    git("add", "ci");
    git("commit", "--quiet", "-m", "accepted");
    const proposed = clone();
    proposed.retentionDays.reports = 2;
    writeFileSync(path.join(root, "ci/policy.json"), JSON.stringify(proposed));
    writeFileSync(path.join(root, "ci/coverage-policy.json"), JSON.stringify({ baseline: 0 }));
    const selected = resolvePolicySource({ root });
    expect(selected.initialization).toBe(false);
    expect(selected.policy.retentionDays.reports).toBe(1);
    expect(selected.coverage.baseline.groups["scripts/ci"].lines.pct).toBe(80);
    expect(() => resolvePolicySource({ root, base: "--help" })).toThrow();
    expect(() => resolvePolicySource({ root, base: "f".repeat(40) })).toThrow();
  });
  it("[ADR-0287] 试跑工作流已删除，ci.yml 里没有它的痕迹", () => {
    const read = (name) =>
      readFileSync(path.join(repositoryRoot, ".github/workflows", name), "utf8");
    expect(existsSync(path.join(repositoryRoot, ".github/workflows/ci-arm-trial.yml"))).toBe(false);
    expect(read("ci.yml")).not.toContain("ci-arm-trial");
  });
  it.each(["test", "node-floor"])("工作流里多出 %s 作业就被拒", (id) => {
    const value = workflow();
    value.jobs[id] = structuredClone(value.jobs.security);
    expect(() => validateWorkflow(policy, stringify(value), lock)).toThrow();
  });
  it("基准上还带着已删空的 e2e 项目时按去掉它的策略检查，提案里再写它就被拒", () => {
    expect(withoutRetiredE2eProject(policy)).toBe(policy);
    const { root, git } = fixtureRepository();
    writeFileSync(path.join(root, "ci/policy.json"), JSON.stringify(withRetiredE2e(clone())));
    writeFileSync(path.join(root, "ci/coverage-policy.json"), JSON.stringify(reviewedCoverage()));
    git("add", "ci");
    git("commit", "--quiet", "-m", "accepted");
    writeFileSync(path.join(root, "ci/policy.json"), JSON.stringify(clone()));
    const ids = resolvePolicySource({ root }).policy.testProjects.map(({ id }) => id);
    expect(ids).toEqual(policy.testProjects.map(({ id }) => id));
    expect(ids).not.toContain("e2e");
    expect(() => validatePolicy(withRetiredE2e(clone()))).toThrow(
      "Policy must declare exactly these test projects",
    );
  });
  it.each(["contracts", "pi-compat"])("tests 作业缺 %s 就被拒", (project) => {
    const value = clone();
    const tests = value.checks.find((check) => check.id === "tests");
    tests.projects = tests.projects.filter((id) => id !== project);
    expect(() => validatePolicy(value)).toThrow();
  });
  it("[HR-11] 工作流里留下一处 hermes-home 就被拒", () => {
    const value = workflow();
    value.jobs.tests.strategy.matrix.include = value.jobs.tests.strategy.matrix.include.replace(
      '"runner":"ubuntu-24.04"',
      '"runner":"hermes-home"',
    );
    expect(() => validateWorkflow(policy, stringify(value), lock)).toThrow();
    expect(() => validateHostedRunners({ "ci.yml": stringify(value) })).toThrow(
      "HOSTED_RUNNER_REQUIRED ci.yml/tests",
    );
    for (const file of [
      ".github/workflows/ci.yml",
      ".github/workflows/quality.yml",
      ".github/actionlint.yaml",
    ])
      expect(readFileSync(path.join(repositoryRoot, file), "utf8")).not.toContain("hermes-home");
  });
  it("保留其他已接受的 integration 预算并让政策检查照常报漂移", async () => {
    const { root, git } = fixtureRepository();
    const accepted = clone();
    accepted.testProjects.find((entry) => entry.id === "integration").workerLimits = {
      maximum: 3,
      cpusPerWorker: 1024,
      memoryMiBPerWorker: 2048,
    };
    writeFileSync(path.join(root, "ci/policy.json"), JSON.stringify(accepted));
    writeFileSync(path.join(root, "ci/coverage-policy.json"), JSON.stringify(reviewedCoverage()));
    git("add", "ci");
    git("commit", "--quiet", "-m", "accepted unrelated integration budget");
    const selected = resolvePolicySource({ root });
    expect(
      selected.policy.testProjects.find((entry) => entry.id === "integration").workerLimits,
    ).toEqual({ maximum: 3, cpusPerWorker: 1024, memoryMiBPerWorker: 2048 });
    const configuration = await import("../../vitest.workspace.ts");
    const integration = configuration.default.test.projects.find(
      (project) => project.test.name === "integration",
    );
    expect(integration.test.maxWorkers).toBeGreaterThan(1);
    expect(() => validateVitestProjects(selected.policy, configuration.default)).toThrow(
      "Vitest integration worker count differs from policy",
    );
  });
  it.each([
    "missing report",
    "second report",
    "renamed id",
    "conditional report",
    "other key",
    "missing output",
    "extra output",
    "wrong output",
  ])("拒绝作业不把结果交给汇总作业：%s", (fault) => {
    const value = workflow();
    const job = value.jobs.tests;
    const report = job.steps.find((entry) => entry.id === "report");
    if (fault === "missing report") job.steps.splice(job.steps.indexOf(report), 1);
    if (fault === "second report") job.steps.push({ ...report, id: "again" });
    if (fault === "renamed id") report.id = "other";
    if (fault === "conditional report") report.if = "success()";
    if (fault === "other key") report.run = report.run.replace("$CI_MATRIX", "others");
    if (fault === "missing output") delete job.outputs.others;
    if (fault === "extra output") job.outputs.archive = "x";
    if (fault === "wrong output")
      job.outputs["integration-2"] = githubExpression("steps.other.outputs.integration-2");
    expect(() => validateWorkflow(policy, stringify(value), lock)).toThrow(
      /as a job output exactly once|one result per matrix member/u,
    );
  });
  it("keeps result schemas closed", () => {
    expect(() => validateRecord("Context", { surprise: true })).toThrow();
  });
  it("rejects tests inside production coverage before collecting coverage", () => {
    const coverage = readJson(path.join(repositoryRoot, "ci/coverage-policy.json"));
    expect(() =>
      validateTestPlacement(["apps/agent-service/src/service-main.unit.test.ts"], coverage),
    ).toThrow("Test file overlaps production coverage");
    expect(() =>
      validateTestPlacement(
        [
          "apps/agent-service/src/service-main.ts",
          "apps/agent-service/test/service-main.unit.test.ts",
          "packages/runtime-pi/test/example.compat.test.ts",
        ],
        coverage,
      ),
    ).not.toThrow();
  });
  const repositoryFiles = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: repositoryRoot, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
  const repositoryInventory = planTestInventory(policy, [...new Set(repositoryFiles)]);
  it("assigns every current repository test to exactly one project or registration", () => {
    expect(repositoryInventory.files).toBeGreaterThan(100);
    expect(repositoryInventory.entries).toHaveLength(repositoryInventory.files);
  });
  it.each(repositoryInventory.entries)(
    "validates executable test source: $filename",
    ({ filename, registration }) => {
      expect(() =>
        validateTestFileSource(
          readFileSync(path.join(repositoryRoot, filename), "utf8"),
          filename,
          registration,
        ),
      ).not.toThrow();
    },
  );
});

describe("[ADR-0373] 每套服务器测试只跑一次，所有作业同时开跑", () => {
  const check = (value, id) => value.checks.find((entry) => entry.id === id);
  const integration = (value) =>
    check(value, "tests").members.filter((member) => member.key.startsWith("integration-"));
  const running = (event) => expectedMembers(policy, event).map(({ id }) => id);
  const queueOnly = integration(policy).map(({ key }) => `tests/${key}`);

  it("PR 推送跑静态检查、编译、安全、工具测试和单元测试；合并队列候选跑集成测试，外加两个 PR 合在一起才会坏的静态检查和单元测试", () => {
    expect(running("pull_request").sort()).toEqual([
      "build/linux-x64",
      "security/default",
      "static/default",
      "tests/others",
      "tooling/tooling-1",
      "tooling/tooling-2",
    ]);
    expect(running("workflow_dispatch").sort()).toEqual(
      [...queueOnly, "static/default", "tests/others"].sort(),
    );
  });

  it("仓库里的 ci.yml 让 build 作业跑 static 略过的撤回测试，两边不会都不跑", () => {
    const text = readFileSync(path.join(repositoryRoot, ".github/workflows/ci.yml"), "utf8");
    const running = Object.entries(parse(text).jobs)
      .filter(([, { steps }]) =>
        steps.some(({ run }) => /run\.mjs --check .* --core-change-tests run$/u.test(run ?? "")),
      )
      .map(([id]) => id);
    expect(running).toEqual(["build"]);
  });

  it("仓库里的 ci.yml 照策略写：PR 上不起集成测试，候选上起齐每一片", () => {
    const text = readFileSync(path.join(repositoryRoot, ".github/workflows/ci.yml"), "utf8");
    const realLock = readJson(path.join(repositoryRoot, "ci/toolchain-lock.json"));
    validateWorkflow(policy, text, realLock);
    const jobs = parse(text).jobs;
    const [pullRequest, candidate] = [
      ...jobs.tests.strategy.matrix.include.matchAll(/'(\[[^']*\])'/gu),
    ].map((match) => JSON.parse(match[1]).map((entry) => entry.key));
    expect(pullRequest).toEqual(["others"]);
    expect(candidate.sort()).toEqual(
      [...integration(policy).map(({ key }) => key), "others"].sort(),
    );
    for (const [id, job] of Object.entries(jobs))
      expect(job.needs ?? [], id).toEqual(
        id === "required" ? Object.keys(jobs).filter((other) => other !== "required") : [],
      );
  });

  it.each([
    [
      "工具测试先等静态检查",
      (value) => check(value, "tooling").needs.push("static"),
      "CHECKS_START_AT_ONCE tooling",
    ],
    [
      "汇总作业漏等一项",
      (value) => check(value, "required").needs.pop(),
      "CHECKS_START_AT_ONCE required",
    ],
    [
      "一片集成测试也在 PR 上跑",
      (value) => {
        integration(value)[0].events = ["pull_request", "workflow_dispatch"];
      },
      "TEST_PROJECT_RUNS_ON_THE_WRONG_EVENT integration",
    ],
    [
      "集成测试没写在哪跑",
      (value) => {
        for (const member of integration(value)) delete member.events;
      },
      "TEST_PROJECT_RUNS_ON_THE_WRONG_EVENT integration",
    ],
    [
      "候选不跑单元测试",
      (value) => {
        check(value, "tests").members.find(({ key }) => key === "others").events = ["pull_request"];
      },
      "Test project must run exactly once on workflow_dispatch: unit",
    ],
    [
      "候选把工具测试又跑一遍",
      (value) => {
        for (const member of check(value, "tooling").members) delete member.events;
      },
      "TEST_PROJECT_RUNS_ON_THE_WRONG_EVENT tooling",
    ],
    [
      "少一片",
      (value) => {
        check(value, "tests").members.splice(
          check(value, "tests").members.indexOf(integration(value)[1]),
          1,
        );
      },
      "Test project must run exactly once on workflow_dispatch: integration",
    ],
    [
      "两片编号一样",
      (value) => {
        integration(value)[1].shard.index = 1;
      },
      "Test project must run exactly once on workflow_dispatch: integration",
    ],
    [
      "总片数和实际不符",
      (value) => {
        for (const member of integration(value)) member.shard.count += 1;
      },
      "Test project must run exactly once on workflow_dispatch: integration",
    ],
    [
      "一片带两个项目",
      (value) => integration(value)[0].projects.push("unit"),
      "Sharded member must run exactly one project: tests/integration-1",
    ],
    [
      "一个项目没人跑",
      (value) => {
        const others = check(value, "tests").members.find(({ key }) => key === "others");
        others.projects = others.projects.filter((id) => id !== "pi-compat");
      },
      "Test project must run exactly once on pull_request: pi-compat",
    ],
    [
      "成员跑作业以外的项目",
      (value) =>
        check(value, "tests")
          .members.find(({ key }) => key === "others")
          .projects.push("tooling"),
      "Member runs a project outside its check: tests/others",
    ],
    [
      "候选不跑静态检查",
      (value) => {
        check(value, "static").members[0].events = ["pull_request"];
      },
      "static must also run on workflow_dispatch",
    ],
    [
      "静态检查 PR 上不跑",
      (value) => {
        check(value, "static").members[0].events = ["workflow_dispatch"];
      },
      "Every check runs on pull requests before the queue: static",
    ],
    [
      "汇总只在 PR 上报",
      (value) => {
        check(value, "required").members[0].events = ["pull_request"];
      },
      "required must also run on workflow_dispatch",
    ],
  ])("反向：%s时策略被拒", (_name, mutate, message) => {
    const value = clone();
    mutate(value);
    expect(() => validatePolicy(value)).toThrow(message);
  });

  it.each([
    [
      "工具测试在候选上白起一次",
      (value) => {
        value.jobs.tooling.if = value.jobs.tests.if;
      },
      "Every check job must skip draft pull requests and the events none of its members runs on, and nothing else: tooling",
    ],
    [
      "候选不起测试作业",
      (value) => {
        value.jobs.tests.if = value.jobs.tooling.if;
      },
      "Every check job must skip draft pull requests and the events none of its members runs on, and nothing else: tests",
    ],
    [
      "矩阵按事件挑反了",
      (value) => {
        const matrix = value.jobs.tests.strategy.matrix;
        matrix.include = matrix.include.replace("== 'pull_request'", "!= 'pull_request'");
      },
      "INTEGRATION_RUNS_IN_QUEUE_CANDIDATES_ONLY tests",
    ],
    [
      "测试作业先等编译",
      (value) => {
        value.jobs.tests.needs = ["build"];
      },
      "Incorrect workflow DAG: tests",
    ],
    [
      "编译结果放进会被清掉的缓存",
      (value) =>
        value.jobs.build.steps.push({
          uses: `actions/cache/save@${cacheAction.sha}`,
          with: { path: "x", key: "x" },
        }),
      "REPORTS_NEVER_TRAVEL_THROUGH_THE_CACHE",
    ],
  ])("反向：%s时工作流被拒", (_name, mutate, message) => {
    const value = workflow();
    mutate(value);
    expect(() => validateWorkflow(policy, stringify(value), lock)).toThrow(message);
  });

  it("作业怎么拆以当前分支为准，测试清单仍以基准为准", () => {
    const { root, git } = fixtureRepository();
    const accepted = clone();
    check(accepted, "tests").members = check(accepted, "tests").members.filter(
      ({ key }) => key === "others",
    );
    accepted.events.push("push");
    writeFileSync(path.join(root, "ci/policy.json"), JSON.stringify(accepted));
    writeFileSync(path.join(root, "ci/coverage-policy.json"), JSON.stringify(reviewedCoverage()));
    git("add", "ci");
    git("commit", "--quiet", "-m", "accepted another job layout");
    const proposed = clone();
    proposed.testProjects.find(({ id }) => id === "integration").include = ["hidden/**"];
    writeFileSync(path.join(root, "ci/policy.json"), JSON.stringify(proposed));
    expect(resolvePolicySource({ root }).policy).toEqual(policy);
  });

  it("反向：当前分支把集成测试拆漏了，基准再完整也被拒", () => {
    const { root, git } = fixtureRepository();
    writeFileSync(path.join(root, "ci/coverage-policy.json"), JSON.stringify(reviewedCoverage()));
    git("add", "ci");
    git("commit", "--quiet", "-m", "accepted");
    const proposed = clone();
    check(proposed, "tests").members.pop();
    writeFileSync(path.join(root, "ci/policy.json"), JSON.stringify(proposed));
    expect(() => resolvePolicySource({ root })).toThrow(
      "Test project must run exactly once on workflow_dispatch: integration",
    );
  });
});

describe("[R2-H1] 测试卫生门禁", () => {
  const file = "apps/a/src/a.unit.test.ts";
  const hygieneFixture = (name) =>
    readFileSync(path.join(repositoryRoot, "test/tooling/fixtures/test-hygiene", name), "utf8");
  const baseline = (mode, entries) => ({ schemaVersion: 1, mode, entries });
  const finding = (kind, line, path = file) => ({ path, kind, line });
  const codes = (result) => result.violations.map((violation) => violation.code);
  const violation = (result, code) =>
    result.violations.find((entry) => entry.code === code).message;

  it("[R2-H1] 逐用例模块重置只认 Vitest 的 vi 对象", () => {
    expect(
      inspectTestSource(hygieneFixture("module-reset.dirty.ts.txt"), "dirty.unit.test.ts").hygiene,
    ).toEqual([{ kind: "module-reset", line: 4 }]);
    expect(
      inspectTestSource(hygieneFixture("module-reset.clean.ts.txt"), "clean.unit.test.ts").hygiene,
    ).toEqual([]);
  });
  it("[R2-H1] 100 毫秒以上的真实等待才拦", () => {
    expect(
      inspectTestSource(hygieneFixture("real-wait.dirty.ts.txt"), "dirty.unit.test.ts").hygiene,
    ).toEqual([
      { kind: "real-wait", line: 5 },
      { kind: "real-wait", line: 9 },
      { kind: "real-wait", line: 13 },
    ]);
    expect(
      inspectTestSource(hygieneFixture("real-wait.clean.ts.txt"), "clean.unit.test.ts").hygiene,
    ).toEqual([]);
  });
  it("[R2-H1] 固定端口监听被拦而 0 端口放行", () => {
    expect(
      inspectTestSource(hygieneFixture("fixed-port.dirty.ts.txt"), "dirty.unit.test.ts").hygiene,
    ).toEqual([
      { kind: "fixed-port", line: 7 },
      { kind: "fixed-port", line: 11 },
    ]);
    expect(
      inspectTestSource(hygieneFixture("fixed-port.clean.ts.txt"), "clean.unit.test.ts").hygiene,
    ).toEqual([]);
  });
  it("[R2-H1] 普通单测读取生产源码文本被拦", () => {
    const source = hygieneFixture("production-source-read.dirty.unit.ts.txt");
    expect(inspectTestSource(source, "dirty.unit.test.ts").hygiene).toEqual([
      { kind: "production-source-read", line: 7 },
      { kind: "production-source-read", line: 12 },
    ]);
    expect(inspectTestSource(source, "dirty.contract.test.ts").hygiene).toEqual([]);
    expect(
      inspectTestSource(hygieneFixture("production-source-read.clean.ts.txt"), "clean.unit.test.ts")
        .hygiene,
    ).toEqual([]);
  });
  it("[R2-H1] 基线等于现状时不报错", () => {
    const accepted = baseline("report", [{ path: file, kind: "module-reset", count: 1 }]);
    const result = evaluateTestHygiene({
      findings: [finding("module-reset", 3)],
      workspace: accepted,
      accepted,
    });
    expect(result.violations).toEqual([]);
  });
  it("[R2-H1] 发现数超过基线时指到文件和行", () => {
    const accepted = baseline("report", [{ path: file, kind: "module-reset", count: 1 }]);
    const result = evaluateTestHygiene({
      findings: [finding("module-reset", 3), finding("module-reset", 7)],
      workspace: accepted,
      accepted,
    });
    expect(codes(result)).toContain("TEST_HYGIENE_EXCESS");
    expect(violation(result, "TEST_HYGIENE_EXCESS")).toContain(`${file}:7`);
    expect(violation(result, "TEST_HYGIENE_EXCESS")).toContain("module-reset");
  });
  it("[R2-H1] 基线可收紧未收紧时给出建议值", () => {
    const accepted = baseline("report", [{ path: file, kind: "module-reset", count: 2 }]);
    const result = evaluateTestHygiene({
      findings: [finding("module-reset", 3)],
      workspace: accepted,
      accepted,
    });
    expect(codes(result)).toContain("TEST_HYGIENE_STALE");
    expect(violation(result, "TEST_HYGIENE_STALE")).toContain("lower the entry to 1");
  });
  it("[R2-H1] 工作区基线不得比基准提交多出条目", () => {
    const accepted = baseline("report", []);
    const workspace = baseline("report", [{ path: file, kind: "module-reset", count: 1 }]);
    const result = evaluateTestHygiene({
      findings: [finding("module-reset", 3)],
      workspace,
      accepted,
    });
    expect(codes(result)).toContain("TEST_HYGIENE_UNACCEPTED");
    expect(violation(result, "TEST_HYGIENE_UNACCEPTED")).toContain(file);
  });
  it("[R2-H1] 工作区基线不得比基准提交调高数量", () => {
    const accepted = baseline("report", [{ path: file, kind: "module-reset", count: 1 }]);
    const workspace = baseline("report", [{ path: file, kind: "module-reset", count: 2 }]);
    const result = evaluateTestHygiene({
      findings: [finding("module-reset", 3), finding("module-reset", 7)],
      workspace,
      accepted,
    });
    expect(codes(result)).toContain("TEST_HYGIENE_RAISED");
    expect(violation(result, "TEST_HYGIENE_RAISED")).toContain("baseline is 2");
  });
  it("[R2-H1] 工作区不得把阻断模式降回只报告", () => {
    const entries = [{ path: file, kind: "module-reset", count: 1 }];
    const result = evaluateTestHygiene({
      findings: [finding("module-reset", 3)],
      workspace: baseline("report", entries),
      accepted: baseline("enforce", entries),
    });
    expect(codes(result)).toContain("TEST_HYGIENE_MODE_WEAKENED");
  });
  it("[R2-H1] 只报告模式打印文件行号且不抛错", () => {
    const { root, git } = fixtureRepository();
    const workspace = baseline("report", [
      { path: file, kind: "module-reset", count: 1 },
      { path: file, kind: "real-wait", count: 1 },
    ]);
    writeFileSync(path.join(root, "ci/test-hygiene-baseline.json"), JSON.stringify(workspace));
    git("add", "ci");
    git("commit", "--quiet", "-m", "hygiene baseline");
    const written = [];
    const result = validateTestHygiene({
      root,
      findings: [finding("module-reset", 3), finding("module-reset", 7)],
      write: (line) => written.push(line),
    });
    expect(written).toContain(`TEST_HYGIENE_FINDING ${file}:3 module-reset\n`);
    expect(written.some((line) => line.startsWith("TEST_HYGIENE_EXCESS:"))).toBe(true);
    expect(written.some((line) => line.startsWith("TEST_HYGIENE_STALE:"))).toBe(true);
    expect(result.summary).toContain("mode=report");
    expect(written.at(-1)).toBe(`${result.summary}\n`);
  });
  it("[R2-H1] 基准提交的基线优先于工作区手改", () => {
    const { root, git } = fixtureRepository();
    const accepted = baseline("enforce", [{ path: file, kind: "module-reset", count: 1 }]);
    const baselinePath = path.join(root, "ci/test-hygiene-baseline.json");
    writeFileSync(baselinePath, JSON.stringify(accepted));
    git("add", "ci");
    git("commit", "--quiet", "-m", "accepted hygiene baseline");
    const workspace = baseline("report", [{ path: file, kind: "module-reset", count: 5 }]);
    writeFileSync(baselinePath, JSON.stringify(workspace));
    const resolved = resolveTestHygieneBaseline({ root });
    expect(resolved.initialization).toBe(false);
    expect(resolved.baseline).toEqual(accepted);
    const result = evaluateTestHygiene({
      findings: [3, 4, 5, 6, 7].map((line) => finding("module-reset", line)),
      workspace,
      accepted: resolved.baseline,
    });
    expect(codes(result)).toContain("TEST_HYGIENE_RAISED");
    expect(codes(result)).toContain("TEST_HYGIENE_MODE_WEAKENED");
  });
  it.each([
    [
      "未排序",
      {
        schemaVersion: 1,
        mode: "report",
        entries: [
          { path: "b/x.unit.test.ts", kind: "module-reset", count: 1 },
          { path: "a/x.unit.test.ts", kind: "module-reset", count: 1 },
        ],
      },
    ],
    [
      "未知类别",
      {
        schemaVersion: 1,
        mode: "report",
        entries: [{ path: "a/x.unit.test.ts", kind: "slow", count: 1 }],
      },
    ],
    [
      "零计数",
      {
        schemaVersion: 1,
        mode: "report",
        entries: [{ path: "a/x.unit.test.ts", kind: "module-reset", count: 0 }],
      },
    ],
    ["未知模式", { schemaVersion: 1, mode: "off", entries: [] }],
  ])("[R2-H1] 基线文件结构损坏时关闭放行：%s", (_name, value) => {
    expect(() => parseTestHygieneBaseline(value)).toThrow("TEST_HYGIENE_BASELINE_INVALID");
  });
});

describe("GitHub 托管机器白名单", () => {
  const job = (runsOn, extra = {}) => ({
    jobs: { only: { "runs-on": runsOn, steps: [], ...extra } },
  });
  it("只用三种免费标准机器的工作流通过，仓库里的全部工作流都通过", () => {
    expect(hostedRunnerLabels).toEqual(["ubuntu-24.04", "ubuntu-24.04-arm", "xcode-27"]);
    for (const label of hostedRunnerLabels)
      expect(() => validateHostedRunners({ "a.yml": stringify(job(label)) })).not.toThrow();
    expect(() =>
      validateHostedRunners({
        "a.yml": stringify(
          job(githubExpression("matrix.runner"), {
            strategy: {
              matrix: {
                include: [{ runner: "ubuntu-24.04" }, { runner: "xcode-27" }],
              },
            },
          }),
        ),
        "b.yml": stringify({
          jobs: { call: { uses: "./.github/workflows/ci.yml" } },
        }),
      }),
    ).not.toThrow();
    const directory = path.join(repositoryRoot, ".github/workflows");
    expect(() =>
      validateHostedRunners(
        Object.fromEntries(
          readdirSync(directory).map((name) => [
            name,
            readFileSync(path.join(directory, name), "utf8"),
          ]),
        ),
      ),
    ).not.toThrow();
  });
  it.each([
    ["自托管标签", "ci-vps"],
    ["self-hosted 数组", ["self-hosted", "linux"]],
    ["larger runner", "ubuntu-24.04-16core"],
    ["会收费的 xlarge", "xcode-27-xlarge"],
    ["装不了 iOS 27 SDK 的旧 Mac", "macos-26"],
    ["浮动标签", "ubuntu-latest"],
    ["表达式", githubExpression("inputs.runner")],
    ["分组", { group: "paid" }],
    ["没写", undefined],
  ])("拒绝%s", (_name, label) => {
    expect(() => validateHostedRunners({ "a.yml": stringify(job(label)) })).toThrow(
      "HOSTED_RUNNER_REQUIRED a.yml/only",
    );
  });
  it("矩阵里有一个成员不在白名单就被拒", () => {
    expect(() =>
      validateHostedRunners({
        "a.yml": stringify(
          job(githubExpression("matrix.runner"), {
            strategy: {
              matrix: {
                include: [{ runner: "ubuntu-24.04" }, { runner: "ci-arm" }],
              },
            },
          }),
        ),
      }),
    ).toThrow("HOSTED_RUNNER_REQUIRED a.yml/only");
  });
  it.each([
    ["picture-words.yml", "read"],
    ["voice-front-phone.yml", "sureness"],
  ])("macos-26 只给点了名的作业用：%s 里的 %s 能用，同一个文件里别的作业照样拒", (file, id) => {
    const old = { "runs-on": "macos-26" };
    expect(() =>
      validateHostedRunners({ [file]: stringify({ jobs: { [id]: old } }) }),
    ).not.toThrow();
    expect(() =>
      validateHostedRunners({ [file]: stringify({ jobs: { [id]: old, other: old } }) }),
    ).toThrow(`HOSTED_RUNNER_REQUIRED ${file}/other`);
    expect(() =>
      validateHostedRunners({ "apple.yml": stringify({ jobs: { [id]: old } }) }),
    ).toThrow(`HOSTED_RUNNER_REQUIRED apple.yml/${id}`);
  });
});
