import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { pullRequestScope } from "../../scripts/ci/apple-scope.mjs";
import { REQUIRED_NAME } from "../../scripts/ci/check-policy.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const workflow = parse(
  readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8"),
);

function evaluate(expression, context) {
  const body = String(expression)
    .replace(/^\s*\$\{\{/u, "")
    .replace(/\}\}\s*$/u, "");
  const strings = [];
  const masked = body.replace(/'[^']*'/gu, (literal) => {
    strings.push(literal);
    return `__S${strings.length - 1}__`;
  });
  const replaced = masked
    .replace(/!cancelled\(\)/gu, "true")
    .replace(/[A-Za-z_][\w-]*(?:\.[\w-]+)+/gu, (name) => {
      if (!Object.hasOwn(context, name)) throw new Error(`APPLE_ROUTING_UNKNOWN_CONTEXT ${name}`);
      return JSON.stringify(context[name]);
    });
  const leftover = replaced.replace(/__S\d+__|\btrue\b/gu, "").replace(/"[^"]*"/gu, "");
  if (/[A-Za-z_]/u.test(leftover)) throw new Error(`APPLE_ROUTING_UNKNOWN_EXPRESSION ${body}`);
  const script = replaced
    .replace(/__S(\d+)__/gu, (_, index) => strings[Number(index)])
    .replace(/!=/gu, "!==")
    .replace(/(?<![!=])==/gu, "===");
  return Boolean(Function(`"use strict"; return (${script});`)());
}

async function macJob(files, { event = "pull_request", changes = "success", ...scope } = {}) {
  const { client } = await pullRequestScope({
    base: "b".repeat(40),
    head: "h".repeat(40),
    covered: async () => null,
    diff: () => files,
    ...scope,
  });
  return evaluate(workflow.jobs.iphone.if, {
    "github.event_name": event,
    "needs.changes.result": changes,
    "needs.changes.outputs.client": changes === "success" ? String(client) : "",
  });
}

const samples = [
  {
    name: "PR 936（2026-12-03 排了 Mac）只改运维脚本和它的测试",
    files: ["scripts/operations/production-ops.sh", "test/tooling/production-ops.test.mjs"],
    runs: false,
  },
  {
    name: "PR 964（2026-12-03 排了 Mac）只改安全例外清单",
    files: [
      "ci/security-exceptions.json",
      "ci/security-exceptions.schema.json",
      "docs/incidents-and-gates.md",
      "scripts/ci/security-exceptions.mjs",
    ],
    runs: false,
  },
  { name: "只改文档", files: ["docs/adr/0292-how-ci-runs-now.md", "README.md"], runs: false },
  {
    name: "PR 974 改 iPhone 客户端",
    files: ["clients/apple/Sources/HimawariChat/ChatView.swift"],
    runs: true,
  },
  {
    name: "PR 972 改端到端测试后端会用到的服务端代码",
    files: [
      "apps/agent-service/src/production-owner-steering.ts",
      "docs/incidents-and-gates.md",
      "packages/application/src/ports/intelligence.ts",
      "packages/application/src/services/attachment-tags.ts",
    ],
    runs: false,
  },
  { name: "改依赖", files: ["package.json", "package-lock.json"], runs: false },
  {
    name: "只改出包和公证用的脚本",
    files: ["clients/apple/scripts/testflight-notes.mjs", "clients/apple/scripts/mac-publish.sh"],
    runs: false,
  },
  {
    name: "改 App 的界面测试",
    files: ["clients/apple/App/UITests/ChatOptionsTests.swift"],
    runs: true,
  },
  {
    name: "改工程文件",
    files: ["clients/apple/App/Himawari.xcodeproj/project.pbxproj"],
    runs: true,
  },
  { name: "改这台 Mac 上要跑的脚本", files: ["clients/apple/scripts/suite-build.sh"], runs: true },
  {
    name: "只改苹果客户端的说明和只给 Linux 检查用的清单",
    files: ["clients/apple/README.md", "clients/apple/ui-test-map.json"],
    runs: false,
  },
];

