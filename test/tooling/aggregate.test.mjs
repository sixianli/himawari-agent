import path from "node:path";
import { describe, expect, it } from "vitest";
import { aggregate } from "../../scripts/ci/aggregate.mjs";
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
    const platform = member.key;
    const outputs = check.outputs.map((kind) => {
      const bytes = kind === "artifact" ? archive(platform) : Buffer.from(`real ${kind} report`);
      return { path: `report.${kind}`, kind, bytes: bytes.length, sha256: sha256(bytes) };
    });
    const artifacts = check.outputs.includes("artifact")
      ? [
          {
            role: "produced",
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
    };
  });
  return {
    policy,
    toolchainLock,
    context: { ...structuredClone(context), event },
    needs: Object.fromEntries(
      policy.checks
        .filter((check) => check.id !== "required")
        .map((check) => [
          check.id,
          {
            result: reports.some(({ result }) => result.checkId === check.id)
              ? "success"
              : "skipped",
          },
        ]),
    ),
    reports,
  };
}
const run = (mutate, event) => {
  const input = positive(event);
  mutate(input);
  return aggregate(input);
};
const firstMatrixKey = (id) => policy.checks.find((check) => check.id === id).members[0].key;
const selected = (input, id = "tests", key = id === "tests" ? "others" : firstMatrixKey(id)) =>
  input.reports.find((entry) => entry.result.checkId === id && entry.result.matrixKey === key);

describe("每种事件只等自己该跑的那几台 [ADR-0353] [ADR-0373]", () => {
  const ids = (event) => expectedMembers(policy, event).map(({ id }) => id);
  const everyId = policy.checks
    .filter((check) => check.id !== "required")
    .flatMap((check) => check.members.map((member) => `${check.id}/${member.key}`));

  it.each(policy.events)("%s 上到齐就通过，汇总写明哪几台留给另一种事件", (event) => {
    const result = aggregate(positive(event));
    expect(result.failures).toEqual([]);
    expect(result.status).toBe("passed");
    expect(result.expected).toEqual(ids(event));
    expect(result.deferred).toEqual(everyId.filter((id) => !ids(event).includes(id)));
    expect(validateRecord("GateSummary", result)).toBe(result);
  });
  it.each(policy.events.flatMap((event) => ids(event).map((id) => [event, id])))(
    "反向：%s 上少了 %s 的结果就失败",
    (event, id) => {
      const result = run((input) => {
        input.reports = input.reports.filter(({ source }) => source !== `${id}/result.json`);
      }, event);
      expect(result.status).toBe("failed");
      expect(result.missing).toEqual([id]);
    },
  );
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
  it("反向：一片集成测试一条也没跑，或者把别的项目也报上来，被拒", () => {
    const empty = run((input) => {
      const shard = selected(input, "tests", "integration-1").result;
      const zero = { files: 0, executed: 0, passed: 0, failed: 0, skipped: 0 };
      shard.projects[0].counts = zero;
      shard.counts = zero;
    }, "workflow_dispatch");
    expect(empty.failures.map((failure) => failure.reason)).toContain(
      "integration: No actual files or executed units",
    );
    const extra = run((input) => {
      selected(input, "tests", "integration-1").result.projects.push({
        id: "unit",
        counts: count(),
      });
    }, "workflow_dispatch");
    expect(extra.failures.map((failure) => failure.reason)).toContain(
      "Project count set differs from policy",
    );
  });
  it.each([
    ["pull_request", "static", "skipped"],
    ["pull_request", "tests", "skipped"],
    ["workflow_dispatch", "tests", "skipped"],
    ["workflow_dispatch", "static", "skipped"],
    ["workflow_dispatch", "tooling", "failure"],
    ["workflow_dispatch", "tooling", "success"],
  ])("反向：%s 上 %s 作业的结果是 %s 就失败", (event, id, result) => {
    const gate = run((input) => {
      input.needs[id].result = result;
    }, event);
    expect(gate.status).toBe("failed");
    expect(gate.failures[0].reason).toContain(`Upstream result is ${result}`);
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
  it.each(["static", "tooling"])(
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
        selected(input, "build").result.artifacts = [];
      },
    ],
    [
      "build for another platform",
      (input) => {
        selected(input, "build").result.artifacts[0].platform = "macos-arm64";
      },
    ],
    [
      "artifact claimed by a job that does not build",
      (input) => {
        const { reports, artifacts } = selected(input, "build").result;
        selected(input).result.reports.push(reports.find(({ kind }) => kind === "artifact"));
        selected(input).result.artifacts = artifacts;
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
                ? "workflow_dispatch"
                : field === "runId"
                  ? "321"
                  : "f".repeat(field.endsWith("Sha256") ? 64 : 40);
    });
    expect(result.status).toBe("failed");
    expect(result.failures.some((failure) => failure.reason.includes(field))).toBe(true);
  });
  it("[ADR-0287] 放在 ARM 上的检查接受 arm64 报告，其余检查和其他架构被拒", () => {
    for (const id of ["tooling", "security"]) {
      const input = positive();
      selected(input, id).result.toolchain.arch = "arm64";
      expect(aggregate(input).status).toBe("passed");
      const other = positive();
      selected(other, id).result.toolchain.arch = "ppc64";
      const failed = aggregate(other);
      expect(failed.status).toBe("failed");
      expect(failed.failures.some((failure) => failure.reason.includes("arch"))).toBe(true);
    }
    for (const id of ["build", "static"]) {
      const input = positive();
      selected(input, id).result.toolchain.arch = "arm64";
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
});
