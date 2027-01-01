import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { parseDocument } from "yaml";
import { validateCacheSaves } from "./cache-saves.mjs";
import {
  armRunnerLabel,
  fileSha256,
  githubExpression,
  hostedRunnerLabels,
  linuxRunnerLabel,
  olderMacJobs,
  olderMacRunnerLabel,
  membersForEvent,
  parseArguments,
  readJson,
  repositoryRoot,
  safeRelativePath,
  sha256,
  validateRecord,
} from "./contracts.mjs";
import { inCoverageScope } from "./coverage-model.mjs";
import { validateDraftRounds, validateReplacedRounds } from "./draft-rounds.mjs";
import { PIECE_MINUTES } from "./iphone-suite.mjs";
import {
  isRetriedCheckout,
  limitWaitMinutes,
  validateCheckoutRetries,
  validateCheckoutStalls,
  validateJobBudgets,
} from "./job-budgets.mjs";
import { validateJobPackages } from "./job-packages.mjs";
import { NIGHTLY_RUN_TITLE } from "./main-green.mjs";
import { isMacRunner } from "./platforms.mjs";
import { validateQualityWorkflow } from "./quality-policy.mjs";
import { testWorkerCount } from "./test-concurrency.mjs";

const sorted = (values) => [...values].sort();
const sameSet = (left, right) => JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));
export const DRAFT_SKIP_CONDITION =
  "github.event_name != 'pull_request' || github.event.pull_request.draft != true";
export const PULL_REQUEST_ONLY_CONDITION =
  "github.event_name == 'pull_request' && github.event.pull_request.draft != true";
export function jobCondition(policy, check) {
  return policy.events.every((event) => membersForEvent(check, event).length > 0)
    ? DRAFT_SKIP_CONDITION
    : PULL_REQUEST_ONLY_CONDITION;
}
export const REQUIRED_DRAFT =
  "github.event_name == 'pull_request' && github.event.pull_request.draft == true";
export const REQUIRED_NAME = "ci/required";
export const REQUIRED_CONDITION = githubExpression(`!cancelled() && (${DRAFT_SKIP_CONDITION})`);
export const REQUIRED_CANCELLED = "contains(needs.*.result, 'cancelled')";
export const REQUIRED_ENTRY_SCRIPT = [
  'if [ "$CI_DRAFT" = true ]; then echo "CI_DRAFT_SKIPPED 草稿 PR 不跑检查，标成准备合并后才跑"; echo "draft=true" >> "$GITHUB_OUTPUT"; exit 0; fi',
  'if [ "$CI_DRAFT" != false ]; then echo "CI_DRAFT_UNKNOWN 看不出这一轮是不是草稿，不能算通过"; exit 1; fi',
  'if [ "$CI_CANCELLED" != false ]; then echo "CI_UPSTREAM_CANCELLED 上游作业被取消，这一轮不算数"; exit 1; fi',
  "",
].join("\n");
export const REQUIRED_UNLESS_DRAFT = githubExpression("steps.entry.outputs.draft != 'true'");
const actionRepository = (uses) => uses.split("@")[0].split("/").slice(0, 2).join("/");
const isCacheAction = (step, kind) =>
  typeof step.uses === "string" && step.uses.startsWith(`actions/cache/${kind}@`);
export const REPORT_AFTER_PUBLISH = githubExpression(
  "always() && steps.publish.outcome == 'success'",
);
export const REPORT_COMMAND =
  '.ci-output/tools/bin/node scripts/ci/member-report.mjs --from .ci-output/public/reports --output-key "$CI_MATRIX"';
export const REQUIRED_GATE_COMMAND =
  '.ci-output/tools/bin/node scripts/ci/required.mjs --output .ci-output/gate --base "$CI_BASE"';
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
const unique = (values, label) =>
  assert(new Set(values).size === values.length, `Duplicate ${label}`);
const jobIds = ["static", "build", "tests", "tooling", "security", "required"];
const projectEvents = {
  unit: ["pull_request", "workflow_dispatch"],
  contracts: ["pull_request", "workflow_dispatch"],
  integration: ["workflow_dispatch"],
  "pi-compat": ["pull_request", "workflow_dispatch"],
  tooling: ["pull_request"],
};
export const chromiumInstall =
  ".ci-output/tools/bin/node node_modules/playwright/cli.js install chromium";
const chromiumChecks = ["build", "tests", "tooling"];

export function validatePolicy(policy) {
  validateRecord("CheckPolicy", policy);
  unique(policy.events, "event");
  unique(
    policy.checks.map((check) => check.id),
    "check ID",
  );
  assert(
    sameSet(
      policy.checks.map((check) => check.id),
      jobIds,
    ),
    `Policy must declare exactly these jobs: ${jobIds.join(", ")}`,
  );
  unique(
    policy.testProjects.map((project) => project.id),
    "project ID",
  );
  assert(
    sameSet(
      policy.testProjects.map((project) => project.id),
      Object.keys(projectEvents),
    ),
    `Policy must declare exactly these test projects: ${Object.keys(projectEvents).join(", ")}`,
  );
  unique(
    policy.registeredTests.map((test) => test.path),
    "registered test",
  );
  for (const registration of policy.registeredTests) {
    assert(
      safeRelativePath(registration.path) && !/[?*{}]/u.test(registration.path),
      `Registration must use an exact file: ${registration.path}`,
    );
    unique(registration.allowedModifiers, "allowed modifier");
    assert(
      registration.kind === "qualification" || registration.allowedModifiers.length === 0,
      "Only explicit qualification files can opt out",
    );
  }
  for (const project of policy.testProjects) {
    unique(project.include, "project include");
    unique(project.exclude, "project exclude");
    assert(
      project.id !== "integration" || (project.fileParallelism === true && project.workerLimits),
      "Integration files require a bounded parallel worker budget",
    );
    assert(
      project.id === "integration" || !project.workerLimits,
      "Only integration may change the worker budget",
    );
    for (const excluded of project.exclude)
      assert(
        policy.registeredTests.some((test) => test.path === excluded),
        `Unregistered project exclusion: ${excluded}`,
      );
  }
  for (const check of policy.checks) {
    unique(check.needs, `${check.id} dependency`);
    unique(
      check.members.map((member) => member.key),
      `${check.id} matrix member`,
    );
    unique(check.outputs, `${check.id} output`);
    const others = policy.checks.filter(({ id }) => id !== "required").map(({ id }) => id);
    assert(
      sameSet(check.needs, check.id === "required" ? others : []),
      `CHECKS_START_AT_ONCE ${check.id}: every check starts without waiting for another job, because each wait queues for a runner again; only required waits, for all of them`,
    );
    for (const member of check.members) {
      const arm = member.runner === armRunnerLabel;
      assert(
        member.os === "linux" &&
          member.arch === "x64" &&
          member.alternateArch === (arm ? "arm64" : undefined) &&
          [linuxRunnerLabel, armRunnerLabel].includes(member.runner),
        `Incorrect platform: ${check.id}/${member.key}`,
      );
    }
    assert(
      membersForEvent(check, "pull_request").length > 0,
      `Every check runs on pull requests before the queue: ${check.id}`,
    );
  }
  for (const id of ["static", "required"])
    for (const event of policy.events)
      assert(
        membersForEvent(
          policy.checks.find((check) => check.id === id),
          event,
        ).length > 0,
        `COMBINED_CHANGES_STAY_CHECKED ${id} must also run on ${event}: two pull requests that pass alone can still collide once merged`,
      );
  validateProjectRuns(policy);
  return policy;
}

export const memberProjects = (check, member) => member.projects ?? check.projects;

function validateProjectRuns(policy) {
  for (const event of policy.events) {
    const running = policy.checks.flatMap((check) =>
      membersForEvent(check, event).map((member) => ({ check, member })),
    );
    for (const { check, member } of running) {
      const projects = memberProjects(check, member);
      unique(projects, `${check.id}/${member.key} project`);
      assert(
        projects.every((id) => check.projects.includes(id)),
        `Member runs a project outside its check: ${check.id}/${member.key}`,
      );
      assert(
        !member.shard || projects.length === 1,
        `Sharded member must run exactly one project: ${check.id}/${member.key}`,
      );
    }
    for (const [id, events] of Object.entries(projectEvents)) {
      const owners = running.filter(({ check, member }) =>
        memberProjects(check, member).includes(id),
      );
      if (!events.includes(event)) {
        assert(
          owners.length === 0,
          `TEST_PROJECT_RUNS_ON_THE_WRONG_EVENT ${id} must not run on ${event}: it runs on ${events.join(", ")} (ADR 0353, ADR 0373)`,
        );
        continue;
      }
      const shards = owners.map(({ member }) => member.shard);
      const whole = owners.length === 1 && shards[0] === undefined;
      const sharded =
        owners.length > 1 &&
        shards.every((shard) => shard?.count === owners.length) &&
        sameSet(
          shards.map((shard) => String(shard.index)),
          owners.map((_owner, index) => String(index + 1)),
        );
      assert(whole || sharded, `Test project must run exactly once on ${event}: ${id}`);
    }
  }
}

