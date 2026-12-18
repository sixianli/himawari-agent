import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { aggregate, readReportEnvelopes } from "../../scripts/ci/aggregate.mjs";
import {
  expectedMembers,
  readJson,
  repositoryRoot,
  sha256,
  validateRecord,
} from "../../scripts/ci/contracts.mjs";

const policy = readJson(path.join(repositoryRoot, "ci/policy.json"));
const toolchainLock = {
  node: { baseline: "22.22.3" },
  npm: { version: "11.8.0" },
};
const context = {
  repository: "sixianli/himawari-agent",
  event: "pull_request",
  runId: "123",
  attempt: 2,
  testedSha: "a".repeat(40),
  headSha: "b".repeat(40),
  baseSha: "c".repeat(40),
  policySha256: "d".repeat(64),
  toolchainSha256: "e".repeat(64),
  initialization: false,
};
const count = () => ({ files: 1, executed: 2, passed: 2, failed: 0, skipped: 0 });
const archive = (platform) => Buffer.from(`verified ${platform} archive`);
function writeEnvelopeFiles(folder, envelope) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "result.json"), JSON.stringify(envelope.result));
  for (const report of envelope.result.reports) {
    const platform = envelope.result.checkId === "tests" ? "linux-x64" : envelope.result.matrixKey;
    writeFileSync(
      path.join(folder, report.path),
      report.kind === "artifact" ? archive(platform) : Buffer.from(`real ${report.kind} report`),
    );
  }
}
const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function positive(event = context.event) {
  const reports = expectedMembers(policy, event).map(({ check, member }) => {
    const projects = (member.projects ?? check.projects).map((id) => ({ id, counts: count() }));
    const counts = projects.length
      ? Object.fromEntries(
          Object.keys(count()).map((key) => [
            key,
            projects.reduce((sum, project) => sum + project.counts[key], 0),
          ]),
        )
      : count();
    const platform = check.id === "tests" ? "linux-x64" : member.key;
    const outputs = check.outputs.map((kind) => {
      const bytes = kind === "artifact" ? archive(platform) : Buffer.from(`real ${kind} report`);
      return { path: `report.${kind}`, kind, bytes: bytes.length, sha256: sha256(bytes) };
    });
    const artifacts = ["build", "tests"].includes(check.id)
      ? [
          {
            role: check.id === "build" ? "produced" : "consumed",
            platform,
            path: "report.artifact",
            sha256: sha256(archive(platform)),
          },
        ]
      : [];
    return {
      source: `${check.id}/${member.key}/result.json`,
      result: {
        schemaVersion: 1,
        checkId: check.id,
        matrixKey: member.key,
        ...context,
        event,
        toolchain: {
          node: member.node,
          npm: "11.8.0",
          os: member.os,
          arch: member.arch,
          abi: "127",
          runnerImage: "20260901.1",
        },
        status: "passed",
        exitCode: 0,
        durationMs: 20,
        retryCount: 0,
        counts,
        projects,
        reports: outputs,
        artifacts,
      },
      artifacts: outputs.map(({ path: pathname, sha256: digest, bytes }) => ({
        path: pathname,
        sha256: digest,
        bytes,
      })),
    };
  });
  return {
    policy,
    toolchainLock,
    context: { ...structuredClone(context), event },
    needs: Object.fromEntries(
      policy.checks
        .filter((check) => check.id !== "required")
        .map((check) => [check.id, { result: "success" }]),
    ),
    reports,
  };
}
const run = (mutate, event) => {
  const input = positive(event);
  mutate(input);
  return aggregate(input);
};
const selected = (input, id = "tests", key = id === "tests" ? "others" : "default") =>
  input.reports.find((entry) => entry.result.checkId === id && entry.result.matrixKey === key);

