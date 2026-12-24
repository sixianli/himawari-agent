import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const scripts = path.join(repositoryRoot, "clients/apple/scripts");
const read = (file) => readFileSync(path.join(repositoryRoot, file), "utf8");
const root = "cua-driver-rs-9.9.9-darwin-arm64-cli";
const executable = "CuaDriver.app/Contents/MacOS/cua-driver";

let work;
let pin;

const fetchDriver = (name, changes = {}) => {
  const pinFile = path.join(work, `${name}.json`);
  writeFileSync(pinFile, JSON.stringify({ ...pin, ...changes }));
  const out = path.join(work, name);
  const result = spawnSync(
    "bash",
    [path.join(scripts, "fetch-mac-driver.sh"), pinFile, path.join(work, "cache"), out],
    { encoding: "utf8" },
  );
  return { ...result, out };
};

beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), "mac-driver-"));
  const source = path.join(work, "source");
  mkdirSync(path.join(source, root, path.dirname(executable)), { recursive: true });
  writeFileSync(path.join(source, root, executable), "driver bytes");
  writeFileSync(path.join(source, root, "LICENSE"), "MIT");
  writeFileSync(path.join(source, root, "THIRD_PARTY_NOTICES.md"), "notices");
  const archive = path.join(work, "driver.tar.gz");
  expect(spawnSync("tar", ["-czf", archive, "-C", source, root]).status).toBe(0);
  pin = {
    version: "9.9.9",
    url: `file://${archive}`,
    sha256: createHash("sha256").update(readFileSync(archive)).digest("hex"),
    root,
    executable,
    notices: ["LICENSE", "THIRD_PARTY_NOTICES.md"],
  };
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("操作 Mac 软件的引擎装进 App 之前先核对", () => {
  it("校验和对不上就失败，不留下程序，也不留进缓存", () => {
    const result = fetchDriver("wrong", { sha256: "0".repeat(64) });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("MAC_DRIVER_CHECKSUM_MISMATCH");
    expect(existsSync(result.out)).toBe(false);
    expect(readdirSync(path.join(work, "cache"))).toEqual([]);
  });

  it("对得上才取出程序和它的许可证；第二次用缓存，不再下载", () => {
    const first = fetchDriver("right");
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    expect(readFileSync(path.join(first.out, "cua-driver"), "utf8")).toBe("driver bytes");
    expect(statSync(path.join(first.out, "cua-driver")).mode & 0o111).not.toBe(0);
    expect(readdirSync(path.join(first.out, "notices")).sort()).toEqual([
      "LICENSE",
      "THIRD_PARTY_NOTICES.md",
    ]);
    const again = fetchDriver("again", { url: "file:///nonexistent.tar.gz" });
    expect(again.status).toBe(0);
    expect(readFileSync(path.join(again.out, "cua-driver"), "utf8")).toBe("driver bytes");
  });

  it("缓存里的包被改过就重新下载", () => {
    expect(fetchDriver("before").status).toBe(0);
    writeFileSync(path.join(work, "cache", `${pin.sha256}.tar.gz`), "changed");
    const result = fetchDriver("after");
    expect(result.status).toBe(0);
    expect(readFileSync(path.join(result.out, "cua-driver"), "utf8")).toBe("driver bytes");
  });

  it("仓库锁的是一个写死版本的下载地址，版本、地址和目录名一致", () => {
    const locked = JSON.parse(read("clients/apple/mac-driver/pin.json"));
    expect(locked.sha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(locked.url).toBe(
      `${locked.repository}/releases/download/cua-driver-rs-v${locked.version}/cua-driver-rs-${locked.version}-darwin-arm64-cli.tar.gz`,
    );
    expect(locked.root).toBe(`cua-driver-rs-${locked.version}-darwin-arm64-cli`);
  });

  it("正式版带引擎，出包时查它的签名；调试版默认不带", () => {
    const project = read("clients/apple/App/Himawari.xcodeproj/project.pbxproj");
    const settings = (name) =>
      [
        ...project.matchAll(
          /HIMAWARI_EMBED_MAC_DRIVER = (YES|NO);[\s\S]*?name = (Debug|Release);/gu,
        ),
      ].find((match) => match[2] === name)?.[1];
    expect(settings("Release")).toBe("YES");
    expect(settings("Debug")).toBe("NO");
    expect(project).toMatch(
      /3FBFC5190EE4CEED843EBB66 \/\* Resources \*\/,\n\t+\w{24} \/\* Embed Mac Driver \*\//u,
    );
    const release = read("clients/apple/scripts/mac-release.sh");
    expect(release).toContain('"$here/sign-mac-driver.sh" check "$app" -');
    expect(release.indexOf('sign_driver "$export_dir/$app_name"')).toBeLessThan(
      release.indexOf('codesign --verify --deep --strict --verbose=2 "$export_dir/$app_name"'),
    );
  });
});

describe("试引擎的结论", () => {
  const good = {
    grants: { pictures: false },
    steps: [{ app: "a", name: "type", passed: true, note: "" }],
    typing: {
      pressedOnKeyboard: 0,
      sentByTheTrial: 40,
      arrivedInOurWindow: 40,
      repeats: 0,
      pressedDuringMenus: 0,
      focusLosses: [],
    },
    pointerMovedWithoutTheMouse: false,
    memory: { peakBytes: 60_000_000, highestSeenBytes: 50_000_000, goneAfterStop: true },
  };
  const judge = (name, changes, pictures = "no") => {
    const file = path.join(work, `report-${name}.json`);
    writeFileSync(file, JSON.stringify({ ...good, ...changes }));
    return spawnSync(
      "python3",
      ["-I", path.join(scripts, "mac-driver-trial-verdict.py"), file, pictures],
      { encoding: "utf8" },
    );
  };

  it("每一步都成、一个字没丢、停了就退出，才算过", () => {
    const result = judge("good", {});
    expect(result.stdout).toContain(
      "MAC_DRIVER_TRIAL_PASSED pictures=no steps=1 peak_memory_mb=60",
    );
    expect(result.status).toBe(0);
  });

  it.each([
    [
      "step",
      { steps: [{ app: "a", name: "type", passed: false, note: "x" }] },
      "a: type did not work",
    ],
    ["none", { steps: [] }, "no step ran"],
    [
      "lost",
      { typing: { ...good.typing, arrivedInOurWindow: 39, pressedDuringMenus: 7 } },
      "typed 40 keys, 39 arrived; 7 were pressed while a menu command ran",
    ],
    ["silent", { typing: { ...good.typing, sentByTheTrial: 0 } }, "nobody typed"],
    [
      "front",
      {
        typing: {
          ...good.typing,
          focusLosses: [{ during: "a: type", wentTo: "com.apple.TextEdit" }],
        },
      },
      "com.apple.TextEdit came to the front during a: type",
    ],
    ["pointer", { pointerMovedWithoutTheMouse: true }, "the pointer moved"],
    ["stays", { memory: { ...good.memory, goneAfterStop: false } }, "still running"],
    ["early", { problem: "no window" }, "stopped early: no window"],
  ])("%s 就判没过并写明原因", (name, changes, reason) => {
    const result = judge(name, changes);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(reason);
  });

  it("[I-261224-fofh] 没给录屏权限和给了录屏权限各跑一遍，跑错了就不算过", () => {
    const script = read("clients/apple/scripts/mac-driver-trial.sh");
    const at = (line) => script.indexOf(`\n${line}\n`);
    expect(at("allow kTCCServiceAccessibility")).toBeGreaterThan(0);
    expect(at("try_it no without || failed=1")).toBeGreaterThan(
      at("allow kTCCServiceAccessibility"),
    );
    expect(at("allow kTCCServiceScreenCapture")).toBeGreaterThan(
      at("try_it no without || failed=1"),
    );
    expect(at("try_it yes with || failed=1")).toBeGreaterThan(at("allow kTCCServiceScreenCapture"));
    const clicked = { app: "a", name: "click on the picture", passed: true, note: "" };
    expect(judge("mixed", { grants: { pictures: true } }).stdout).toContain("ran the other way");
    expect(judge("unclicked", { grants: { pictures: true } }, "yes").stdout).toContain(
      "never clicked on the picture",
    );
    expect(judge("both", { grants: { pictures: true }, steps: [clicked] }, "yes").status).toBe(0);
  });
});
