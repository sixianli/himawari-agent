import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const recorded = path.join(repositoryRoot, "test/tooling/fixtures/app-crashes");
const reportName = "Himawari-2026-12-21-233924.ips";
const script = path.join(repositoryRoot, "clients/apple/scripts/app-crashes.mjs");

const scratch = () => mkdtempSync(path.join(tmpdir(), "app-crashes-"));
const look = (reports, ...more) => {
  const out = path.join(scratch(), "out");
  const ran = spawnSync(process.execPath, [script, "--reports", reports, "--out", out, ...more], {
    encoding: "utf8",
  });
  return { status: ran.status, text: ran.stdout, out };
};
const run = (args) =>
  new Promise((resolve) => {
    spawn(process.execPath, args, { stdio: "ignore" }).on("close", resolve);
  });
const reportFrom = (change) => {
  const reports = scratch();
  const [header, ...body] = readFileSync(path.join(recorded, reportName), "utf8").split("\n");
  writeFileSync(
    path.join(reports, "changed.ips"),
    [JSON.stringify({ ...JSON.parse(header), ...change }), ...body].join("\n"),
  );
  return reports;
};

describe("iPhone 检查里 App 自己闪退要点名", () => {
  it("运行 50917666882 里那次闪退：失败、点名“App 闪退”，写出两边线程各跑到自家代码的哪一行，并把报告留进产物", () => {
    const { status, text, out } = look(recorded);

    expect(status).toBe(1);
    expect(text).toContain("App 闪退：Himawari 2026-12-21 23:39:24");
    expect(text).toContain("EXC_BAD_ACCESS SIGSEGV");
    expect(text).toMatch(
      /崩溃的线程 0 [\s\S]*AvatarDriver\.holdStill\(\) {2}AvatarView\.swift:47/u,
    );
    expect(text).toMatch(
      /同一刻也在跑 App 代码的线程 16 [\s\S]*AvatarDriver\.renderer\(_:updateAtTime:\) {2}AvatarView\.swift:54/u,
    );
    expect(text).toContain("::error title=App 闪退::");
    expect(readdirSync(out)).toEqual([reportName]);
  });

  it("没有崩溃报告时通过；连报告目录都还没有时也通过", () => {
    expect(look(scratch()).status).toBe(0);
    expect(look(path.join(scratch(), "missing")).status).toBe(0);
  });

  it("App 的扩展闪退也算", () => {
    expect(look(reportFrom({ bundleID: "win.siyi.himawari.app.share" })).status).toBe(1);
  });

  it.each([
    ["别的程序的崩溃", { bundleID: "com.apple.mobilesafari" }],
    ["名字开头相同的别的 App", { bundleID: "win.siyi.himawari.apple" }],
    ["测试程序自己的崩溃", { bundleID: "win.siyi.himawari.app.uitests.xctrunner" }],
    ["卡顿报告，不是崩溃", { bug_type: "298" }],
  ])("%s不算 App 闪退", (_, change) => {
    expect(look(reportFrom(change)).status).toBe(0);
  });

  it("只算测试开始以后的闪退", () => {
    expect(look(recorded, "--since", "2026-12-21T23:39:00Z").status).toBe(1);
    expect(look(recorded, "--since", "2026-12-21T23:40:00Z").status).toBe(0);
  });

  it("系统晚几秒才写好的报告也等得到", async () => {
    const reports = scratch();
    const out = path.join(scratch(), "out");
    const writeLate = `setTimeout(() => require("node:fs").cpSync(process.argv[1], process.argv[2], { recursive: true }), 300)`;
    const [late, waited] = await Promise.all([
      run(["-e", writeLate, recorded, reports]),
      run([script, "--reports", reports, "--out", out, "--wait", "20"]),
    ]);

    expect(late).toBe(0);
    expect(waited).toBe(1);
  });

  it("apple/iphone 在所有测试之后跑它，前面红了也照样跑，报告存成产物", () => {
    const { steps } = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8"),
    ).jobs.iphone;
    const at = (part) => steps.findIndex((step) => step.run?.includes(part));
    const looking = steps[at("app-crashes.mjs")];

    expect(at("app-crashes.mjs")).toBeGreaterThan(at("clients/apple/scripts/e2e.sh"));
    expect(looking.if).toContain("!cancelled()");
    expect(looking["continue-on-error"]).toBeUndefined();
    const kept = steps.find((step) => step.with?.name === "app-crashes");
    expect(kept.with.path).toContain("app-crashes");
    expect(kept.if).toContain("failure()");
  });
});