describe("PR 上只跑相关测试时的汇总 [ADR-0268]", () => {
  const zero = () => ({ files: 0, executed: 0, passed: 0, failed: 0, skipped: 0 });
  const relate = (input, id, projectIds) => {
    for (const check of input.reports.filter((entry) => entry.result.checkId === id)) {
      const owned = projectIds.filter((projectId) =>
        check.result.projects.some((project) => project.id === projectId),
      );
      if (!owned.length) continue;
      check.result.relatedProjects = owned;
      for (const project of check.result.projects)
        if (owned.includes(project.id)) project.counts = zero();
      check.result.counts = Object.fromEntries(
        Object.keys(zero()).map((key) => [
          key,
          check.result.projects.reduce((sum, project) => sum + project.counts[key], 0),
        ]),
      );
    }
  };
  it("PR 上相关测试为零的项目和整个 tooling 检查算通过，汇总标成 related", () => {
    const result = run((input) => {
      relate(input, "tests", ["integration", "e2e", "pi-compat"]);
      relate(input, "tooling", ["tooling"]);
    });
    expect(result.failures).toEqual([]);
    expect(result.scope).toBe("related");
    expect(validateRecord("GateSummary", result)).toBe(result);
  });
  it("没有相关范围的完整运行标成 full", () => {
    expect(aggregate(positive()).scope).toBe("full");
  });
  it.each([
    [
      "不是 PR 的运行",
      (input) => {
        input.context.event = "workflow_dispatch";
      },
      "Related test scope outside pull_request",
    ],
    [
      "unit 只跑相关测试",
      (input) => relate(input, "tests", ["unit"]),
      "Related test scope for unit is not allowed",
    ],
  ])("反向：%s带相关范围时被拒", (_name, mutate, reason) => {
    const result = run((input) => {
      for (const report of input.reports) report.result.event = input.context.event;
      relate(input, "tests", ["e2e"]);
      mutate(input);
      for (const report of input.reports) report.result.event = input.context.event;
    });
    expect(result.status).toBe("failed");
    expect(result.failures.map((failure) => failure.reason)).toContain(reason);
  });
  it("反向：没声明相关范围的项目计数为零照样被拒", () => {
    const result = run((input) => {
      const check = selected(input, "tests", "integration-1");
      check.result.projects.find((project) => project.id === "integration").counts = zero();
    }, "workflow_dispatch");
    expect(result.status).toBe("failed");
  });
});

describe("tests 拆成四台并行时的汇总 [ADR-0275]", () => {
  it("每台只报自己那几个项目时通过", () => {
    const input = positive("workflow_dispatch");
    expect(
      input.reports
        .filter((entry) => entry.result.checkId === "tests")
        .map((entry) => [entry.result.matrixKey, entry.result.projects.map((p) => p.id)]),
    ).toEqual([
      ["integration-1", ["integration"]],
      ["integration-2", ["integration"]],
      ["integration-3", ["integration"]],
      ["others", ["unit", "contracts", "e2e", "pi-compat"]],
    ]);
    expect(aggregate(input).status).toBe("passed");
  });
  it("反向：分片那台把别的项目也报上来，或者少报一台，被拒", () => {
    const extra = run((input) => {
      const shard = selected(input, "tests", "integration-1").result;
      shard.projects.push({ id: "unit", counts: count() });
      shard.counts = Object.fromEntries(
        Object.keys(count()).map((key) => [
          key,
          shard.projects.reduce((sum, project) => sum + project.counts[key], 0),
        ]),
      );
    }, "workflow_dispatch");
    expect(extra.failures.map((failure) => failure.reason)).toContain(
      "Project count set differs from policy",
    );
    const missing = run((input) => {
      input.reports = input.reports.filter(
        (entry) =>
          !(entry.result.checkId === "tests" && entry.result.matrixKey === "integration-2"),
      );
    }, "workflow_dispatch");
    expect(missing.status).toBe("failed");
    expect(missing.missing).toContain("tests/integration-2");
  });
});

