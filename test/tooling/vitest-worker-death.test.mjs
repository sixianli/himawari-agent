import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { vitestCounts } from "../../scripts/ci/execute.mjs";
import {
  kernelLines,
  oomKillCount,
  signalsReaching,
  signalTraceSummary,
  signalTraceVariable,
  startSignalTrace,
  traceError,
} from "../../scripts/ci/kernel-evidence.mjs";
import { passedThroughEnvironment } from "../../scripts/ci/run.mjs";
import {
  forkExits,
  workerDeathEvidence,
  workerExits,
} from "../../scripts/ci/vitest-exit-summary.mjs";

function runDyingSuite() {
  const root = mkdtempSync(path.join(tmpdir(), "vitest-worker-death-"));
  const exits = path.join(root, "exits");
  mkdirSync(exits);
  writeFileSync(
    path.join(root, "dies.test.mjs"),
    [
      'import { expect, it } from "vitest";',
      'it("before", () => expect(1).toBe(1));',
      'it("killed", async () => { await new Promise((r) => setTimeout(r, 20)); process.kill(process.pid, "SIGKILL"); });',
      'it("after", () => expect(1).toBe(1));',
    ].join("\n"),
  );
  writeFileSync(
    path.join(root, "lives.test.mjs"),
    'import { expect, it } from "vitest";\nit("fine", () => expect(1).toBe(1));\n',
  );
  writeFileSync(
    path.join(root, "vitest.config.mjs"),
    `export default { test: { pool: "forks", isolate: true, include: ["*.test.mjs"], setupFiles: [${JSON.stringify(path.join(repositoryRoot, "scripts/ci/vitest-exit-trace.mjs"))}] } };\n`,
  );
  const report = path.join(root, "report.json");
  const run = spawnSync(
    process.execPath,
    [
      "--import",
      pathToFileURL(path.join(repositoryRoot, "scripts/ci/vitest-fork-trace.mjs")).href,
      path.join(repositoryRoot, "node_modules/vitest/vitest.mjs"),
      "run",
      "--root",
      root,
      "--config",
      path.join(root, "vitest.config.mjs"),
      "--reporter=json",
      `--outputFile.json=${report}`,
    ],
    { cwd: root, env: { ...process.env, HIMAWARI_VITEST_EXIT_TRACE: exits }, encoding: "utf8" },
  );
  return {
    root,
    exits,
    output: `${run.stdout}\n${run.stderr}`,
    report: JSON.parse(readFileSync(report, "utf8")),
  };
}