function requireReadPermissions(permissions, label, root = false) {
  assert(
    permissions && typeof permissions === "object" && !Array.isArray(permissions),
    `${label}: permissions must be explicit`,
  );
  assert(
    Object.entries(permissions).every(
      ([key, value]) => ["contents", "actions", "pull-requests"].includes(key) && value === "read",
    ),
    `${label}: write or unknown permissions`,
  );
  assert(!root || permissions.contents === "read", "Workflow requires contents: read");
}

export function validateWorkflow(policy, source, toolchain) {
  validatePolicy(policy);
  const document = parseDocument(source, {
    uniqueKeys: true,
    maxAliasCount: 0,
  });
  assert(
    document.errors.length === 0,
    `Invalid workflow YAML: ${document.errors.map((error) => error.message).join("; ")}`,
  );
  const workflow = document.toJS({ maxAliasCount: 0 });
  assert(workflow && typeof workflow === "object", "Workflow must be a mapping");
  assert(
    workflow.on && typeof workflow.on === "object" && !Array.isArray(workflow.on),
    "Workflow events must be explicit mappings",
  );
  assert(sameSet(Object.keys(workflow.on), policy.events), "Unexpected workflow events");
  for (const event of Object.values(workflow.on))
    assert(
      !event || (!Object.hasOwn(event, "paths") && !Object.hasOwn(event, "paths-ignore")),
      "Required workflow cannot filter paths",
    );
  assert(
    sameSet(workflow.on.pull_request?.types ?? [], [
      "opened",
      "synchronize",
      "reopened",
      "ready_for_review",
    ]),
    "PR activity types are incomplete",
  );
  requireReadPermissions(workflow.permissions, "Workflow", true);
  assert(
    workflow.concurrency && typeof workflow.concurrency.group === "string",
    "Workflow concurrency is required",
  );
  const concurrencyGroup = [
    "github.workflow",
    "github.event_name",
    "github.event.pull_request.number || github.ref",
    "github.event.pull_request.draft == true && 'draft' || 'ready'",
  ]
    .map(githubExpression)
    .join("-");
  assert(
    workflow.concurrency.group === concurrencyGroup,
    "Concurrency must identify the actual workflow, event and PR/ref, and keep draft rounds apart",
  );
  assert(
    workflow.concurrency["cancel-in-progress"] ===
      githubExpression("github.event_name == 'pull_request'"),
    "Only obsolete PR runs may be cancelled",
  );
  assert(
    workflow.jobs &&
      sameSet(
        Object.keys(workflow.jobs),
        policy.checks.map((check) => check.id),
      ),
    "Workflow jobs differ from policy",
  );
  const actions = new Map(
    (toolchain?.actions ?? []).map((action) => [action.repository, action.sha]),
  );
  for (const check of policy.checks) {
    const job = workflow.jobs[check.id];
    const needs = typeof job.needs === "string" ? [job.needs] : (job.needs ?? []);
    assert(
      Array.isArray(needs) && sameSet(needs, check.needs),
      `Incorrect workflow DAG: ${check.id}`,
    );
    assert(
      job["timeout-minutes"] === check.timeoutMinutes + limitWaitMinutes(job),
      `Incorrect workflow timeout: ${check.id}`,
    );
    assert(
      job["continue-on-error"] === undefined || job["continue-on-error"] === false,
      `Job can hide failure: ${check.id}`,
    );
    assert(
      !job.uses && !job.container && !job.environment && !job.secrets,
      `Unsupported execution boundary: ${check.id}`,
    );
    if (job.permissions) requireReadPermissions(job.permissions, check.id);
    if (check.id === "required")
      assert(
        job.name === REQUIRED_NAME && job.if === REQUIRED_CONDITION,
        "required must use !cancelled(), skip draft rounds, and always be called ci/required in plain text: GitHub only reads the latest round of a commit and never evaluates the name of a skipped job, so a draft round that arrives late would hide the real result behind an unreadable name and the merge is refused (I-261211-8fk6); the merge queue itself never takes a skipped ci/required as passed; and always() keeps a round that a newer push replaced waiting for a machine while the newer one queues behind it",
      );
    else
      assert(
        job.if === githubExpression(jobCondition(policy, check)),
        `Every check job must skip draft pull requests and the events none of its members runs on, and nothing else: ${check.id}`,
      );
    if (check.members.length > 1) {
      assert(
        job["runs-on"] === githubExpression("matrix.runner"),
        `Matrix runner expression drift: ${check.id}`,
      );
      assert(job.strategy?.["fail-fast"] === false, `Matrix fail-fast must be false: ${check.id}`);
      const matrix = job.strategy?.matrix;
      const pullRequestMembers = membersForEvent(check, "pull_request");
      if (pullRequestMembers.length === check.members.length) {
        assert(
          matrix && sameSet(Object.keys(matrix), ["include"]) && Array.isArray(matrix.include),
          `Matrix must use literal include: ${check.id}`,
        );
        const canonical = (member) =>
          JSON.stringify(
            Object.fromEntries(Object.entries(member).sort(([a], [b]) => a.localeCompare(b))),
          );
        const startedFrom = ({ key, runner, node }) => canonical({ key, runner, node });
        assert(
          sameSet(matrix.include.map(canonical), check.members.map(startedFrom)),
          `Matrix members differ: ${check.id} must list only key, runner and node of each member`,
        );
      } else
        assert(
          matrix &&
            sameSet(Object.keys(matrix), ["include"]) &&
            matrix.include === eventMatrixInclude(check),
          `INTEGRATION_RUNS_IN_QUEUE_CANDIDATES_ONLY ${check.id}: the matrix must start ${pullRequestMembers.map((member) => member.key).join(", ")} on pull_request and the workflow_dispatch members in queue candidates, written exactly as ${eventMatrixInclude(check)} (ADR 0353)`,
        );
    } else
      assert(
        !job.strategy && job["runs-on"] === check.members[0].runner,
        `Single job platform differs: ${check.id}`,
      );
    assert(Array.isArray(job.steps) && job.steps.length > 0, `Empty job: ${check.id}`);
    for (const [index, step] of job.steps.entries()) {
      assert(
        !/^actions\/(?:upload|download)-artifact@/u.test(step.uses ?? ""),
        `GitHub artifacts are not used; reports travel as job outputs and diagnostics go to the job summary: ${check.id}`,
      );
      assert(
        step["continue-on-error"] === undefined ||
          step["continue-on-error"] === false ||
          isRetriedCheckout(job.steps, index),
        `Step can hide failure: ${check.id}`,
      );
      if (step.run)
        assert(
          typeof step.run === "string" && !step.run.includes("${{"),
          `Untrusted expression interpolated into shell: ${check.id}`,
        );
      if (step.uses) {
        const match = /^([^@]+)@([a-f0-9]{40})$/u.exec(step.uses);
        assert(match, `Action must use a full commit SHA: ${step.uses}`);
        assert(
          actions.get(actionRepository(step.uses)) === match[2],
          `Action is not toolchain-locked: ${step.uses}`,
        );
        if (match[1] === "actions/checkout")
          assert(
            step.with?.["persist-credentials"] === false,
            "Checkout must not persist credentials",
          );
      }
    }
    if (chromiumChecks.includes(check.id)) {
      const install = job.steps.findIndex((step) => step.run === chromiumInstall);
      const run = job.steps.findIndex((step) => step.run?.includes("scripts/ci/run.mjs"));
      assert(install >= 0, `Job runs browser tests without installing Chromium: ${check.id}`);
      const step = job.steps[install];
      assert(
        (run < 0 ? check.id === "tests" : install < run) &&
          step.if === undefined &&
          step["continue-on-error"] !== true,
        `Chromium must install unconditionally before the checks run: ${check.id}`,
      );
    }
    assert(
      !job.steps.some((step) => isCacheAction(step, "save")),
      `REPORTS_NEVER_TRAVEL_THROUGH_THE_CACHE GitHub evicts the oldest cache entries at 10 GB while ci/required may still wait for a runner: ${check.id}`,
    );
    if (check.id === "required") {
      const [entry] = job.steps;
      assert(
        entry?.id === "entry" &&
          entry.if === undefined &&
          entry.uses === undefined &&
          entry.env?.CI_DRAFT === githubExpression(REQUIRED_DRAFT) &&
          entry.env?.CI_CANCELLED === githubExpression(REQUIRED_CANCELLED) &&
          entry.run === REQUIRED_ENTRY_SCRIPT,
        "Required must first settle draft rounds without a red mark and fail cancelled runs, before installing anything",
      );
      assert(
        job.steps.every(
          (step, index) =>
            index === 0 ||
            step.if === REQUIRED_UNLESS_DRAFT ||
            isRetriedCheckout(job.steps, index - 1),
        ),
        "Required runs nothing after a failed entry check, and nothing at all on a draft round",
      );
      assert(
        job.steps.some(
          (step) =>
            step.run === REQUIRED_GATE_COMMAND &&
            step.env?.CI_NEEDS === githubExpression("toJSON(needs)"),
        ),
        "Required must print its gate into the ci/required log, where main reads it",
      );
    } else {
      const reports = job.steps.filter((step) =>
        step.run?.includes("scripts/ci/member-report.mjs"),
      );
      assert(
        reports.length === 1 &&
          reports[0].id === "report" &&
          reports[0].if === REPORT_AFTER_PUBLISH &&
          reports[0].run === REPORT_COMMAND,
        `Job must hand its result to ci/required as a job output exactly once: ${check.id}`,
      );
      const summaries = job.steps.filter((step) => step.run?.includes("scripts/ci/ci-summary.mjs"));
      assert(
        summaries.length === 1 &&
          summaries[0].if === githubExpression("always() && steps.publish.outcome == 'success'") &&
          summaries[0].run ===
            `.ci-output/tools/bin/node scripts/ci/ci-summary.mjs --title "${check.id}/$CI_MATRIX 失败诊断" --from .ci-output/public/diagnostics --failed-logs .ci-output/public/reports`,
        `Job must write its diagnostics into the job summary exactly once: ${check.id}`,
      );
      const members = check.members.map((member) => member.key).sort();
      assert(
        sameSet(Object.keys(job.outputs ?? {}), members) &&
          members.every(
            (member) => job.outputs[member] === githubExpression(`steps.report.outputs.${member}`),
          ),
        `Job must expose one result per matrix member: ${check.id}`,
      );
    }
    if (check.id === "tests") {
      const executions = job.steps.filter((step) => step.run?.includes("scripts/ci/run.mjs"));
      assert(
        executions.length === 1 &&
          executions[0].if === undefined &&
          executions[0].run ===
            '.ci-output/tools/bin/node scripts/ci/run.mjs --check tests --matrix "$CI_MATRIX" --base "$CI_BASE" --tools .ci-output/tools --output .ci-output/check',
        "Tests must use the shared runner, which builds what the integration tests need on the same machine",
      );
    }
  }
  assert(!JSON.stringify(workflow).includes("secrets."), "Required CI cannot reference secrets");
  return {
    jobs: policy.checks.length,
    members: policy.checks.reduce((total, check) => total + check.members.length, 0),
  };
}

