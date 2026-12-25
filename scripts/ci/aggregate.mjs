import { memberProjects, validatePolicy } from "./check-policy.mjs";
import {
  contextIdentity,
  deferredMembers,
  expectedMembers,
  identityDiffers,
  identityFields,
  memberId,
  safeRelativePath,
  validateRecord,
} from "./contracts.mjs";

const countsProblems = (counts) => {
  const problems = [];
  if (counts.files < 1 || counts.executed < 1) problems.push("No actual files or executed units");
  if (counts.executed !== counts.passed + counts.failed)
    problems.push("Executed count contradicts passed/failed counts");
  if (counts.failed !== 0 || counts.skipped !== 0)
    problems.push("Failed or skipped units are not a complete success");
  return problems;
};

export function aggregate({ policy, context, needs, reports, toolchainLock }) {
  validatePolicy(policy);
  validateRecord("Context", context);
  if (!policy.events.includes(context.event)) throw new Error("CI_EVENT_UNSUPPORTED");
  if (!toolchainLock?.node?.baseline || !toolchainLock?.npm?.version)
    throw new Error("Missing expected toolchain identity");
  const expected = expectedMembers(policy, context.event);
  const deferred = deferredMembers(policy, context.event).map(({ id }) => id);
  const byId = new Map(expected.map((entry) => [entry.id, entry]));
  const failures = [];
  const observed = [];
  const entries = new Map();
  const fail = (checkId, matrixKey, source, reason) =>
    failures.push({ checkId, matrixKey, source, reason });
  const expectedJobs = new Map(
    policy.checks
      .filter((check) => check.id !== "required")
      .map((check) => [
        check.id,
        expected.some((entry) => entry.check.id === check.id) ? "success" : "skipped",
      ]),
  );
  if (!needs || typeof needs !== "object" || Array.isArray(needs))
    fail("required", "default", "needs", "Missing or invalid needs data");
  else {
    for (const [id, result] of expectedJobs)
      if (needs[id]?.result !== result)
        fail(
          id,
          "*",
          "needs",
          `Upstream result is ${needs[id]?.result ?? "missing"}; only ${result} is accepted on ${context.event}`,
        );
    for (const id of Object.keys(needs))
      if (!expectedJobs.has(id)) fail(id, "*", "needs", "Unknown upstream job");
  }
  if (!Array.isArray(reports)) fail("required", "default", "reports", "Reports must be an array");
  for (const [index, envelope] of (Array.isArray(reports) ? reports : []).entries()) {
    const source =
      typeof envelope?.source === "string" && envelope.source
        ? envelope.source
        : `reports[${index}]`;
    let result;
    try {
      result = validateRecord("CheckResult", envelope?.result);
    } catch (error) {
      fail("unknown", "unknown", source, error.message);
      continue;
    }
    const { checkId, matrixKey } = result;
    const id = memberId(checkId, matrixKey);
    observed.push(id);
    const expectation = byId.get(id);
    if (!expectation) {
      fail(
        checkId,
        matrixKey,
        source,
        deferred.includes(id)
          ? `Matrix member does not run on ${context.event}`
          : "Unknown or substituted matrix member",
      );
      continue;
    }
    if (entries.has(id)) {
      fail(checkId, matrixKey, source, "Duplicate matrix member report");
      continue;
    }
    entries.set(id, { result, source });
    for (const field of identityFields)
      if (identityDiffers(result, context, field))
        fail(checkId, matrixKey, source, `Identity mismatch: ${field}`);
    if (result.status !== "passed")
      fail(checkId, matrixKey, source, `Terminal status is ${result.status}`);
    if (result.exitCode !== 0)
      fail(checkId, matrixKey, source, `Command exit code is ${result.exitCode}`);
    const { check, member } = expectation;
    for (const reason of countsProblems(result.counts)) fail(checkId, matrixKey, source, reason);
    for (const field of ["node", "os"])
      if (result.toolchain[field] !== member[field])
        fail(checkId, matrixKey, source, `Actual toolchain differs from matrix: ${field}`);
    if (![member.arch, member.alternateArch].includes(result.toolchain.arch))
      fail(checkId, matrixKey, source, "Actual toolchain differs from matrix: arch");
    if (result.toolchain.npm !== toolchainLock.npm.version)
      fail(checkId, matrixKey, source, "Actual npm differs from toolchain lock");
    if (result.toolchain.abi !== "127")
      fail(checkId, matrixKey, source, "Actual Node ABI differs from supported Node 22 ABI 127");
    const projectIds = result.projects.map((project) => project.id);
    if (new Set(projectIds).size !== projectIds.length)
      fail(checkId, matrixKey, source, "Duplicate project counts");
    if (
      JSON.stringify([...projectIds].sort()) !==
      JSON.stringify([...memberProjects(check, member)].sort())
    )
      fail(checkId, matrixKey, source, "Project count set differs from policy");
    for (const project of result.projects)
      for (const reason of countsProblems(project.counts))
        fail(checkId, matrixKey, source, `${project.id}: ${reason}`);
    if (result.projects.length)
      for (const field of ["files", "executed", "passed", "failed", "skipped"]) {
        const sum = result.projects.reduce((total, project) => total + project.counts[field], 0);
        if (result.counts[field] !== sum)
          fail(checkId, matrixKey, source, `Project totals contradict check ${field}`);
      }
    const reportPaths = new Set();
    for (const report of result.reports) {
      if (!safeRelativePath(report.path))
        fail(checkId, matrixKey, source, `Unsafe report path: ${report.path}`);
      if (reportPaths.has(report.path))
        fail(checkId, matrixKey, source, `Duplicate report path: ${report.path}`);
      reportPaths.add(report.path);
    }
    for (const kind of check.outputs)
      if (!result.reports.some((report) => report.kind === kind))
        fail(checkId, matrixKey, source, `Missing ${kind} output`);
    const artifactIds = new Set();
    for (const artifact of result.artifacts) {
      const artifactId = `${artifact.role}/${artifact.platform}`;
      if (artifactIds.has(artifactId))
        fail(checkId, matrixKey, source, `Duplicate artifact identity: ${artifactId}`);
      artifactIds.add(artifactId);
      if (
        !result.reports.some(
          (report) =>
            report.path === artifact.path &&
            report.kind === "artifact" &&
            report.sha256 === artifact.sha256,
        )
      )
        fail(checkId, matrixKey, source, "Artifact identity is not bound to verified report bytes");
    }
  }
  const missing = expected.filter(({ id }) => !entries.has(id)).map(({ id }) => id);
  for (const id of missing) {
    const { check, member } = byId.get(id);
    fail(check.id, member.key, "reports", "Missing required matrix member report");
  }
  for (const { check, member, id } of expected) {
    const entry = entries.get(id);
    if (!entry) continue;
    const { result, source } = entry;
    const produced = result.artifacts.filter(
      (artifact) => artifact.role === "produced" && artifact.platform === member.key,
    );
    if (check.id === "build" && (produced.length !== 1 || result.artifacts.length !== 1))
      fail(
        check.id,
        member.key,
        source,
        "Build must produce exactly one matching platform artifact",
      );
    if (check.id !== "build" && result.artifacts.length !== 0)
      fail(check.id, member.key, source, "Unexpected artifact claim");
  }
  const summary = {
    schemaVersion: 1,
    ...contextIdentity(context),
    status: failures.length ? "failed" : "passed",
    expected: expected.map(({ id }) => id),
    deferred,
    observed,
    missing,
    failures,
    checks: expected.map(({ check, member }) => {
      const reasons = failures
        .filter(
          (failure) =>
            failure.checkId === check.id && [member.key, "*"].includes(failure.matrixKey),
        )
        .map((failure) => failure.reason);
      return {
        checkId: check.id,
        matrixKey: member.key,
        status: reasons.length ? "failed" : "passed",
        reasons,
      };
    }),
  };
  return validateRecord("GateSummary", summary);
}