describe("测试子进程中途死掉", () => {
  it("CI 读报告时说出是哪个测试文件的子进程死了，而不是只报“报告自相矛盾”", () => {
    const { root, exits, report } = runDyingSuite();
    const previous = process.cwd();
    process.chdir(root);
    try {
      expect(() => vitestCounts(report)).toThrow("CI_TEST_WORKER_DIED:dies.test.mjs");
    } finally {
      process.chdir(previous);
    }
    expect(workerExits(exits, root)).toEqual([
      { file: "dies.test.mjs", exit: "none", pid: expect.stringMatching(/^\d+$/u) },
    ]);
  }, 60_000);

  it("vitest 在 json 报告下对子进程被杀一个字都不打印，所以由父进程记下每个子进程怎么退出的（退出码和信号）", () => {
    const { exits, output } = runDyingSuite();
    expect(output).not.toMatch(/exited unexpectedly/u);
    const [dead] = workerExits(exits);
    const parent = forkExits(exits);
    expect(parent.get(dead.pid)).toMatch(/^code=null,signal=SIGKILL,at=/u);
    expect(workerDeathEvidence("all fine\nnothing here")).toBe("");
  }, 60_000);

  it("日志里满屏的 sign-in 请求行不算子进程死亡证据，真正的退出信息不被挤掉", () => {
    const noise = Array.from(
      { length: 20 },
      (_, index) => `IOS_E2E_REQUEST POST /api/device/v1/sign-in/setup/finish 201 at=${index}`,
    );
    const log = [
      "Error: Worker exited unexpectedly",
      "FATAL ERROR: Reached heap limit Allocation failed",
      ...noise,
    ].join("\n");
    const evidence = workerDeathEvidence(log);
    expect(evidence).toContain("Worker exited unexpectedly");
    expect(evidence).toContain("FATAL ERROR");
    expect(evidence).not.toContain("sign-in");
    expect(workerDeathEvidence(noise.join("\n"))).toBe("");
  });

  it("有测试真的失败时照旧按失败计数", () => {
    expect(
      vitestCounts({
        success: false,
        testResults: [{ assertionResults: [{ status: "failed" }, { status: "pending" }] }],
      }),
    ).toMatchObject({ failed: 1, skipped: 1 });
  });

  it("子进程在测试开始前（加载阶段）就被杀时，报告里是空文件，也能报出文件名、进程号和 vitest 记下的原因", () => {
    const root = mkdtempSync(path.join(tmpdir(), "vitest-worker-early-"));
    const exits = path.join(root, "exits");
    mkdirSync(exits);
    writeFileSync(
      path.join(root, "early.test.mjs"),
      'import { it } from "vitest";\nprocess.kill(process.pid, "SIGKILL");\nit("never", () => {});\n',
    );
    writeFileSync(
      path.join(root, "lives.test.mjs"),
      'import { expect, it } from "vitest";\nit("fine", () => expect(1).toBe(1));\n',
    );
    writeFileSync(
      path.join(root, "vitest.config.mjs"),
      `export default { test: { pool: "forks", isolate: true, include: ["*.test.mjs"], setupFiles: [${JSON.stringify(path.join(repositoryRoot, "scripts/ci/vitest-exit-trace.mjs"))}] } };\n`,
    );
    const report = path.join(root, "report.json");
    spawnSync(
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
      { cwd: root, env: { ...process.env, HIMAWARI_VITEST_EXIT_TRACE: exits }, encoding: "utf8" },
    );
    const parsed = JSON.parse(readFileSync(report, "utf8"));
    const previous = process.cwd();
    process.chdir(root);
    try {
      expect(() => vitestCounts(parsed)).toThrow(/^CI_TEST_FILE_EMPTY:early\.test\.mjs \(/u);
    } finally {
      process.chdir(previous);
    }
    expect(workerExits(exits, root)).toEqual([
      { file: "early.test.mjs", exit: "none", pid: expect.stringMatching(/^\d+$/u) },
    ]);
  }, 60_000);
});

describe("内核证据：谁杀了测试子进程", () => {
  const trace = [
    "SIGNAL sig=9 from=2201(node) to=3301(sleep) code=0",
    "SIGNAL sig=9 from=1(systemd) to=3302(node) code=0",
    "SIGNAL sig=11 from=3303(node) to=3303(node) code=128",
    "OOM_VICTIM to=3304(node)",
    "EXIT pid=3305(node) code=9",
  ].join("\n");

  it("跟踪开关必须穿过 CI 给检查进程准备的白名单环境，否则 bpftrace 永远没启动（2026-12-07 两次死亡 signals=none 就是这样）", () => {
    expect(passedThroughEnvironment).toContain(signalTraceVariable);
    const workflow = readFileSync(path.join(repositoryRoot, ".github/workflows/ci.yml"), "utf8");
    const written = [
      ...workflow.matchAll(/echo "(HIMAWARI_[A-Z_]+)=[^"]*" >> "\$GITHUB_ENV"/gu),
    ].map((match) => match[1]);
    expect(written).toContain(signalTraceVariable);
    const readByOtherSteps = ["HIMAWARI_CI_SHARE"];
    for (const name of written.filter((entry) => !readByOtherSteps.includes(entry)))
      expect(passedThroughEnvironment).toContain(name);
  });

  it("按死掉的进程号从信号记录里挑出发信号的是谁", () => {
    expect(signalsReaching(trace, ["3302", "3304", "3305"])).toEqual([
      "SIGNAL sig=9 from=1(systemd) to=3302(node) code=0",
      "OOM_VICTIM to=3304(node)",
      "EXIT pid=3305(node) code=9",
    ]);
    expect(signalsReaching(trace, ["9999"])).toEqual([]);
  });

  it("每次跟踪结束报一行：抓到多少次信号、有没有 bpftrace 自己的报错（附不上就看得见）", () => {
    expect(signalTraceSummary(trace)).toBe("CI_SIGNAL_TRACE signals=3 oom_victims=1 exits=1");
    expect(signalTraceSummary("")).toBe("CI_SIGNAL_TRACE signals=0 oom_victims=0 exits=0");
    expect(signalTraceSummary("ERROR: Could not resolve tracepoint\n")).toContain(
      "first_other_line=ERROR: Could not resolve tracepoint",
    );
  });

  it("从内核日志里只摘段错误、内存不够杀进程这类行", () => {
    const log = [
      "[Sat Dec 6 14:30:00 2026] eth0: link up",
      "[Sat Dec 6 14:31:00 2026] node[3303]: segfault at 0 ip 0000 sp 0000 error 4 in better_sqlite3.node",
      "[Sat Dec 6 14:31:01 2026] Out of memory: Killed process 3304 (node)",
    ].join("\n");
    expect(kernelLines(log)).toEqual([
      "[Sat Dec 6 14:31:00 2026] node[3303]: segfault at 0 ip 0000 sp 0000 error 4 in better_sqlite3.node",
      "[Sat Dec 6 14:31:01 2026] Out of memory: Killed process 3304 (node)",
    ]);
  });

  it("读得出系统累计杀了多少次进程，读不到就说不知道", () => {
    expect(oomKillCount(() => "nr_free_pages 1\noom_kill 7\npgfault 3\n")).toBe(7);
    expect(
      oomKillCount(() => {
        throw new Error("no proc");
      }),
    ).toBeUndefined();
  });

  it("跟踪程序自己报错时（2026-12-08 运行 48096621011 的真实输出）失败信息里要带出错行，不能只写 signals=0", () => {
    const real =
      "stdin:1:257-312: ERROR: printf: %s specifier expects a value of type string (integer supplied)\nEXIT pid=4047(node) code=11\n";
    expect(traceError(real)).toContain("ERROR: printf: %s specifier expects");
    expect(
      traceError(
        "EXIT pid=4047(node) code=11\nSIGNAL sig=11 from=0(swapper) to=4047(node) code=1\n",
      ),
    ).toBe("");
  });

  it("没开跟踪时什么也不启动；开了就用 root 身份起 bpftrace 并把输出写进指定文件", async () => {
    const off = startSignalTrace("/nonexistent/never", { enabled: false });
    expect(await off.stop()).toBe("off");
    const launched = [];
    const dir = mkdtempSync(path.join(tmpdir(), "signal-trace-"));
    const on = startSignalTrace(path.join(dir, "signals.log"), {
      enabled: true,
      launch: (...args) => {
        launched.push(args);
        return { on() {}, unref() {} };
      },
    });
    expect(launched[0][0]).toBe("sudo");
    expect(launched[0][1].slice(0, 3)).toEqual(["-n", "bpftrace", "-q"]);
    expect(launched[0][1].join(" ")).toContain("tracepoint:signal:signal_generate");
    expect(launched[0][1].join(" ")).not.toContain("tracepoint:oom:mark_victim");
    expect(launched).toHaveLength(3);
    expect(launched[1][1].join(" ")).toContain("tracepoint:oom:mark_victim");
    expect(launched[1][1].join(" ")).toContain("str(args->comm)");
    expect(launched[2][1].join(" ")).toContain("tracepoint:sched:sched_process_exit");
    expect(on.read()).toBe("");
  });
});

describe("没有用例结果的测试文件", () => {
  it("失败信息保留足够长的原文，看得出是哪条断言、比较了什么", () => {
    const message = `AssertionError: expected { context: 'a' } to deeply equal { context: 'b' } ${"x".repeat(500)} at test/integration/example.test.ts:106:30`;
    const report = {
      success: false,
      testResults: [
        {
          name: path.join(process.cwd(), "example.test.ts"),
          status: "failed",
          message,
          assertionResults: [],
        },
      ],
    };
    expect(() => vitestCounts(report)).toThrow(/example\.test\.ts:106:30\)$/u);
  });
});