const matrixEntry = (member) =>
  Object.fromEntries(
    Object.entries(member)
      .filter(([key]) => key !== "events")
      .sort(([a], [b]) => a.localeCompare(b)),
  );

export function eventMatrixInclude(check) {
  const list = (members) => JSON.stringify(members.map(matrixEntry));
  return githubExpression(
    `fromJSON(github.event_name == 'pull_request' && '${list(membersForEvent(check, "pull_request"))}' || '${list(membersForEvent(check, "workflow_dispatch"))}')`,
  );
}

const EVENT_MATRIX_PATTERN =
  /^\$\{\{ fromJSON\(github\.event_name == 'pull_request' && '([^']*)' \|\| '([^']*)'\) \}\}$/u;

export function matrixIncludeEntries(include) {
  if (Array.isArray(include)) return include;
  const match = typeof include === "string" ? EVENT_MATRIX_PATTERN.exec(include) : null;
  return match ? [...JSON.parse(match[1]), ...JSON.parse(match[2])] : [null];
}

export function validateHostedRunners(workflows) {
  for (const [file, text] of Object.entries(workflows)) {
    const workflow = parseDocument(text, { uniqueKeys: true }).toJS();
    for (const [id, job] of Object.entries(workflow?.jobs ?? {})) {
      const allowed = olderMacJobs[file]?.includes(id)
        ? [...hostedRunnerLabels, olderMacRunnerLabel]
        : hostedRunnerLabels;
      if (job.uses) {
        assert(job["runs-on"] === undefined, `HOSTED_RUNNER_REQUIRED ${file}/${id}`);
        continue;
      }
      const label = job["runs-on"];
      const labels =
        label === githubExpression("matrix.runner")
          ? matrixIncludeEntries(job.strategy?.matrix?.include ?? [null]).map(
              (member) => member?.runner,
            )
          : [label];
      assert(
        labels.length > 0 && labels.every((entry) => allowed.includes(entry)),
        `HOSTED_RUNNER_REQUIRED ${file}/${id}: only ${allowed.join(", ")} are free on this public repository and allowed here`,
      );
    }
  }
}

const skipsPullRequests = (job) => String(job?.if).includes("github.event_name != 'pull_request'");
const onlyForPullRequests = (job) =>
  String(job?.if).includes("github.event_name == 'pull_request' && ");

export function validateAppleMacSlots(text) {
  const jobs = parseDocument(text, { uniqueKeys: true }).toJS()?.jobs ?? {};
  const everyMac = Object.entries(jobs).filter(([, job]) => isMacRunner(String(job["runs-on"])));
  const onPullRequest = everyMac.filter(([, job]) => !skipsPullRequests(job));
  const mac = everyMac.filter(([, job]) => !onlyForPullRequests(job));
  const macIds = new Set(mac.map(([id]) => id));
  assert(
    onPullRequest.length <= 1 && onPullRequest.every(([, job]) => job.strategy === undefined),
    `APPLE_MAC_SLOTS a pull request starts ${onPullRequest.length} Mac jobs; it may use one`,
  );
  const macNeeds = new Map(
    mac.map(([id, job]) => [id, [job.needs ?? []].flat().filter((need) => macIds.has(need))]),
  );
  const roots = mac.filter(([id]) => macNeeds.get(id).length === 0).map(([id]) => id);
  assert(
    mac.length === 0 || roots.length === 1,
    `APPLE_MAC_SLOTS main starts ${roots.length} Mac jobs at once (${roots.join(", ")}); chain them so main holds one Mac and pull requests keep the rest`,
  );
  for (const [id, job] of mac) {
    const needs = macNeeds.get(id);
    const followers = mac.filter(([other]) => macNeeds.get(other).includes(id));
    assert(needs.length <= 1, `APPLE_MAC_SLOTS ${id} waits on ${needs.length} Mac jobs`);
    assert(
      followers.length <= 1,
      `APPLE_MAC_SLOTS ${id} starts ${followers.length} Mac jobs at once`,
    );
    assert(
      job.strategy?.matrix === undefined || job.strategy["max-parallel"] === 1,
      `APPLE_MAC_SLOTS ${id} runs its matrix in parallel; set max-parallel: 1`,
    );
    assert(
      needs.length === 0 || String(job.if).includes("!cancelled()"),
      `APPLE_MAC_SLOTS ${id} is skipped when ${needs[0]} fails; add !cancelled() to its if`,
    );
  }
}

export const pullRequestMacMinutes = 30;

export function validateAppleStepBudgets(text) {
  const jobs = parseDocument(text, { uniqueKeys: true }).toJS()?.jobs ?? {};
  const onPullRequest = Object.entries(jobs).filter(
    ([, job]) => isMacRunner(String(job["runs-on"])) && !skipsPullRequests(job),
  );
  for (const [id, job] of onPullRequest) {
    const limit = job["timeout-minutes"];
    assert(
      Number.isInteger(limit) && limit > 0 && limit <= pullRequestMacMinutes,
      `APPLE_STEP_BUDGET ${id} may hold a Mac for ${limit ?? "any number of"} minutes on a pull request; it must stop within ${pullRequestMacMinutes} (ADR 0373). Move slow tests to .github/workflows/main-iphone.yml instead of raising it`,
    );
    for (const step of job.steps ?? []) {
      const minutes = step["timeout-minutes"];
      assert(
        Number.isInteger(minutes) && minutes > 0 && minutes < limit,
        `APPLE_STEP_BUDGET ${id} step "${step.name ?? step.uses}" needs its own timeout-minutes below the job's ${limit}; give it the longest it may take`,
      );
    }
    const wrapUp = (job.steps ?? [])
      .map((step) => /TESTS_UNTIL=\$\(\(\$\(date \+%s\) \+ (\d+) \* 60\)\)/u.exec(String(step.run)))
      .find(Boolean);
    assert(
      wrapUp && Number(wrapUp[1]) < limit,
      `APPLE_STEP_BUDGET ${id} must stop its tests (TESTS_UNTIL) before GitHub cancels the job at ${limit} minutes, so tests that did not fit are left for main instead of turning the pull request red`,
    );
  }
}

export const e2eBudgetShare = 0.85;

const secondsPerTest = (measured) =>
  measured.runs
    .map((run) => ((run.stepMinutes - measured.fixedMinutes) * 60) / run.tests)
    .sort((one, other) => one - other);

export function slowestMachine(measured) {
  const all = secondsPerTest(measured);
  return all.at(-1) / all[Math.floor(all.length / 2)];
}

