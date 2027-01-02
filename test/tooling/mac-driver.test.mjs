import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const scripts = path.join(repositoryRoot, "clients/apple/scripts");
const read = (file) => readFileSync(path.join(repositoryRoot, file), "utf8");
const { homedir } = userInfo();
const env = {
  ...process.env,
  PATH: `${process.env.PATH}:${path.join(homedir, ".cargo/bin")}`,
  RUSTUP_HOME: process.env.RUSTUP_HOME ?? path.join(homedir, ".rustup"),
};
const host = /^host: (\S+)$/mu.exec(
  spawnSync("rustc", ["-vV"], { encoding: "utf8", env }).stdout ?? "",
)?.[1];

let work;
let source;

const git = (...args) => {
  const result = spawnSync(
    "git",
    ["-C", path.join(work, "upstream"), "-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { encoding: "utf8" },
  );
  expect(result.stderr).toBe("");
  return result.stdout.trim();
};

const readyDriver = (name, { cache = "cache", ...changes } = {}) => {
  const recipe = path.join(work, "recipe");
  writeFileSync(path.join(recipe, "source.json"), JSON.stringify({ ...source, ...changes }));
  const out = path.join(work, name);
  const result = spawnSync(
    "bash",
    [
      path.join(scripts, "ready-mac-driver.sh"),
      path.join(recipe, "source.json"),
      path.join(work, cache),
      out,
    ],
    { encoding: "utf8", env },
  );
  return { ...result, out, cache: path.join(work, cache) };
};
const says = ({ out }) =>
  spawnSync(path.join(out, "cua-driver"), { encoding: "utf8" }).stdout.trim();

beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), "mac-driver-"));
  const upstream = path.join(work, "upstream");
  mkdirSync(path.join(upstream, "rust/src"), { recursive: true });
  mkdirSync(path.join(work, "recipe"));
  const manifest = '[package]\nname = "cua-driver"\nversion = "9.9.9"\nedition = "2021"\n';
  writeFileSync(path.join(upstream, "rust/Cargo.toml"), manifest);
  writeFileSync(
    path.join(upstream, "rust/Cargo.lock"),
    'version = 3\n\n[[package]]\nname = "cua-driver"\nversion = "9.9.9"\n',
  );
  const main = path.join(upstream, "rust/src/main.rs");
  writeFileSync(main, 'fn main() {\n    println!("as published");\n}\n');
  writeFileSync(path.join(upstream, "LICENSE.md"), "MIT");
  git("init", "--quiet");
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  git("add", ".");
  git("commit", "--quiet", "-m", "published");
  writeFileSync(main, 'fn main() {\n    println!("with our patch");\n}\n');
  writeFileSync(path.join(work, "recipe/ours.patch"), `${git("diff")}\n`);
  source = {
    name: "cua-driver-9.9.9-himawari.1",
    repository: `file://${upstream}`,
    commit: git("rev-parse", "HEAD"),
    patch: "ours.patch",
    workspace: "rust",
    package: "cua-driver",
    target: host,
    deploymentTarget: "13.0",
    notices: { LICENSE: "LICENSE.md" },
  };
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("操作 Mac 软件的引擎从固定的源码编，用之前先核对", () => {
  it("没存过就编出带补丁的程序和它的许可证；第二次用存下的，不再取源码", () => {
    const first = readyDriver("first");
    expect(first.status, first.stderr).toBe(0);
    expect(says(first)).toBe("with our patch");
    expect(readFileSync(path.join(first.out, "notices/LICENSE"), "utf8")).toBe("MIT");
    renameSync(path.join(work, "upstream"), path.join(work, "away"));
    const again = readyDriver("again");
    renameSync(path.join(work, "away"), path.join(work, "upstream"));
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain("MAC_DRIVER_FROM_CACHE");
    expect(says(again)).toBe("with our patch");
  });

  it("存下的包被改过，或者整个没了，都重新编一份", () => {
    const before = readyDriver("before");
    const [archive] = readdirSync(before.cache).filter((file) => file.endsWith(".tar.gz"));
    writeFileSync(path.join(before.cache, archive), "changed");
    const changed = readyDriver("changed");
    expect(changed.status, changed.stderr).toBe(0);
    expect(changed.stdout).not.toContain("MAC_DRIVER_FROM_CACHE");
    expect(says(changed)).toBe("with our patch");
    rmSync(before.cache, { recursive: true });
    expect(says(readyDriver("gone"))).toBe("with our patch");
  });

  it.each([
    ["会变的名字", { commit: "main" }, "MAC_DRIVER_NOT_ONE_COMMIT"],
    ["取不到的提交", { commit: "0".repeat(40) }, "not our ref"],
  ])("源码写的是%s就失败，不留下程序，也不留进缓存", (_, changes, reason) => {
    const result = readyDriver("refused", { ...changes, cache: "refused-cache" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(reason);
    expect(existsSync(result.out)).toBe(false);
    expect(readdirSync(result.cache)).toEqual([]);
  });

  it("仓库写死了用哪一份源码，出包和试引擎用的是同一份", () => {
    const locked = JSON.parse(read("clients/apple/mac-driver/source.json"));
    expect(locked.commit).toMatch(/^[0-9a-f]{40}$/u);
    expect(locked.target).toBe("aarch64-apple-darwin");
    expect(existsSync(path.join(repositoryRoot, "clients/apple/mac-driver", locked.patch))).toBe(
      true,
    );
    const build = "ready-mac-driver.sh clients/apple/mac-driver/source.json";
    const release = read(".github/workflows/mac-release.yml");
    expect(release.indexOf(build)).toBeGreaterThan(0);
    expect(release.indexOf(build)).toBeLessThan(release.indexOf("mac-release.sh release"));
    expect(read(".github/workflows/apple-screens.yml")).toContain(build);
    expect(read("clients/apple/scripts/embed-mac-driver.sh")).toContain("mac-driver/source.json");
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