describe("集成测试只在合并队列候选上跑 [ADR-0353]", () => {
  const integration = ["tests/integration-1", "tests/integration-2", "tests/integration-3"];
  it("PR 上不等三片集成测试，汇总写明它们留给候选", () => {
    const result = aggregate(positive("pull_request"));
    expect(result.status).toBe("passed");
    expect(result.expected).toHaveLength(6);
    expect(result.expected.filter((id) => integration.includes(id))).toEqual([]);
    expect(result.deferred).toEqual(integration);
    expect(validateRecord("GateSummary", result)).toBe(result);
  });
  it.each(["push", "workflow_dispatch"])("%s 上三片集成测试一片都不能少", (event) => {
    expect(aggregate(positive(event)).expected).toEqual(expect.arrayContaining(integration));
    const result = run((input) => {
      input.reports = input.reports.filter(
        (entry) =>
          !(entry.result.checkId === "tests" && entry.result.matrixKey === "integration-3"),
      );
    }, event);
    expect(result.status).toBe("failed");
    expect(result.missing).toEqual(["tests/integration-3"]);
  });
  it("反向：PR 上冒出集成测试的报告被拒，不当成多跑了一片", () => {
    const pullRequest = positive("pull_request");
    const shard = positive("workflow_dispatch").reports.find(
      (entry) => entry.result.matrixKey === "integration-1",
    );
    shard.result.event = "pull_request";
    pullRequest.reports.push(shard);
    const result = aggregate(pullRequest);
    expect(result.status).toBe("failed");
    expect(result.failures.map((failure) => failure.reason)).toContain(
      "Matrix member does not run on pull_request",
    );
  });
});