export function validateAppleE2eBudget(workflowText, measured, pieceMinutes = PIECE_MINUTES) {
  const jobs = parseDocument(workflowText, { uniqueKeys: true }).toJS()?.jobs ?? {};
  const limits = Object.values(jobs)
    .flatMap((job) => job.steps ?? [])
    .map((step) => /iphone-suite\.mjs .*--minutes (\d+)/u.exec(String(step.run))?.[1])
    .filter(Boolean)
    .map(Number);
  assert(
    limits.length > 0,
    "APPLE_E2E_BUDGET main-iphone.yml runs iphone-suite.mjs without --minutes",
  );
  const limit = Math.min(...limits);
  const slowdown = slowestMachine(measured);
  const minutes = measured.fixedMinutes + pieceMinutes * slowdown;
  assert(
    minutes <= limit * e2eBudgetShare,
    `APPLE_E2E_BUDGET a ${pieceMinutes}-minute piece takes ${Math.ceil(minutes)} minutes on the slowest machine measured so far (${slowdown.toFixed(1)} times the usual one, ${measured.fixedMinutes} min fixed), more than ${Math.round(e2eBudgetShare * 100)}% of the step's ${limit}-minute limit; cut smaller pieces (PIECE_MINUTES in scripts/ci/iphone-suite.mjs) or raise --minutes in .github/workflows/main-iphone.yml`,
  );
}

export function validateManualMacRunsSupersede(workflows) {
  for (const [file, text] of Object.entries(workflows)) {
    const workflow = parseDocument(text, { uniqueKeys: true }).toJS() ?? {};
    if (!Object.hasOwn(workflow.on ?? {}, "workflow_dispatch")) continue;
    const jobs = workflow.jobs ?? {};
    const mainOnly = (id, seen = new Set()) => {
      if (seen.has(id) || !jobs[id]) return false;
      seen.add(id);
      return (
        String(jobs[id].if).includes("github.ref == 'refs/heads/main'") ||
        [jobs[id].needs ?? []].flat().some((need) => mainOnly(need, seen))
      );
    };
    const branchMac = Object.keys(jobs).filter(
      (id) => isMacRunner(String(jobs[id]["runs-on"])) && !mainOnly(id),
    );
    if (branchMac.length === 0) continue;
    const cancel = workflow.concurrency?.["cancel-in-progress"];
    assert(
      String(workflow.concurrency?.group).includes("github.ref") &&
        (cancel === true || String(cancel).includes("github.event_name == 'workflow_dispatch'")),
      `MANUAL_MAC_RUN_SUPERSEDE ${file}: a manual run on a branch must cancel the older run of the same branch (concurrency group by github.ref, cancel-in-progress)`,
    );
    const ownGroupOnMain = githubExpression(
      "github.ref == 'refs/heads/main' && format('-{0}', github.run_id) || ''",
    );
    const group = String(workflow.concurrency.group);
    assert(
      !group.replace(ownGroupOnMain, "").includes("github.run_id"),
      `MANUAL_MAC_RUN_SUPERSEDE ${file}: github.run_id in the concurrency group keeps the older run of a branch alive; only main may have it, written as ${ownGroupOnMain}`,
    );
    assert(
      group.includes(ownGroupOnMain) || String(cancel).includes("github.ref != 'refs/heads/main'"),
      `MANUAL_MAC_RUN_CANCELS_MAIN ${file}: every thread starts its runs of main on the same ref, so a newer one must not cancel an older one there (I-261224-u4be); add ${ownGroupOnMain} to the concurrency group`,
    );
  }
}

function validateStartsOnTime(workflow, accepted, name = "nightly") {
  assert(
    (accepted ?? []).includes(name),
    "NIGHTLY_ON_TIME the production timer must be able to start this workflow at night: GitHub's cron runs 3 to 6 hours late and then holds a Mac all morning (I-261205-eiit)",
  );
  assert(
    String(workflow["run-name"]).includes(`'${NIGHTLY_RUN_TITLE}'`),
    `NIGHTLY_ON_TIME run-name must be "${NIGHTLY_RUN_TITLE}" for the timer's runs, so the scripts can tell them from runs started by hand`,
  );
}

export function validateMacReleaseNightly(text) {
  const workflow = parseDocument(text, { uniqueKeys: true }).toJS() ?? {};
  assert(
    workflow.on?.push === undefined && workflow.on?.pull_request === undefined,
    "MAC_RELEASE_NIGHTLY the Mac release is built nightly or by hand, not on every push",
  );
  assert(
    (workflow.on?.schedule ?? []).some((entry) => entry.cron === "0 18 * * *"),
    'MAC_RELEASE_NIGHTLY the Mac release builds nightly; GitHub\'s own cron "0 18 * * *" stays as the fallback',
  );
  validateStartsOnTime(workflow, workflow.on?.workflow_dispatch?.inputs?.mode?.options);
  const publish = String(workflow.jobs?.publish?.if);
  assert(
    publish.includes(
      "(inputs.mode == 'nightly' || github.event.schedule == '0 18 * * *') && needs.changes.outputs.client == 'true'",
    ) && publish.includes("inputs.mode == 'build'"),
    "MAC_RELEASE_NIGHTLY publish runs on the nightly tick only when the client changed, or by hand",
  );
  assert(
    String(workflow.jobs?.changes?.steps?.at(-1)?.run).includes("--since-release"),
    "MAC_RELEASE_NIGHTLY the nightly build must skip when nothing changed since the last release (--since-release)",
  );
}

const auditWork = /audit-scenes\.sh|AccessibilityAuditTests/u;
const everyLoad = /scroll-bench\.sh[\s\S]*--loads all/u;

export function validateAppleAuditSchedule(suiteText, otherWorkflows) {
  const workflow = parseDocument(suiteText, { uniqueKeys: true }).toJS() ?? {};
  const crons = (workflow.on?.schedule ?? []).map((entry) => entry.cron);
  assert(
    crons.includes("0 18 * * *"),
    'APPLE_AUDIT_SCHEDULE the accessibility audit runs nightly; GitHub\'s own cron "0 18 * * *" stays as the fallback',
  );
  validateStartsOnTime(
    workflow,
    Object.keys(workflow.on?.workflow_dispatch?.inputs ?? {}),
    "audit",
  );
  const jobs = Object.values(workflow.jobs ?? {});
  for (const [what, work] of [
    ["accessibility audit", auditWork],
    ["scroll test", everyLoad],
  ])
    assert(
      jobs.some(
        (job) =>
          String(job.if).includes("needs.pick.outputs.kind == ") &&
          (job.steps ?? []).some((step) => work.test(String(step.run))),
      ),
      `APPLE_AUDIT_SCHEDULE main-iphone.yml must run the nightly ${what} piece by piece, so a piece GitHub gives no Mac is put back and taken again (I-261209-l9v2)`,
    );
  for (const [file, text] of Object.entries(otherWorkflows)) {
    const other = parseDocument(text, { uniqueKeys: true }).toJS() ?? {};
    const audits = Object.entries(other.jobs ?? {}).filter(([, job]) =>
      (job.steps ?? []).some((step) => auditWork.test(String(step.run))),
    );
    assert(
      audits.length === 0 || other.on?.schedule === undefined,
      `APPLE_AUDIT_SCHEDULE ${file} audits on a schedule in one run; pieces GitHub gives no Mac are never made up there (I-261209-l9v2), so the nightly audit belongs in main-iphone.yml`,
    );
    for (const [id, job] of audits)
      assert(
        skipsPullRequests(job),
        `APPLE_AUDIT_SCHEDULE ${file} ${id} must not run on pull_request`,
      );
  }
}

const wholeSuiteWork =
  /AccessibilityAuditTests|audit-scenes\.sh|scroll-bench\.sh|\be2e\.sh|-only-testing:/u;

export function validateApplePullRequestPath(appleText, mainSuiteText) {
  const apple = parseDocument(appleText, { uniqueKeys: true }).toJS() ?? {};
  const suite = parseDocument(mainSuiteText, { uniqueKeys: true }).toJS() ?? {};
  assert(
    apple.on?.push === undefined,
    "APPLE_PULL_REQUEST_PATH apple.yml must not run on pushes to main; main-iphone.yml tests merged code (ADR 0373)",
  );
  const iphone = apple.jobs?.iphone;
  assert(
    onlyForPullRequests(iphone),
    "APPLE_PULL_REQUEST_PATH apple/iphone is the check in front of a merge and runs only on pull requests (ADR 0373)",
  );
  for (const step of iphone.steps ?? []) {
    assert(
      !wholeSuiteWork.test(String(step.run)),
      `APPLE_PULL_REQUEST_PATH apple/iphone step "${step.name}" runs part of the whole iPhone suite before the merge; before a merge only the tests a pull request adds or changes run, through iphone-suite.mjs --units (ADR 0373)`,
    );
    assert(
      !/\b(?:always|cancelled)\(\)/u.test(String(step.if ?? "")) &&
        (!/\bfailure\(\)/u.test(String(step.if ?? "")) || step.uses !== undefined),
      `APPLE_PULL_REQUEST_PATH apple/iphone step "${step.name}" still runs after an earlier step failed; only uploads may (ADR 0373)`,
    );
  }
  assert(
    (suite.on?.push?.branches ?? []).includes("main") &&
      Object.values(suite.jobs ?? {}).some((job) =>
        (job.steps ?? []).some((step) => /iphone-suite\.mjs/u.test(String(step.run))),
      ),
    "APPLE_PULL_REQUEST_PATH nothing runs the whole iPhone suite: pull requests skip it, so main-iphone.yml must run it on every push to main (ADR 0373)",
  );
}

