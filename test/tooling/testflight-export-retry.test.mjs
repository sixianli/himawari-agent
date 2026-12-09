import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const script = path.join(repositoryRoot, "clients/apple/scripts/retry-export-on-network.sh");
const fixtures = path.join(repositoryRoot, "test/fixtures/testflight-export");
const build448 = path.join(fixtures, "run-47648746744-build-448.txt");
const build460 = path.join(fixtures, "run-47837488705-build-460.txt");

function replayFailure(fixture) {
  const dir = mkdtempSync(path.join(tmpdir(), "export-retry-"));
  const log = path.join(dir, "export.log");
  const result = spawnSync(
    script,
    ["3", "0", log, "--", "bash", "-c", `cat "${fixture}"; exit 70`],
    { encoding: "utf8" },
  );
  return { ...result, log };
}

function onlyLine(fixture, wanted) {
  const dir = mkdtempSync(path.join(tmpdir(), "export-retry-"));
  const file = path.join(dir, "line.log");
  const line = readFileSync(fixture, "utf8")
    .split("\n")
    .find((text) => text.includes(wanted));
  execFileSync("bash", ["-c", `printf '%s\\n' "$1" > "$2"`, "_", line, file]);
  return file;
}

describe("TestFlight 上传遇到断网只重试导出上传这一步", () => {
  it("448 那次真实日志（The Internet connection appears to be offline）会重试，三次用完才失败", () => {
    const run = replayFailure(build448);
    expect(run.status).toBe(1);
    expect(run.stderr.match(/TESTFLIGHT_EXPORT_RETRY attempt=\d reason=network/gu)).toHaveLength(2);
    expect(run.stderr).toContain(
      "TESTFLIGHT_EXPORT_FAILED attempt=3 reason=network-retries-used-up",
    );
  });

  it("460 那次真实日志（exportArchive The network connection was lost）会重试", () => {
    const run = replayFailure(build460);
    expect(run.status).toBe(1);
    expect(run.stderr.match(/TESTFLIGHT_EXPORT_RETRY attempt=\d reason=network/gu)).toHaveLength(2);
  });

  it("只有签名配置错误、没有断网的失败不重试，第一次就停", () => {
    const run = replayFailure(onlyLine(build448, "No profiles for"));
    expect(run.status).toBe(1);
    expect(run.stderr).not.toContain("TESTFLIGHT_EXPORT_RETRY");
    expect(run.stderr).toContain("TESTFLIGHT_EXPORT_FAILED attempt=1 reason=not-network");
  });

  it("命令成功时只跑一次、原样返回成功", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "export-retry-"));
    const result = spawnSync(script, ["3", "0", path.join(dir, "export.log"), "--", "true"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("testflight.sh 的导出上传走这个重试，归档那步不重跑", () => {
    const source = readFileSync(
      path.join(repositoryRoot, "clients/apple/scripts/testflight.sh"),
      "utf8",
    );
    expect(source).toMatch(
      /"\$here\/retry-export-on-network\.sh" 3 60 "\$work\/export\.log" -- \\\n\s+xcodebuild -exportArchive/u,
    );
    expect(source.match(/retry-export-on-network/gu)).toHaveLength(1);
  });
});
