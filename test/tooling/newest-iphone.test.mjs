import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const scripts = path.join(repositoryRoot, "clients/apple/scripts");
const runtime = (version) => `com.apple.CoreSimulator.SimRuntime.iOS-${version}`;
const phones = (version, names) => ({
  [runtime(version)]: names.map((name) => ({ name, udid: `${name} on ${version}` })),
});

function pick(devices, ...asked) {
  const bin = mkdtempSync(path.join(tmpdir(), "newest-iphone-"));
  writeFileSync(path.join(bin, "devices.json"), JSON.stringify({ devices }));
  writeFileSync(path.join(bin, "xcrun"), `#!/usr/bin/env bash\ncat "${bin}/devices.json"\n`);
  chmodSync(path.join(bin, "xcrun"), 0o755);
  const ran = spawnSync("bash", [path.join(scripts, "newest-iphone.sh"), ...asked], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  rmSync(bin, { recursive: true });
  return ran;
}

describe("跑测试用哪台 iPhone 模拟器", () => {
  it("xcode-27 的机器把折叠的 iPhone Duo 排在最前面，仍选最新系统上的直板 Pro（运行 52913802778 选中 Duo，三条测试因屏幕不同而红）", () => {
    const ran = pick({
      ...phones("27-2", [
        "iPhone Duo",
        "iPhone 17",
        "iPhone 18 Pro",
        "iPhone 18 Pro Max",
        "iPhone Air",
      ]),
      ...phones("27-0", ["iPhone 17", "iPhone 18 Pro"]),
      "com.apple.CoreSimulator.SimRuntime.watchOS-27-0": [{ name: "Apple Watch", udid: "watch" }],
    });
    expect(ran.stdout).toBe("iPhone 18 Pro on 27-2\n");
  });

  it("最新系统里只有 Duo 时用次新系统的 Pro；型号和系统都按数字比", () => {
    const ran = pick({
      ...phones("27-9", ["iPhone 9 Pro", "iPhone 18 Pro"]),
      ...phones("27-10", ["iPhone Duo"]),
    });
    expect(ran.stdout).toBe("iPhone 18 Pro on 27-9\n");
  });

  it("一台直板 Pro 都没有就停下，列出有哪些，不悄悄换一种屏幕", () => {
    const ran = pick(phones("27-2", ["iPhone Duo", "iPhone Air"]));
    expect(ran.status).not.toBe(0);
    expect(ran.stderr).toContain("NEWEST_IPHONE_MISSING");
    expect(ran.stderr).toContain("iPhone Air, iPhone Duo");
  });

  it("另建一台模拟器时，型号和系统取自同一台现成的，不会拼出装不到一起的两样（运行 53066215946 报 Incompatible device）", () => {
    const made = (version, model) => ({
      [runtime(version)]: [
        { name: model, udid: model, deviceTypeIdentifier: model.replaceAll(" ", "-") },
      ],
    });
    const ran = pick(
      { ...made("27-2", "iPhone 18 Pro"), ...made("26-4", "iPhone 17 Pro") },
      "model",
    );
    expect(ran.stdout).toBe(`iPhone-18-Pro ${runtime("27-2")}\n`);
    const bench = readFileSync(path.join(scripts, "scroll-bench.sh"), "utf8");
    expect(bench).toContain("newest-iphone.sh");
    expect(bench).not.toMatch(/simctl list/u);
  });

  it("别处不再自己挑：按名字以 iPhone 开头取一台的写法只会挑到排在最前或最后的那台", () => {
    const workflows = path.join(repositoryRoot, ".github/workflows");
    const files = [scripts, workflows].flatMap((folder) =>
      readdirSync(folder, { recursive: true })
        .filter((name) => /\.(?:sh|mjs|ya?ml)$/u.test(name))
        .map((name) => path.join(folder, name)),
    );
    const own = files.filter((file) =>
      /startsw?ith\(\\?"iPhone/iu.test(readFileSync(file, "utf8")),
    );
    expect(own).toEqual([]);
  });
});