export function inspectTestSource(source, filename) {
  const ast = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    filename.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  assert(ast.parseDiagnostics.length === 0, `Invalid test syntax: ${filename}`);
  const globals = new Map(["describe", "suite", "it", "test"].map((name) => [name, [name]]));
  const options = { noLib: true, noResolve: true, allowJs: true };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name) => (name === filename ? ast : undefined);
  const checker = ts.createProgram([filename], options, host).getTypeChecker();
  const unitFile = /\.unit\.test\.[cm]?[jt]sx?$/u.test(filename);
  const roots = new Map();
  const namespaces = new Set();
  const rootNames = new Set(globals.keys());
  const importedNames = new Map();
  const namespaceModules = new Map();
  for (const statement of ast.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    const module = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) {
      namespaceModules.set(checker.getSymbolAtLocation(bindings.name), module);
      if (module === "vitest") {
        namespaces.add(checker.getSymbolAtLocation(bindings.name));
        rootNames.add(bindings.name.text);
      }
    }
    if (bindings && ts.isNamedImports(bindings))
      for (const item of bindings.elements) {
        const imported = item.propertyName?.text ?? item.name.text;
        importedNames.set(checker.getSymbolAtLocation(item.name), {
          module,
          name: imported,
        });
        if (module === "vitest" && ["describe", "suite", "it", "test"].includes(imported)) {
          roots.set(checker.getSymbolAtLocation(item.name), [imported]);
          rootNames.add(item.name.text);
        }
      }
  }
  const chain = (node) => {
    if (ts.isIdentifier(node)) {
      if (!rootNames.has(node.text)) return [];
      const symbol = checker.getSymbolAtLocation(node);
      return symbol
        ? (roots.get(symbol) ?? (namespaces.has(symbol) ? ["vitest"] : []))
        : (globals.get(node.text) ?? []);
    }
    if (ts.isCallExpression(node) || ts.isParenthesizedExpression(node))
      return chain(node.expression);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const parent = chain(node.expression);
      const name = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isStringLiteral(node.argumentExpression)
          ? node.argumentExpression.text
          : "<dynamic>";
      if (
        parent.length === 1 &&
        parent[0] === "vitest" &&
        !["describe", "suite", "it", "test", "<dynamic>"].includes(name)
      )
        return [];
      return parent.length ? [...parent, name] : [];
    }
    return [];
  };
  const propertyName = (node) =>
    ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isStringLiteral(node.argumentExpression)
        ? node.argumentExpression.text
        : undefined;
  const vitestPath = (node) => {
    if (ts.isParenthesizedExpression(node)) return vitestPath(node.expression);
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const imported = symbol && importedNames.get(symbol);
      if (imported?.module === "vitest") return [imported.name];
      if (symbol && namespaces.has(symbol)) return ["vitest"];
      return [];
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const parent = vitestPath(node.expression);
      const name = propertyName(node);
      if (!parent.length || name === undefined) return [];
      if (parent.length === 1 && parent[0] === "vitest" && name !== "vi") return [];
      return [...parent, name];
    }
    return [];
  };
  const moduleMember = (expression) => {
    if (ts.isIdentifier(expression))
      return importedNames.get(checker.getSymbolAtLocation(expression));
    if (ts.isPropertyAccessExpression(expression)) {
      const module = namespaceModules.get(checker.getSymbolAtLocation(expression.expression));
      return module ? { module, name: expression.name.text } : undefined;
    }
    return undefined;
  };
  const numericLiteral = (node) => {
    if (ts.isNumericLiteral(node)) return Number(node.text.replaceAll("_", ""));
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
      const value = numericLiteral(node.operand);
      return value === null ? null : -value;
    }
    return null;
  };
  const timerDelayIndex = (expression) => {
    if (ts.isIdentifier(expression)) {
      const member = moduleMember(expression);
      if (member?.module === "node:timers/promises" && member.name === "setTimeout") return 0;
      if (expression.text !== "setTimeout") return null;
      return !member || member.module === "node:timers" ? 1 : null;
    }
    if (ts.isPropertyAccessExpression(expression) && expression.name.text === "setTimeout") {
      if (
        ts.isIdentifier(expression.expression) &&
        ["globalThis", "window"].includes(expression.expression.text)
      )
        return 1;
      const module = namespaceModules.get(checker.getSymbolAtLocation(expression.expression));
      if (module === "node:timers/promises") return 0;
      if (module === "node:timers") return 1;
    }
    return null;
  };
  const listenPort = (node) => {
    if (
      !ts.isCallExpression(node) ||
      !ts.isPropertyAccessExpression(node.expression) ||
      node.expression.name.text !== "listen" ||
      !node.arguments.length
    )
      return null;
    const [first] = node.arguments;
    const port = numericLiteral(first);
    if (port !== null) return port;
    if (!ts.isObjectLiteralExpression(first)) return null;
    for (const property of first.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const name =
        ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
          ? property.name.text
          : "";
      if (name === "port") return numericLiteral(property.initializer);
    }
    return null;
  };
  const initializers = new Map();
  const collectInitializers = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name))
      initializers.set(checker.getSymbolAtLocation(node.name), node.initializer);
    ts.forEachChild(node, collectInitializers);
  };
  collectInitializers(ast);
  const textualPath = (node, seen = new Set()) => {
    if (ts.isParenthesizedExpression(node)) return textualPath(node.expression, seen);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isNewExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === "URL")
        return node.arguments?.length ? textualPath(node.arguments[0], seen) : null;
      return null;
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const member = moduleMember(callee);
      if (member?.module === "node:path" && ["join", "resolve"].includes(member.name)) {
        const parts = node.arguments.map((argument) => textualPath(argument, seen));
        return parts.every((part) => part !== null) ? parts.join("/") : null;
      }
      if (ts.isIdentifier(callee) && callee.text === "fileURLToPath" && node.arguments.length === 1)
        return textualPath(node.arguments[0], seen);
      return null;
    }
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const initializer = symbol && initializers.get(symbol);
      if (!initializer || seen.has(symbol)) return null;
      seen.add(symbol);
      return textualPath(initializer, seen);
    }
    return null;
  };
  const readsSource = (expression) => {
    const member = moduleMember(expression);
    return Boolean(
      member &&
        (member.module === "node:fs" || member.module === "node:fs/promises") &&
        (member.name === "readFile" || member.name === "readFileSync"),
    );
  };
  const modifiers = [];
  const recordModifier = (name, node) => {
    if (["only", "skip", "todo", "skipIf", "runIf", "<dynamic>"].includes(name))
      modifiers.push({
        modifier: name,
        line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1,
      });
  };
  const bind = (binding, names) => {
    if (ts.isIdentifier(binding)) {
      roots.set(checker.getSymbolAtLocation(binding), names);
      rootNames.add(binding.text);
      return;
    }
    if (!ts.isObjectBindingPattern(binding)) return;
    for (const element of binding.elements) {
      const property = element.propertyName ?? element.name;
      const name =
        ts.isIdentifier(property) || ts.isStringLiteral(property) ? property.text : "<dynamic>";
      recordModifier(name, element);
      bind(element.name, [...names, name]);
    }
  };
  const resetAliases = new Set();
  const findAliases = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const value = node.initializer;
      const names = chain(value);
      if (names.length) bind(node.name, names);
      else if (ts.isConditionalExpression(value)) {
        const whenTrue = chain(value.whenTrue);
        const whenFalse = chain(value.whenFalse);
        if (whenTrue.length || whenFalse.length)
          bind(node.name, whenTrue.length ? whenTrue : whenFalse);
      }
      if (ts.isObjectBindingPattern(node.name) && vitestPath(value).join(".") === "vi")
        for (const element of node.name.elements) {
          const property = element.propertyName ?? element.name;
          const name =
            ts.isIdentifier(property) || ts.isStringLiteral(property) ? property.text : "";
          if (name === "resetModules" && ts.isIdentifier(element.name))
            resetAliases.add(element.name.text);
        }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      const names = chain(node.right);
      if (names.length) bind(node.left, names);
    }
    ts.forEachChild(node, findAliases);
  };
  findAliases(ast);
  const emptySuites = [];
  const hygiene = [];
  let declarations = 0;
  const recordHygiene = (kind, node) =>
    hygiene.push({
      kind,
      line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1,
    });
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const names = chain(node);
      const modifier = names.at(-1);
      if (["only", "skip", "todo", "skipIf", "runIf", "<dynamic>"].includes(modifier))
        modifiers.push({
          modifier,
          line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1,
        });
    }
    if (ts.isCallExpression(node)) {
      const names = chain(node.expression);
      const called = vitestPath(node.expression);
      if (called.at(-2) === "vi" && called.at(-1) === "resetModules")
        recordHygiene("module-reset", node);
      if (ts.isIdentifier(node.expression) && resetAliases.has(node.expression.text))
        recordHygiene("module-reset", node);
      const timerDelay = timerDelayIndex(node.expression);
      if (timerDelay !== null && node.arguments.length > timerDelay) {
        const delay = numericLiteral(node.arguments[timerDelay]);
        if (delay !== null && delay >= 100) recordHygiene("real-wait", node);
      }
      const port = listenPort(node);
      if (port !== null && port > 0) recordHygiene("fixed-port", node);
      if (unitFile && readsSource(node.expression) && node.arguments.length) {
        const target = textualPath(node.arguments[0]);
        if (target && /(?:^|\/)src\/.*\.[cm]?[jt]sx?$/u.test(target))
          recordHygiene("production-source-read", node);
      }
      const callback = node.arguments.findLast(
        (argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument),
      );
      if (names.length && node.arguments.length >= 2 && callback) {
        declarations += 1;
        if (
          ["describe", "suite"].some((name) => names.includes(name)) &&
          ts.isBlock(callback.body) &&
          callback.body.statements.length === 0
        )
          emptySuites.push(ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  hygiene.sort(
    (left, right) =>
      left.line - right.line || (left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0),
  );
  return { declarations, modifiers, emptySuites, hygiene };
}

export function validateTestPlacement(files, coveragePolicy) {
  for (const filename of files)
    if (/(?:\.test|\.spec|\.type-test)\.[cm]?[jt]sx?$/u.test(filename))
      assert(
        !inCoverageScope(filename, coveragePolicy),
        `Test file overlaps production coverage: ${filename}; move it to the workspace test directory`,
      );
}

export function planTestInventory(policy, files) {
  validatePolicy(policy);
  unique(files, "inventory file");
  const tests = files.filter((file) => /(?:\.test|\.spec|\.type-test)\.[cm]?[jt]sx?$/u.test(file));
  const counts = Object.fromEntries(policy.testProjects.map((project) => [project.id, 0]));
  const registered = new Map(policy.registeredTests.map((entry) => [entry.path, entry]));
  for (const registration of policy.registeredTests)
    assert(tests.includes(registration.path), `Stale test registration: ${registration.path}`);
  const entries = [];
  for (const filename of tests) {
    const owners = policy.testProjects.filter(
      (project) =>
        project.include.some((glob) => path.matchesGlob(filename, glob)) &&
        !project.exclude.some((glob) => path.matchesGlob(filename, glob)),
    );
    const registration = registered.get(filename);
    assert(
      owners.length + Number(Boolean(registration)) === 1,
      `Test requires exactly one owner: ${filename}`,
    );
    if (owners.length) counts[owners[0].id] += 1;
    entries.push({ filename, registration });
  }
  for (const [id, count] of Object.entries(counts)) assert(count > 0, `Empty project: ${id}`);
  return { files: tests.length, projects: counts, entries };
}

export function validateTestFileSource(source, filename, registration) {
  if (registration?.kind === "type-check") return;
  const inspection = inspectTestSource(source, filename);
  assert(inspection.declarations > 0, `No executable test declarations: ${filename}`);
  assert(inspection.emptySuites.length === 0, `Empty suite: ${filename}`);
  for (const { modifier, line } of inspection.modifiers) {
    assert(
      modifier !== "only" &&
        modifier !== "<dynamic>" &&
        registration?.allowedModifiers.includes(modifier),
      `Forbidden test modifier ${modifier}: ${filename}:${line}`,
    );
  }
  return inspection;
}

export function validateTestInventory(policy, files, readSource) {
  const { entries, ...inventory } = planTestInventory(policy, files);
  const findings = [];
  for (const { filename, registration } of entries) {
    if (registration?.kind === "type-check") continue;
    const inspection = validateTestFileSource(readSource(filename), filename, registration);
    for (const finding of inspection.hygiene) findings.push({ path: filename, ...finding });
  }
  findings.sort(
    (left, right) =>
      (left.path < right.path ? -1 : left.path > right.path ? 1 : 0) ||
      left.line - right.line ||
      (left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0),
  );
  return { ...inventory, findings };
}

const testHygieneKinds = ["fixed-port", "module-reset", "production-source-read", "real-wait"];
const testHygieneModeRank = { report: 0, enforce: 1 };
const testHygieneAdvice = {
  "fixed-port": "listen on port 0 and read the assigned port instead of a fixed one",
  "module-reset": "load the module once at file scope and reset the state it holds",
  "production-source-read": "assert the public behaviour instead of reading production source text",
  "real-wait": "await the condition or use fake timers instead of a real wait of 100 ms or more",
};
const baselineInvalid = (reason) => new Error(`TEST_HYGIENE_BASELINE_INVALID:${reason}`);
const compareHygieneEntries = (left, right) =>
  left.path !== right.path
    ? left.path < right.path
      ? -1
      : 1
    : left.kind !== right.kind
      ? left.kind < right.kind
        ? -1
        : 1
      : 0;

export function parseTestHygieneBaseline(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw baselineInvalid("not an object");
  if (value.schemaVersion !== 1) throw baselineInvalid("schemaVersion");
  if (!Object.hasOwn(testHygieneModeRank, value.mode ?? ""))
    throw baselineInvalid(`mode ${value.mode}`);
  if (!Array.isArray(value.entries)) throw baselineInvalid("entries");
  const entries = value.entries.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw baselineInvalid("entry");
    if (!safeRelativePath(entry.path)) throw baselineInvalid(`path ${entry.path}`);
    if (!testHygieneKinds.includes(entry.kind)) throw baselineInvalid(`kind ${entry.kind}`);
    if (!Number.isInteger(entry.count) || entry.count < 1)
      throw baselineInvalid(`count ${entry.path} ${entry.kind}`);
    return { path: entry.path, kind: entry.kind, count: entry.count };
  });
  const keys = entries.map((entry) => `${entry.path}\u0000${entry.kind}`);
  if (new Set(keys).size !== keys.length) throw baselineInvalid("duplicate entry");
  for (let index = 1; index < entries.length; index += 1)
    if (compareHygieneEntries(entries[index - 1], entries[index]) >= 0)
      throw baselineInvalid("entries must be sorted by path and kind");
  return { schemaVersion: 1, mode: value.mode, entries };
}

