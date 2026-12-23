import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const scripts = path.join(repositoryRoot, "clients/apple/scripts");

const stuck = (pid) =>
  `2026-12-16 11:14:05.681 E  Himawari[${pid}:4aeae] [win.siyi.himawari.app:main-thread-stall] main thread stuck for 5.1 s so far; rows=36/118`;

function runSampler(lines, { sampleSeconds, cap = "2", environment = {} }) {
  const directory = mkdtempSync(path.join(tmpdir(), "stall-sampler-"));
  const here = path.join(directory, "scripts");
  const bin = path.join(directory, "bin");
  const work = path.join(directory, "work");
  mkdirSync(here);
  mkdirSync(bin);
  mkdirSync(work);
  copyFileSync(path.join(scripts, "stall-sampler.sh"), path.join(here, "stall-sampler.sh"));
  writeFileSync(
    path.join(here, "stall-snapshot.sh"),
    '#!/usr/bin/env bash\necho "SNAPSHOT label=$2 at=$(date -u +%Y-%m-%dT%H:%M:%SZ) pid=$1"\n',
  );
  writeFileSync(
    path.join(bin, "sample"),
    [
      "#!/usr/bin/env bash",
      `echo "$1" >>${directory}/sampled`,
      `sleep ${sampleSeconds}`,
      'while [ "$#" -gt 0 ]; do [ "$1" = -file ] && echo "Call graph:" >"$2"; shift; done',
    ].join("\n"),
  );
  for (const file of [path.join(here, "stall-snapshot.sh"), path.join(bin, "sample")])
    chmodSync(file, 0o755);
  const run = spawnSync("bash", [path.join(here, "stall-sampler.sh"), work], {
    input: `${lines.join("\n")}\n`,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      STALL_SAMPLE_CAP_SECONDS: cap,
      STALL_SNAPSHOT_GAP_SECONDS: "1",
      ...environment,
    },
    timeout: 30000,
  });
  const sampled = existsSync(path.join(directory, "sampled"))
    ? readFileSync(path.join(directory, "sampled"), "utf8").trim().split("\n")
    : [];
  const read = (name) => readFileSync(path.join(work, name), "utf8");
  return { run, work, sampled, read, files: readdirSync(work).sort() };
}

describe("主线程卡住时抓 App 调用栈，但不让抓栈本身把机器压垮（事故 I-261130-ltnr）", () => {
  it("运行 49762720126 的样子：前一份采样还没结束时又卡了，就不再起第二个 sample，只记现场", () => {
    const result = runSampler([stuck(22722), stuck(25117), stuck(25117)], {
      sampleSeconds: 1,
      cap: "5",
    });
    expect(result.run.status).toBe(0);
    expect(result.sampled).toEqual(["22722"]);
    const log = result.read("stall-samples.log");
    expect(log.match(/IOS_E2E_STALL_SAMPLE_SKIPPED/gu)).toHaveLength(2);
    expect(log).toContain("reason=previous_sample_still_running");
    expect(result.files).toEqual([
      "stall-22722-1-load.log",
      "stall-22722-1.log",
      "stall-25117-2-load.log",
      "stall-25117-3-load.log",
      "stall-samples.log",
    ]);
    for (const name of ["stall-22722-1-load.log", "stall-25117-2-load.log"]) {
      expect(result.read(name)).toMatch(
        /SNAPSHOT label=during[\s\S]*SAMPLE [\s\S]*SNAPSHOT label=after/u,
      );
    }
    expect(result.read("stall-22722-1-load.log")).toMatch(/outcome=finished exit=0/u);
    expect(result.read("stall-25117-2-load.log")).toContain("SAMPLE skipped");
  });

  it("sample 在忙机器上跑不完（那次 5 秒的采样跑了 5 分钟）时，到上限就停掉，并记下来", () => {
    const result = runSampler([stuck(22722)], { sampleSeconds: 20, cap: "1" });
    expect(result.run.status).toBe(0);
    expect(result.sampled).toEqual(["22722"]);
    expect(result.read("stall-22722-1-load.log")).toMatch(
      /SAMPLE seconds=5 started=\S+ ended=\S+ outcome=stopped_at_cap cap_seconds=1/u,
    );
  });

  it("停掉采样以后机器又忙了一下，仍然记成到上限停掉，不记成跑完了（事故 I-261223-5mut）", () => {
    const result = runSampler([stuck(22722)], {
      sampleSeconds: 20,
      cap: "1",
      environment: {
        "BASH_FUNC_kill%%": '() { builtin kill "$@"; local status=$?; sleep 0.3; return $status; }',
      },
    });
    expect(result.run.status).toBe(0);
    expect(result.read("stall-22722-1-load.log")).toContain("outcome=stopped_at_cap cap_seconds=1");
    expect(result.files.filter((name) => name.endsWith(".stopped"))).toEqual([]);
  });

  it("前一份采样结束后再卡，照常抓；一次端到端最多抓 5 份", () => {
    const lines = Array.from({ length: 7 }, (_, index) => stuck(30000 + index));
    const result = runSampler(lines, { sampleSeconds: 0, cap: "5" });
    expect(result.run.status).toBe(0);
    expect(result.sampled.length).toBeGreaterThanOrEqual(1);
    expect(result.files.filter((name) => /-load\.log$/u.test(name))).toHaveLength(5);
    expect(result.read("stall-30000-1-load.log")).toMatch(/outcome=finished/u);
  });

  it("e2e.sh 用这个脚本接主线程卡住的日志，开测前停掉 UI 测试那步留下的抓栈循环，不再自己直接调 sample", () => {
    const e2e = readFileSync(path.join(scripts, "e2e.sh"), "utf8");
    expect(e2e).toContain('"$here/stall-sampler.sh" "$work"');
    expect(e2e).toContain('pkill -f "sample-busy-app.sh"');
    expect(e2e).not.toMatch(/^\s*sample "\$pid"/mu);
  });
});
