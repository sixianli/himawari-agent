import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const TYPE = "com.apple.CoreSimulator.SimDeviceType.";
const RUNTIME = "com.apple.CoreSimulator.SimRuntime.";
const runtime = (system, version, names) => ({
  identifier: `${RUNTIME}${system}-${version.replace(".", "-")}`,
  version,
  supportedDeviceTypes: names.map((name) => ({
    name,
    identifier: `${TYPE}${name.replaceAll(" ", "-")}`,
  })),
});

function pick(...runtimes) {
  const bin = mkdtempSync(path.join(tmpdir(), "review-iphone-"));
  writeFileSync(path.join(bin, "runtimes.json"), JSON.stringify({ runtimes }));
  writeFileSync(path.join(bin, "xcrun"), `#!/usr/bin/env bash\ncat "${bin}/runtimes.json"\n`);
  chmodSync(path.join(bin, "xcrun"), 0o755);
  const ran = spawnSync(
    "bash",
    [path.join(repositoryRoot, "clients/apple/scripts/review-iphone.sh")],
    { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
  );
  rmSync(bin, { recursive: true });
  return ran;
}

describe("截图用哪台 390 点宽的 iPhone 模拟器", () => {
  it("只挑新系统装得上的那一款，不写死型号（运行 53065784300 在新系统上建 iPhone 16e，报 Incompatible device）", () => {
    const ran = pick(
      runtime("iOS", "27.0", ["iPhone 16e", "iPhone 17e"]),
      runtime("iOS", "27.10", ["iPhone 17e", "iPhone 18 Pro"]),
      runtime("iOS", "27.9", ["iPhone 17e", "iPhone 18e"]),
      runtime("watchOS", "28.0", ["Apple Watch"]),
    );
    expect(ran.stdout).toBe(`${TYPE}iPhone-17e ${RUNTIME}iOS-27-10\n`);
  });

  it("一款都没有就停下，列出能用的，不悄悄换屏幕宽度", () => {
    const ran = pick(runtime("iOS", "27.0", ["iPhone Duo", "iPhone 18 Pro"]));
    expect(ran.status).not.toBe(0);
    expect(ran.stderr).toContain("REVIEW_IPHONE_MISSING");
    expect(ran.stderr).toContain("iPhone 18 Pro, iPhone Duo");
  });
});