export function resolveTestHygieneBaseline({
  root = repositoryRoot,
  base = "HEAD",
  baselinePath = "ci/test-hygiene-baseline.json",
} = {}) {
  assert(/^(?:[a-f0-9]{40}|HEAD)$/u.test(base), "Hygiene base must be HEAD or a full commit SHA");
  assert(safeRelativePath(baselinePath), "Hygiene baseline path must be relative");
  const git = (args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const baseSha = git(["rev-parse", "--verify", `${base}^{commit}`]).trim();
  const present = git(["ls-tree", "-r", "--name-only", baseSha, "--", baselinePath])
    .split("\n")
    .includes(baselinePath);
  if (!present) return { baseline: null, baseSha, initialization: true };
  return {
    baseline: parseTestHygieneBaseline(JSON.parse(git(["show", `${baseSha}:${baselinePath}`]))),
    baseSha,
    initialization: false,
  };
}

export function evaluateTestHygiene({ findings, workspace, accepted }) {
  const baseline = parseTestHygieneBaseline(workspace);
  const acceptedBaseline =
    accepted === null || accepted === undefined ? null : parseTestHygieneBaseline(accepted);
  const observed = new Map();
  for (const finding of findings) {
    const key = `${finding.path}\u0000${finding.kind}`;
    const entry = observed.get(key);
    if (entry) {
      entry.count += 1;
      entry.lines.push(finding.line);
    } else
      observed.set(key, {
        path: finding.path,
        kind: finding.kind,
        count: 1,
        lines: [finding.line],
      });
  }
  const violations = [];
  const entries = new Map(
    baseline.entries.map((entry) => [`${entry.path}\u0000${entry.kind}`, entry]),
  );
  const acceptedEntries = acceptedBaseline
    ? new Map(acceptedBaseline.entries.map((entry) => [`${entry.path}\u0000${entry.kind}`, entry]))
    : null;
  for (const [key, entry] of entries) {
    const current = observed.get(key);
    const count = current?.count ?? 0;
    if (count > entry.count)
      violations.push({
        code: "TEST_HYGIENE_EXCESS",
        message: `TEST_HYGIENE_EXCESS: ${entry.path}:${current.lines[entry.count]} ${entry.kind} has ${count} findings but the baseline allows ${entry.count}; ${testHygieneAdvice[entry.kind]}`,
      });
    else if (count < entry.count)
      violations.push({
        code: "TEST_HYGIENE_STALE",
        message: `TEST_HYGIENE_STALE: ${entry.path} ${entry.kind} baseline is ${entry.count} but ${count} remain; lower the entry to ${count}`,
      });
    if (!acceptedEntries) continue;
    const acceptedEntry = acceptedEntries.get(key);
    if (!acceptedEntry)
      violations.push({
        code: "TEST_HYGIENE_UNACCEPTED",
        message: `TEST_HYGIENE_UNACCEPTED: ${entry.path} ${entry.kind} is not in the baseline at the accepted base commit; a baseline entry can never be added, remove the finding instead`,
      });
    else if (entry.count > acceptedEntry.count)
      violations.push({
        code: "TEST_HYGIENE_RAISED",
        message: `TEST_HYGIENE_RAISED: ${entry.path} ${entry.kind} baseline is ${entry.count} but the accepted base allows ${acceptedEntry.count}`,
      });
  }
  for (const [key, current] of observed) {
    if (entries.has(key)) continue;
    violations.push({
      code: "TEST_HYGIENE_UNACCEPTED",
      message: `TEST_HYGIENE_UNACCEPTED: ${current.path}:${current.lines[0]} ${current.kind} has ${current.count} findings and no baseline entry; ${testHygieneAdvice[current.kind]}`,
    });
  }
  if (
    acceptedBaseline &&
    testHygieneModeRank[baseline.mode] < testHygieneModeRank[acceptedBaseline.mode]
  )
    violations.push({
      code: "TEST_HYGIENE_MODE_WEAKENED",
      message: `TEST_HYGIENE_MODE_WEAKENED: workspace mode ${baseline.mode} is weaker than ${acceptedBaseline.mode} at the accepted base commit`,
    });
  return { baseline, violations, findings };
}

export function validateTestHygiene({
  root = repositoryRoot,
  base = "HEAD",
  findings,
  baselinePath = "ci/test-hygiene-baseline.json",
  write = (line) => process.stderr.write(line),
}) {
  const accepted = resolveTestHygieneBaseline({ root, base, baselinePath });
  let workspace;
  try {
    workspace = parseTestHygieneBaseline(
      JSON.parse(readFileSync(path.join(root, baselinePath), "utf8")),
    );
  } catch (error) {
    if (error instanceof SyntaxError) throw baselineInvalid(`syntax ${error.message}`);
    if (error?.code === "ENOENT") throw new Error(`TEST_HYGIENE_BASELINE_MISSING:${baselinePath}`);
    throw error;
  }
  const evaluation = evaluateTestHygiene({
    findings,
    workspace,
    accepted: accepted.baseline,
  });
  const count = (code) =>
    evaluation.violations.filter((violation) => violation.code === code).length;
  const summary =
    `TEST_HYGIENE_SUMMARY records=${workspace.entries.length} findings=${findings.length} ` +
    `excess=${count("TEST_HYGIENE_EXCESS")} stale=${count("TEST_HYGIENE_STALE")} ` +
    `unaccepted=${count("TEST_HYGIENE_UNACCEPTED")} raised=${count("TEST_HYGIENE_RAISED")} ` +
    `mode=${workspace.mode} accepted=${accepted.initialization ? "initializing" : accepted.baseSha.slice(0, 7)}`;
  for (const finding of findings)
    write(`TEST_HYGIENE_FINDING ${finding.path}:${finding.line} ${finding.kind}\n`);
  for (const violation of evaluation.violations) write(`${violation.message}\n`);
  write(`${summary}\n`);
  if (workspace.mode === "enforce" && evaluation.violations.length > 0)
    throw new Error(evaluation.violations.map((violation) => violation.message).join("\n"));
  return { ...evaluation, summary };
}

export function withoutRetiredE2eProject(policy) {
  if (!policy?.testProjects?.some((project) => project.id === "e2e")) return policy;
  return {
    ...policy,
    testProjects: policy.testProjects.filter((project) => project.id !== "e2e"),
  };
}

export function resolvePolicySource({
  root = repositoryRoot,
  base = "HEAD",
  policyPath = "ci/policy.json",
  coveragePath = "ci/coverage-policy.json",
} = {}) {
  assert(/^(?:[a-f0-9]{40}|HEAD)$/u.test(base), "Policy base must be HEAD or a full commit SHA");
  assert(
    safeRelativePath(policyPath) && safeRelativePath(coveragePath),
    "Policy source paths must be relative",
  );
  const git = (args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const baseSha = git(["rev-parse", "--verify", `${base}^{commit}`]).trim();
  const paths = git(["ls-tree", "-r", "--name-only", baseSha, "--", policyPath, coveragePath])
    .trim()
    .split("\n")
    .filter(Boolean);
  const hasPolicy = paths.includes(policyPath);
  const hasCoverage = paths.includes(coveragePath);
  assert(
    hasPolicy === hasCoverage,
    "Damaged accepted policy: exactly one of policy and coverage exists at base",
  );
  const proposedBytes = readFileSync(path.join(root, policyPath), "utf8");
  const bytes = hasPolicy ? git(["show", `${baseSha}:${policyPath}`]) : proposedBytes;
  const { events, checks } = JSON.parse(proposedBytes);
  const policy = validatePolicy({
    ...withoutRetiredE2eProject(JSON.parse(bytes)),
    events,
    checks,
  });
  const coverage = hasCoverage ? JSON.parse(git(["show", `${baseSha}:${coveragePath}`])) : null;
  assert(
    !hasCoverage || (coverage && typeof coverage === "object" && !Array.isArray(coverage)),
    "Damaged coverage policy at base",
  );
  if (hasCoverage) {
    validateRecord("CoveragePolicy", coverage);
    assert(coverage.baseline !== null, "Accepted coverage policy has no measured baseline");
  }
  return {
    policy: hasPolicy ? admitFromProposal(root, policyPath, policy, baseSha) : policy,
    policySha256: sha256(bytes),
    coverage,
    baseSha,
    initialization: !hasPolicy,
  };
}

export function validateToolchain(policy, lock, packageManifest) {
  assert(lock.schemaVersion === 1, "Unknown toolchain schema");
  assert(/^\d+\.\d+\.\d+$/u.test(lock.node?.baseline), "Node version must be exact");
  assert(
    packageManifest.packageManager === `npm@${lock.npm?.version}`,
    "npm identity differs from toolchain",
  );
  for (const check of policy.checks)
    for (const member of check.members)
      assert(member.node === lock.node.baseline, `Node identity drift: ${check.id}`);
  assert(Array.isArray(lock.actions) && lock.actions.length > 0, "No locked Actions");
  unique(
    lock.actions.map((action) => action.repository),
    "locked Action",
  );
  for (const action of lock.actions)
    assert(
      /^[a-f0-9]{40}$/u.test(action.sha) && action.version && action.license,
      `Invalid Action lock: ${action.repository}`,
    );
  return true;
}

export function validateInstallScriptReviews(toolchainLock, packageLock) {
  const packages = packageLock?.packages ?? {};
  const reviews = toolchainLock?.nativeDependencies ?? [];
  for (const review of reviews) {
    const locked = packages[review.path];
    assert(locked, `Install-script review for a package missing from package-lock: ${review.path}`);
    assert(
      locked.version === review.version,
      `Install-script review version differs from package-lock: ${review.path}`,
    );
    assert(
      locked.hasInstallScript === true,
      `Install-script review for a package without install script: ${review.path}`,
    );
    assert(
      review.name === review.path.slice(review.path.lastIndexOf("node_modules/") + 13),
      `Install-script review name differs from its path: ${review.path}`,
    );
  }
  const reviewed = new Set(reviews.map((review) => review.path));
  for (const [packagePath, locked] of Object.entries(packages))
    if (locked.hasInstallScript === true)
      assert(reviewed.has(packagePath), `Install script is not reviewed: ${packagePath}`);
  return true;
}

export function admitNewQualificationTests(accepted, proposed, baseFiles) {
  const known = new Set(accepted.registeredTests.map((entry) => entry.path));
  const base = new Set(baseFiles);
  const proposedIntegration = proposed.testProjects.find((project) => project.id === "integration");
  const admitted = proposed.registeredTests.filter(
    (entry) =>
      entry.kind === "qualification" &&
      !known.has(entry.path) &&
      !base.has(entry.path) &&
      proposedIntegration?.exclude.includes(entry.path),
  );
  if (!admitted.length) return accepted;
  const widened = structuredClone(accepted);
  widened.registeredTests.push(...structuredClone(admitted));
  const integration = widened.testProjects.find((project) => project.id === "integration");
  for (const entry of admitted)
    if (!integration.exclude.includes(entry.path)) integration.exclude.push(entry.path);
  return validatePolicy(widened);
}

const RETIRABLE_TEST_KINDS = new Set(["qualification", "child-fixture"]);

export function retireDeletedRegisteredTests(accepted, proposed, headFiles) {
  const kept = new Set(proposed.registeredTests.map((entry) => entry.path));
  const present = new Set(headFiles);
  const proposedIntegration = proposed.testProjects.find((project) => project.id === "integration");
  const retired = accepted.registeredTests
    .filter(
      (entry) =>
        RETIRABLE_TEST_KINDS.has(entry.kind) &&
        !kept.has(entry.path) &&
        !present.has(entry.path) &&
        !proposedIntegration?.exclude.includes(entry.path),
    )
    .map((entry) => entry.path);
  if (!retired.length) return accepted;
  const narrowed = structuredClone(accepted);
  narrowed.registeredTests = narrowed.registeredTests.filter(
    (entry) => !retired.includes(entry.path),
  );
  const integration = narrowed.testProjects.find((project) => project.id === "integration");
  integration.exclude = integration.exclude.filter((entry) => !retired.includes(entry));
  return validatePolicy(narrowed);
}

function headTrackedFiles(root) {
  return execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}

function admitFromProposal(root, policyPath, accepted, baseSha) {
  let proposed;
  try {
    proposed = validatePolicy(JSON.parse(readFileSync(path.join(root, policyPath), "utf8")));
  } catch {
    return accepted;
  }
  return retireDeletedRegisteredTests(
    admitNewQualificationTests(accepted, proposed, baseTrackedFiles(root, baseSha)),
    proposed,
    headTrackedFiles(root),
  );
}

export function baseTrackedFiles(root, baseSha) {
  return execFileSync("git", ["ls-tree", "-r", "--name-only", "-z", baseSha], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}

export const VITEST_EXIT_TRACE = "scripts/ci/vitest-exit-trace.mjs";
export const VITEST_MIGRATION_BUDGET = "scripts/ci/vitest-migration-budget.mjs";
const migrationBudgetProjects = new Set([
  "unit",
  "contracts",
  "e2e",
  "pi-compat",
  "admin-cli",
  "node-services",
  "workspace-scaffolds",
]);

export function validateVitestProjects(policy, config) {
  validatePolicy(policy);
  const root = config?.test;
  assert(root && Array.isArray(root.projects), "Vitest must declare literal project objects");
  assert(
    root.allowOnly === false && !root.passWithNoTests && (root.retry ?? 0) === 0,
    "Vitest root must not hide empty projects or retry failures",
  );
  const projects = new Map();
  const aliases = new Set(["browser", "admin-cli", "node-services", "workspace-scaffolds"]);
  for (const entry of root.projects) {
    assert(
      entry && typeof entry === "object" && entry.test && typeof entry.test.name === "string",
      "Dynamic or unnamed Vitest project",
    );
    const test = entry.test;
    assert(!projects.has(test.name), `Duplicate Vitest project: ${test.name}`);
    assert(
      test.allowOnly !== true && !test.passWithNoTests && (test.retry ?? root.retry ?? 0) === 0,
      `Vitest project can hide failure: ${test.name}`,
    );
    assert(
      !test.testNamePattern &&
        !test.only &&
        (test.setupFiles ?? []).every((file) =>
          [VITEST_EXIT_TRACE, VITEST_MIGRATION_BUDGET].includes(file),
        ),
      `Unexpected test selection or setup: ${test.name}`,
    );
    assert(
      (test.setupFiles ?? []).includes(VITEST_MIGRATION_BUDGET) ===
        migrationBudgetProjects.has(test.name),
      `TEST_MIGRATION_BUDGET_NOT_ENFORCED Vitest project must load ${VITEST_MIGRATION_BUDGET} exactly when its tests keep the 5 second limit: ${test.name}`,
    );
    projects.set(test.name, test);
  }
  const expected = [
    ...policy.testProjects,
    ...policy.registeredTests
      .filter((test) => test.kind === "qualification")
      .map((test) => ({
        id: test.project,
        include: [test.path],
        exclude: [],
        fileParallelism: false,
      })),
  ];
  for (const required of expected) {
    const actual = projects.get(required.id);
    assert(actual, `Missing Vitest project: ${required.id}`);
    assert(
      sameSet(actual.include ?? [], required.include) &&
        sameSet(actual.exclude ?? [], required.exclude),
      `Vitest file selection differs from policy: ${required.id}`,
    );
    assert(
      (actual.fileParallelism ?? root.fileParallelism ?? true) === required.fileParallelism,
      `Vitest file parallelism differs from policy: ${required.id}`,
    );
    assert(actual.environment === "node", `Vitest environment differs from policy: ${required.id}`);
    assert(
      (actual.sequence?.groupOrder ?? root.sequence?.groupOrder ?? 0) ===
        (required.id === "integration" ? 1 : 0),
      `Vitest scheduling group differs from policy: ${required.id}`,
    );
    if (required.id === "integration") {
      assert(
        actual.maxWorkers === testWorkerCount(required),
        "Vitest integration worker count differs from policy",
      );
      assert(
        (actual.isolate ?? root.isolate ?? true) === true,
        "Vitest integration files must remain isolated",
      );
    }
  }
  for (const id of projects.keys())
    assert(
      expected.some((project) => project.id === id) || aliases.has(id),
      `Unknown Vitest project: ${id}`,
    );
  return {
    projects: expected.length,
    aliases: [...projects.keys()].filter((id) => aliases.has(id)),
  };
}

export const policyParts = ["workflows", "tests"];

export function validateWorkflowsAgainstPolicy({ root, source, proposed }) {
  const lock = readJson(path.join(root, "ci/toolchain-lock.json"));
  validateToolchain(proposed, lock, readJson(path.join(root, "package.json")));
  validateInstallScriptReviews(lock, readJson(path.join(root, "package-lock.json")));
  const workflow = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  validateWorkflow(proposed, workflow, lock);
  validateWorkflow(source.policy, workflow, lock);
  validateQualityWorkflow(
    readJson(path.join(root, "ci/quality-policy.json")),
    readFileSync(path.join(root, ".github/workflows/quality.yml"), "utf8"),
    lock,
  );
  const workflowDirectory = path.join(root, ".github/workflows");
  const appleWorkflow = readFileSync(path.join(workflowDirectory, "apple.yml"), "utf8");
  validateAppleMacSlots(appleWorkflow);
  validateAppleStepBudgets(appleWorkflow);
  const mainSuiteWorkflow = readFileSync(path.join(workflowDirectory, "main-iphone.yml"), "utf8");
  validateAppleE2eBudget(
    mainSuiteWorkflow,
    readJson(path.join(root, "test/tooling/fixtures/apple-e2e-step-minutes.json")),
  );
  validateAppleAuditSchedule(mainSuiteWorkflow, { "apple.yml": appleWorkflow });
  validateApplePullRequestPath(appleWorkflow, mainSuiteWorkflow);
  validateMacReleaseNightly(readFileSync(path.join(workflowDirectory, "mac-release.yml"), "utf8"));
  const workflows = Object.fromEntries(
    readdirSync(workflowDirectory)
      .filter((name) => /\.ya?ml$/u.test(name))
      .sort()
      .map((name) => [name, readFileSync(path.join(workflowDirectory, name), "utf8")]),
  );
  validateHostedRunners(workflows);
  validateManualMacRunsSupersede(workflows);
  validateJobPackages(workflows, (file) => {
    const absolute = path.join(root, file);
    return existsSync(absolute) ? readFileSync(absolute, "utf8") : undefined;
  });
  validateCacheSaves(workflows);
  validateDraftRounds(workflows);
  validateReplacedRounds(workflows);
  validateJobBudgets(workflows, readJson(path.join(root, "ci/speed-budgets.json")).preMergeMinutes);
  validateCheckoutStalls(workflows);
  validateCheckoutRetries(workflows);
}

export async function validateTestsAgainstPolicy({ root, source, proposed }) {
  const vitest = await import(pathToFileURL(path.join(root, "vitest.workspace.ts")).href);
  validateVitestProjects(proposed, vitest.default);
  validateVitestProjects(source.policy, vitest.default);
  const files = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
  validateTestPlacement(files, readJson(path.join(root, "ci/coverage-policy.json")));
  if (source.coverage) validateTestPlacement(files, source.coverage);
  const { findings, ...inventory } = validateTestInventory(
    source.policy,
    [...new Set(files)],
    (file) => readFileSync(path.join(root, file), "utf8"),
  );
  validateTestHygiene({ root, base: source.baseSha, findings });
  return inventory;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArguments(argv, ["--base", "--root", "--part"]);
  const root = path.resolve(args["--root"] ?? repositoryRoot);
  const parts = args["--part"] === undefined ? policyParts : [args["--part"]];
  assert(
    parts.every((part) => policyParts.includes(part)),
    `CI_POLICY_PART_UNKNOWN: ${parts.join(",")}`,
  );
  const source = resolvePolicySource({ root, base: args["--base"] ?? "HEAD" });
  const proposed = validatePolicy(readJson(path.join(root, "ci/policy.json")));
  if (parts.includes("workflows")) validateWorkflowsAgainstPolicy({ root, source, proposed });
  const inventory = parts.includes("tests")
    ? await validateTestsAgainstPolicy({ root, source, proposed })
    : {};
  const result = {
    status: "passed",
    parts,
    baseSha: source.baseSha,
    initialization: source.initialization,
    policySha256: source.policySha256,
    toolchainSha256: fileSha256(path.join(root, "ci/toolchain-lock.json")),
    ...inventory,
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