describe("complete-attempt gate", () => {
  it("rejects a scheduled quality context even when all required results claim success", () => {
    expect(() =>
      run((input) => {
        input.context.event = "schedule";
      }),
    ).toThrow("CI_EVENT_UNSUPPORTED");
  });
  it("accepts the complete positive control and emits a closed GateSummary", () => {
    const result = aggregate(positive("workflow_dispatch"));
    expect(result.status).toBe("passed");
    expect(result.expected).toHaveLength(9);
    expect(result.deferred).toEqual([]);
    expect(result.failures).toEqual([]);
    expect(validateRecord("GateSummary", result)).toBe(result);
  });
  it.each([
    "failure",
    "cancelled",
    "skipped",
    "neutral",
    "timed_out",
    "action_required",
    "unknown",
    null,
  ])("refuses upstream %s even if all member reports say passed", (status) => {
    expect(
      run((input) => {
        input.needs.build.result = status;
      }).status,
    ).toBe("failed");
  });
  it.each(["policy", "tooling"])(
    "反向：%s 失败时 ci/required 一定失败，即使各成员报告都写着通过",
    (id) => {
      for (const status of ["failure", "cancelled", "skipped"]) {
        expect(
          run((input) => {
            input.needs[id].result = status;
          }).status,
        ).toBe("failed");
      }
    },
  );
  it.each([
    [
      "missing upstream",
      (input) => {
        delete input.needs.build;
      },
    ],
    [
      "unknown upstream",
      (input) => {
        input.needs.extra = { result: "success" };
      },
    ],
    [
      "missing needs",
      (input) => {
        input.needs = null;
      },
    ],
    [
      "missing matrix",
      (input) => {
        input.reports.pop();
      },
    ],
    [
      "duplicate matrix",
      (input) => {
        input.reports.push(structuredClone(input.reports[0]));
      },
    ],
    [
      "unknown matrix",
      (input) => {
        selected(input).result.matrixKey = "windows-x64";
      },
    ],
    [
      "empty JSON",
      (input) => {
        input.reports[0].result = {};
      },
    ],
    [
      "unknown result field",
      (input) => {
        input.reports[0].result.override = true;
      },
    ],
    [
      "unknown state",
      (input) => {
        input.reports[0].result.status = "skipped";
      },
    ],
    [
      "failed command",
      (input) => {
        input.reports[0].result.exitCode = 1;
      },
    ],
    [
      "failed result",
      (input) => {
        input.reports[0].result.status = "failed";
      },
    ],
    [
      "infrastructure failure",
      (input) => {
        input.reports[0].result.status = "infrastructure_failed";
      },
    ],
    [
      "no actual test",
      (input) => {
        selected(input).result.counts.executed = 0;
      },
    ],
    [
      "no actual file",
      (input) => {
        selected(input).result.counts.files = 0;
      },
    ],
    [
      "failed tests hidden",
      (input) => {
        selected(input).result.counts.failed = 1;
      },
    ],
    [
      "skipped tests",
      (input) => {
        selected(input).result.counts.skipped = 1;
      },
    ],
    [
      "contradictory totals",
      (input) => {
        selected(input).result.counts.passed += 1;
      },
    ],
    [
      "missing project",
      (input) => {
        selected(input).result.projects.pop();
      },
    ],
    [
      "duplicate project",
      (input) => {
        selected(input).result.projects[1].id = "unit";
      },
    ],
    [
      "empty project",
      (input) => {
        selected(input).result.projects[0].counts.executed = 0;
      },
    ],
    [
      "contradictory project totals",
      (input) => {
        selected(input).result.projects[0].counts.files += 1;
      },
    ],
    [
      "wrong Node",
      (input) => {
        selected(input).result.toolchain.node = "22.19.0";
      },
    ],
    [
      "wrong npm",
      (input) => {
        selected(input).result.toolchain.npm = "10.0.0";
      },
    ],
    [
      "wrong ABI",
      (input) => {
        selected(input).result.toolchain.abi = "999";
      },
    ],
    [
      "wrong OS",
      (input) => {
        selected(input).result.toolchain.os = "darwin";
      },
    ],
    [
      "wrong arch",
      (input) => {
        selected(input).result.toolchain.arch = "arm64";
      },
    ],
    [
      "missing evidence",
      (input) => {
        selected(input).artifacts = [];
      },
    ],
    [
      "byte modified",
      (input) => {
        selected(input).artifacts[0].sha256 = "f".repeat(64);
      },
    ],
    [
      "incorrect byte length",
      (input) => {
        selected(input).artifacts[0].bytes += 1;
      },
    ],
    [
      "duplicate report",
      (input) => {
        selected(input).result.reports.push(selected(input).result.reports[0]);
      },
    ],
    [
      "missing report kind",
      (input) => {
        const check = selected(input);
        check.result.reports = check.result.reports.filter((report) => report.kind !== "json");
        check.artifacts = check.artifacts.filter((item) => item.path !== "report.json");
      },
    ],
    [
      "path traversal",
      (input) => {
        selected(input).result.reports[0].path = "../outside.json";
      },
    ],
    [
      "empty reports",
      (input) => {
        input.reports = [];
      },
    ],
    [
      "unbound build",
      (input) => {
        selected(input, "build", "linux-x64").result.artifacts = [];
      },
    ],
    [
      "unbound consumer",
      (input) => {
        selected(input).result.artifacts = [];
      },
    ],
    [
      "substituted consumer platform",
      (input) => {
        selected(input).result.artifacts[0].platform = "macos-arm64";
      },
    ],
  ])("refuses %s", (_name, mutate) => {
    const result = run(mutate);
    expect(result.status).toBe("failed");
    expect(result.failures.length).toBeGreaterThan(0);
  });
  it.each([
    "repository",
    "event",
    "runId",
    "attempt",
    "testedSha",
    "headSha",
    "baseSha",
    "policySha256",
    "toolchainSha256",
    "initialization",
  ])("binds %s to the exact workflow context", (field) => {
    const result = run((input) => {
      const record = selected(input).result;
      record[field] =
        field === "attempt"
          ? 3
          : field === "initialization"
            ? true
            : field === "repository"
              ? "other/repo"
              : field === "event"
                ? "push"
                : field === "runId"
                  ? "321"
                  : "f".repeat(field.endsWith("Sha256") ? 64 : 40);
    });
    expect(result.status).toBe("failed");
    expect(result.failures.some((failure) => failure.reason.includes(field))).toBe(true);
  });
  it("[ADR-0287] 三项检查的 arm64 报告被接受，其余检查和其他架构被拒", () => {
    for (const id of ["policy", "tooling", "security"]) {
      const input = positive();
      selected(input, id).result.toolchain.arch = "arm64";
      expect(aggregate(input).status).toBe("passed");
      const other = positive();
      selected(other, id).result.toolchain.arch = "ppc64";
      const failed = aggregate(other);
      expect(failed.status).toBe("failed");
      expect(failed.failures.some((failure) => failure.reason.includes("arch"))).toBe(true);
    }
    for (const [id, key] of [
      ["build", "linux-x64"],
      ["static", "default"],
    ]) {
      const input = positive();
      selected(input, id, key).result.toolchain.arch = "arm64";
      const failed = aggregate(input);
      expect(failed.status).toBe("failed");
      expect(failed.failures.some((failure) => failure.reason.includes("arch"))).toBe(true);
    }
  });
  it("只重跑失败的作业时，沿用同一次运行里更早一轮的报告；比这一轮还新或编号无效的报告照样拒绝", () => {
    const input = positive();
    input.context.attempt = 3;
    selected(input).result.attempt = 3;
    expect(aggregate(input).status).toBe("passed");
    for (const envelope of input.reports) envelope.result.attempt = 1;
    expect(aggregate(input).status).toBe("passed");
    for (const invalid of [4, 0, -1, 1.5, "2", null]) {
      const other = positive();
      other.context.attempt = 3;
      selected(other).result.attempt = invalid;
      const failed = aggregate(other);
      expect(failed.status).toBe("failed");
      expect(failed.failures.some((failure) => failure.reason.includes("attempt"))).toBe(true);
    }
  });
  it("rejects a separately valid archive that differs from the platform build", () => {
    const input = positive();
    const report = selected(input);
    const newBytes = Buffer.from("different valid archive");
    for (const entry of [
      report.result.reports.find((item) => item.kind === "artifact"),
      report.artifacts.find((item) => item.path === "report.artifact"),
    ]) {
      entry.sha256 = sha256(newBytes);
      entry.bytes = newBytes.length;
    }
    report.result.artifacts[0].sha256 = sha256(newBytes);
    expect(
      aggregate(input).failures.some((failure) =>
        failure.reason.includes("Consumer artifact differs"),
      ),
    ).toBe(true);
  });
  it("measures actual report bytes and rejects tampering at the filesystem boundary", () => {
    const input = positive();
    const directory = mkdtempSync(path.join(os.tmpdir(), "ci-results-"));
    directories.push(directory);
    for (const envelope of input.reports) {
      const folder = path.join(directory, envelope.result.checkId, envelope.result.matrixKey);
      writeEnvelopeFiles(folder, envelope);
    }
    input.reports = readReportEnvelopes(directory);
    expect(aggregate(input).status).toBe("passed");
    writeFileSync(path.join(directory, "tests/others/report.json"), "tampered");
    input.reports = readReportEnvelopes(directory);
    expect(aggregate(input).status).toBe("failed");
  });
  it("检查证据目录里自带的 result.json 不当成检查结果，检查自己的 result.json 照常读", () => {
    const input = positive();
    const directory = mkdtempSync(path.join(os.tmpdir(), "ci-results-"));
    directories.push(directory);
    for (const envelope of input.reports) {
      const folder = path.join(
        directory,
        `${envelope.result.checkId}-${envelope.result.matrixKey}`,
      );
      writeEnvelopeFiles(folder, envelope);
    }
    const ownerEnvelope = input.reports.find((envelope) => envelope.result.checkId === "tests");
    const ownerFolder = `tests-${ownerEnvelope.result.matrixKey}`;
    const evidence = path.join(directory, ownerFolder, "tests/reports/execution-chain");
    mkdirSync(evidence, { recursive: true });
    writeFileSync(
      path.join(evidence, "result.json"),
      JSON.stringify({ cases: [], scope: "fixture" }),
    );
    const ownerResultFile = path.join(directory, ownerFolder, "result.json");
    const ownerResult = JSON.parse(readFileSync(ownerResultFile, "utf8"));
    const nested = "tests/reports/execution-chain/result.json";
    const nestedBytes = readFileSync(path.join(evidence, "result.json"));
    const nestedReport = {
      path: nested,
      sha256: sha256(nestedBytes),
      bytes: nestedBytes.length,
      kind: "json",
    };
    ownerResult.reports.push(nestedReport);
    writeFileSync(ownerResultFile, JSON.stringify(ownerResult));
    ownerEnvelope.result.reports.push(nestedReport);
    input.reports = readReportEnvelopes(directory);
    expect(
      input.reports.find((envelope) => envelope.source === path.join(ownerFolder, "result.json"))
        .artifacts,
    ).toContainEqual({ path: nested, sha256: sha256(nestedBytes), bytes: nestedBytes.length });
    expect(input.reports.map((envelope) => envelope.source)).not.toContain(
      path.join(ownerFolder, "tests/reports/execution-chain/result.json"),
    );
    expect(aggregate(input).status).toBe("passed");
    symlinkSync("/etc/hostname", path.join(evidence, "linked.txt"));
    expect(() => readReportEnvelopes(directory)).toThrow("Symbolic link in reports");
  });
});