describe("改了哪些文件决定 Apple 工作流占不占 Mac：照 apple.yml 里真正的启动条件算", () => {
  for (const sample of samples)
    it(`${sample.name}：${sample.runs ? "要占 Mac" : "不占 Mac"}`, async () => {
      expect(await macJob(sample.files)).toBe(sample.runs);
    });
  it("改 iPhone 客户端的 PR 合进 main 后，main 只多了运维脚本和文档：不再占 Mac", async () => {
    const own = ["clients/apple/Sources/HimawariChat/ChatView.swift"];
    const covered = async () => ({ runId: "1", tested: "c".repeat(40) });
    const since = (files) => (from) => (from === "b".repeat(40) ? own : files);
    expect(
      await macJob(own, {
        covered,
        diff: since(["scripts/operations/production-ops.sh", "docs/a.md"]),
      }),
    ).toBe(false);
    expect(await macJob(own, { covered, diff: since(own) })).toBe(true);
  });
  it("算改动范围那个作业自己红了时照样占 Mac 检查，不会因为跳过而放行；草稿被跳过时不占", async () => {
    const docs = ["docs/a.md"];
    expect(await macJob(docs, { changes: "failure" })).toBe(true);
    expect(await macJob(docs, { changes: "skipped" })).toBe(false);
    expect(await macJob(["clients/apple/Package.swift"], { event: "schedule" })).toBe(false);
  });
  it("启动条件里出现这份测试不认识的写法时直接失败，不会悄悄算错", () => {
    expect(() => evaluate("needs.other.outputs.x == 'true'", {})).toThrow(
      "APPLE_ROUTING_UNKNOWN_CONTEXT",
    );
    expect(() =>
      evaluate("contains(github.event_name, 'x')", { "github.event_name": "a" }),
    ).toThrow("APPLE_ROUTING_UNKNOWN_EXPRESSION");
  });
});

describe("合并由 GitHub 同时卡 ci/required 和 apple/iphone，ci/required 不占机器等 Mac", () => {
  const read = (file) => readFileSync(path.join(repositoryRoot, file), "utf8");
  const ci = parse(read(".github/workflows/ci.yml"));
  const ruleset = read("scripts/delivery-mode/github-ruleset.sh");
  const requiredJob = Object.values(ci.jobs).find((job) => job.name === REQUIRED_NAME);
  const evalIntegrity = parse(read(".github/workflows/eval-integrity.yml"));
  const rehearsal = parse(read(".github/workflows/deploy-rehearsal.yml"));
  it("两种交付模式的规则集都要求这两个检查，名字和工作流里的作业名一致", () => {
    for (const mode of ["fast", "full"]) {
      const block = ruleset.slice(
        ruleset.indexOf(`${mode})`),
        ruleset.indexOf(";;", ruleset.indexOf(`${mode})`)),
      );
      const contexts = [...block.matchAll(/"context": "([^"]+)"/gu)].map((match) => match[1]);
      expect(contexts).toEqual([
        /\|\| '([^']+)' \}\}$/u.exec(requiredJob.name)[1],
        workflow.jobs.iphone.name,
        evalIntegrity.jobs.check.name,
        rehearsal.jobs.rehearse.name,
      ]);
    }
  });
  it("ci/required 的步骤里不再查 Apple 工作流的结果", () => {
    expect(JSON.stringify(requiredJob.steps)).not.toMatch(/apple|check-runs/iu);
  });
});

it("[I-261205-2tn3] 除了合并队列停掉自己的候选，没有程序会取消运行：Linux 检查红了不再连带取消 Mac", () => {
  const cancelling = [".github/workflows", "scripts/ci", "clients/apple/scripts"].flatMap(
    (directory) =>
      readdirSync(path.join(repositoryRoot, directory), { recursive: true })
        .map((name) => `${directory}/${name}`)
        .filter((file) => /\.(?:ya?ml|mjs|sh)$/u.test(file))
        .filter((file) =>
          /\/(?:force-)?cancel\b/u.test(readFileSync(path.join(repositoryRoot, file), "utf8")),
        ),
  );
  expect(cancelling).toEqual(["scripts/ci/merge-queue.mjs"]);
});
