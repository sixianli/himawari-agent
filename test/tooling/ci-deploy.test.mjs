import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "../../scripts/delivery-mode/ci-deploy.sh");
const entrySource = path.resolve(import.meta.dirname, "../../scripts/install/deploy-entry");
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function git(repo, ...args) {
  const child = spawnSync(
    "git",
    ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { encoding: "utf8" },
  );
  expect(child.status).toBe(0);
  return child.stdout.trim();
}

function workspace() {
  const repo = mkdtempSync(path.join(os.tmpdir(), "ci-deploy-"));
  directories.push(repo);
  for (const folder of ["scripts/delivery-mode", "scripts/deploy"])
    mkdirSync(path.join(repo, folder), { recursive: true });
  cpSync(script, path.join(repo, "scripts/delivery-mode/ci-deploy.sh"));
  writeFileSync(
    path.join(repo, "scripts/deploy/deploy.py"),
    "import sys\nprint('DEPLOY_PROGRAM', *sys.argv[1:], sys.stdin.buffer.read())\nsys.exit(7)\n",
  );
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "first");
  return { repo, commit: git(repo, "rev-parse", "HEAD") };
}

function entryLibrary() {
  const library = mkdtempSync(path.join(os.tmpdir(), "entry-library-"));
  directories.push(library, `${library}.old`);
  writeFileSync(path.join(library, "himawari-deploy-entry"), "old entry\n");
  return library;
}

const installedEntry = (library) =>
  readFileSync(path.join(library, "himawari-deploy-entry"), "utf8");

function run(repo, commit, environment = {}) {
  return spawnSync("bash", [path.join(repo, "scripts/delivery-mode/ci-deploy.sh")], {
    encoding: "utf8",
    input: "package",
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_DEPLOY_COMMIT: commit,
      HIMAWARI_DEPLOY_ENTRY_LIBRARY: path.join(repo, "no-entry-here"),
      ...environment,
    },
  });
}

describe("ci-deploy.sh", () => {
  it("[ADR-0447] hands the package it receives to the deploy program untouched and ends the way that program ends", () => {
    const { repo, commit } = workspace();
    const child = run(repo, commit);
    expect(child.stdout).toBe("DEPLOY_PROGRAM deploy b'package'\n");
    expect(child.status).toBe(7);
  });

  it.each([
    ["HOST_MISSING", { HIMAWARI_PACKET_HOST: "" }],
    ["HOST_UNSAFE", { HIMAWARI_PACKET_HOST: "a;b" }],
    ["COMMIT_INVALID", { HIMAWARI_DEPLOY_COMMIT: "main" }],
    ["SINCE_INVALID", { HIMAWARI_DEPLOY_SINCE: "main" }],
    ["CHECKOUT_MISMATCH", { HIMAWARI_DEPLOY_COMMIT: "0".repeat(40) }],
  ])("refuses with %s before the deploy program runs", (code, environment) => {
    const { repo, commit } = workspace();
    const child = run(repo, commit, environment);
    expect(child.stderr).toContain(`CI_DEPLOY_REFUSED ${code}`);
    expect(child.stdout).toBe("");
    expect(child.status).toBe(2);
  });

  it("[I-120] installs the deploy entry of the commit it runs so entry fixes reach the server", () => {
    const { repo, commit } = workspace();
    cpSync(entrySource, path.join(repo, "scripts/install/deploy-entry"), { recursive: true });
    const library = entryLibrary();
    mkdirSync(path.join(library, "shim"));
    const child = run(repo, commit, { HIMAWARI_DEPLOY_ENTRY_LIBRARY: library });
    expect(child.stdout).toContain(`CI_DEPLOY_ENTRY_UPDATED ${library} from ${commit}`);
    expect(installedEntry(library)).toBe(
      readFileSync(path.join(entrySource, "himawari-deploy-entry"), "utf8"),
    );
    expect(existsSync(path.join(library, "shim"))).toBe(false);
    const again = run(repo, commit, { HIMAWARI_DEPLOY_ENTRY_LIBRARY: library });
    expect(again.stdout).not.toContain("CI_DEPLOY_ENTRY_UPDATED");
  });

  it("[I-120] keeps the installed deploy entry when the new one does not parse, so a broken entry cannot lock everyone out of the server", () => {
    const { repo, commit } = workspace();
    const copied = path.join(repo, "scripts/install/deploy-entry");
    mkdirSync(copied, { recursive: true });
    writeFileSync(path.join(copied, "himawari-deploy-entry"), "#!/bin/bash\nif [[ broken\n");
    const library = entryLibrary();
    const child = run(repo, commit, { HIMAWARI_DEPLOY_ENTRY_LIBRARY: library });
    expect(child.stderr).toContain("CI_DEPLOY_ENTRY_UPDATE_FAILED");
    expect(child.stdout).not.toContain("CI_DEPLOY_ENTRY_UPDATED");
    expect(installedEntry(library)).toBe("old entry\n");
    expect(
      readdirSync(path.dirname(library)).filter((name) =>
        name.startsWith(`${path.basename(library)}.new.`),
      ),
    ).toEqual([]);
  });
});
