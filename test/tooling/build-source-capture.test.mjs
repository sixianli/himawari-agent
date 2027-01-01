import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { relativeModuleClosure } from "../../scripts/ci/source-inputs.mjs";
import { sourceTreeDigest } from "../../scripts/ci/verify-artifact.mjs";

const TEMPLATE = "scripts/delivery-mode/release-package/capture-build-source-inputs.template.mjs";
const BUILD_ENTRYPOINTS = [
  "scripts/ci/build.mjs",
  "scripts/package-node-runtime.mjs",
  "scripts/generate-artifact-manifest.mjs",
];
const COPIED = [
  "scripts/ci",
  "packages/domain",
  "ci",
  "package.json",
  "package-lock.json",
  "tsconfig.node-build.json",
];

let root;
let source;
let revision;
const git = (...args) => execFileSync("git", args, { cwd: source, encoding: "utf8" }).trim();

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "build-source-capture-")));
  source = path.join(root, "source");
  mkdirSync(source);
  symlinkSync(path.join(repositoryRoot, "node_modules"), path.join(root, "node_modules"));
  const programs = await relativeModuleClosure(repositoryRoot, BUILD_ENTRYPOINTS);
  const wanted = [...new Set([...COPIED, ...programs])];
  const archive = execFileSync(
    "tar",
    ["-cf", "-", "--hard-dereference", "--exclude=node_modules", ...wanted],
    {
      cwd: repositoryRoot,
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  execFileSync("tar", ["-xf", "-", "-C", source], { input: archive });
  git("init", "--quiet");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", "one");
  revision = git("rev-parse", "HEAD");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function capture() {
  const evidence = path.join(root, "evidence");
  const directory = path.join(evidence, "sixth-source-inputs-01");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const calls = path.join(root, "git-calls");
  const counted = path.join(root, "counted-git");
  writeFileSync(calls, "");
  writeFileSync(counted, `#!/bin/bash\necho call >> ${calls}\nexec /usr/bin/git "$@"\n`);
  chmodSync(counted, 0o755);
  const sha = (file) =>
    execFileSync("sha256sum", [path.join(source, file)], { encoding: "utf8" }).split(" ")[0];
  const values = {
    __BUILDER_SOURCE__: source,
    __BUILDER_EVIDENCE_ROOT__: evidence,
    __REVISION__: revision,
    __EXPECTED_DIGEST__: await sourceTreeDigest(source),
    __BUILDER_UID__: String(process.getuid()),
    __BUILDER_ARCH__: process.arch,
    __BUILDER_HOSTNAME__: os.hostname(),
    __BUILDER_HOME__: root,
    __BUILDER_VERIFY_ARTIFACT_SHA256__: sha("scripts/ci/verify-artifact.mjs"),
    __BUILDER_SOURCE_INPUTS_SHA256__: sha("scripts/ci/source-inputs.mjs"),
    '"/usr/bin/git"': JSON.stringify(counted),
    '"linux"': JSON.stringify(process.platform),
    '"v22.22.3"': JSON.stringify(process.version),
    '"127"': JSON.stringify(process.versions.modules),
  };
  const tool = path.join(directory, "capture-build-source-inputs.mjs");
  const rendered = Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(name, value),
    readFileSync(path.join(repositoryRoot, TEMPLATE), "utf8"),
  );
  writeFileSync(tool, rendered);
  const node = path.join(root, "node");
  copyFileSync(process.execPath, node);
  const child = spawnSync(node, [tool], {
    encoding: "utf8",
    cwd: "/",
    maxBuffer: 256 * 1024 * 1024,
  });
  return {
    exit: child.status,
    report: JSON.parse(child.stdout),
    gitCalls: readFileSync(calls, "utf8").split("\n").length - 1,
  };
}

describe("出包时核对源码和提交一致", () => {
  it("每个源码文件都和提交里的字节核对过，而且不再为每个文件起一次 git", async () => {
    const { exit, report, gitCalls } = await capture();
    expect(report.error).toBeNull();
    expect(exit).toBe(0);
    expect(report.records.length).toBeGreaterThan(50);
    expect(report.inputReadbacks.every((entry) => entry.gitBytesMatched && entry.after)).toBe(true);
    expect(gitCalls).toBeLessThan(20);
  });

  it("磁盘上的文件和提交里的不一样，就算 git 说工作区是干净的也拦下", async () => {
    const file = "packages/domain/package.json";
    git("update-index", "--assume-unchanged", file);
    writeFileSync(path.join(source, file), `${readFileSync(path.join(source, file), "utf8")}\n`);
    const { exit, report } = await capture();
    expect(exit).toBe(1);
    expect(report.error.message).toBe(`BUILD_CAPTURE_GIT_REVISION_BYTES_DIFFERENT:${file}`);
  });
});
