import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const script = path.join(repositoryRoot, "scripts/ci/saved-packages.sh");

let root;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "saved-packages-"));
  for (const directory of ["bin", "lists/partial", "archives/partial", "saved"])
    mkdirSync(path.join(root, directory), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const at = (...parts) => path.join(root, ...parts);
const command = (name, body) => {
  writeFileSync(at("bin", name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(at("bin", name), 0o755);
};
const run = (action, ...names) =>
  spawnSync("bash", [script, action, at("saved"), at("archives"), at("bin/node"), ...names], {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: {
      PATH: `${at("bin")}:${process.env.PATH}`,
      CI_APT_LISTS: at("lists"),
      CALLS: at("calls"),
    },
  });

describe("CI 机器装 Ubuntu 软件包时先用存好的那份", () => {
  it("存下来的那份够用时，不更新软件源也不下载，一次装完", () => {
    writeFileSync(at("lists/noble_Packages"), "index");
    writeFileSync(at("lists/lock"), "");
    writeFileSync(at("archives/restic.deb"), "deb");
    command("chown", "exit 0");
    command("node", "echo 'All system dependencies are installed.'");
    command("apt-get", 'echo "$*" >> "$CALLS"');
    expect(run("keep", "restic", "libnss3").status).toBe(0);
    expect(readdirSync(at("saved/lists"))).toEqual(["noble_Packages"]);

    for (const directory of ["lists", "archives"]) {
      rmSync(at(directory), { recursive: true });
      mkdirSync(at(directory));
    }
    const result = run("install");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("CI_SAVED_PACKAGES installed 2 without the network");
    expect(existsSync(at("archives/restic.deb"))).toBe(true);
    expect(existsSync(at("lists/noble_Packages"))).toBe(true);
    expect(readFileSync(at("calls"), "utf8").trim().split("\n")).toEqual([
      "install -y -q --no-download --no-install-recommends restic libnss3",
    ]);
  });

  it("没存过、存的不全、或者装完浏览器还缺库，都报失败，让外面改走网络", () => {
    command("node", "echo 'Missing system dependencies (1):'; echo '  libnew'; exit 1");
    command("apt-get", "exit 0");
    expect(run("install").status).not.toBe(0);

    mkdirSync(at("saved/lists"), { recursive: true });
    mkdirSync(at("saved/archives"), { recursive: true });
    writeFileSync(at("saved/lists/noble_Packages"), "index");
    writeFileSync(at("saved/archives/restic.deb"), "deb");
    writeFileSync(at("saved/names"), "restic\n");
    expect(run("install").status, "新的 Playwright 多要一个库").not.toBe(0);

    command("node", "exit 0");
    expect(run("install").status).toBe(0);
    command("apt-get", "echo 'E: Unable to fetch some archives' >&2; exit 100");
    expect(run("install").status, "缺一个包").not.toBe(0);
  });

  it("要存哪些包，由脚本自己的清单加 Playwright 说缺的那些算出来", () => {
    command(
      "node",
      "echo 'Missing system dependencies (2):'; echo '  libasound2t64'; echo '  libnss3'; exit 1",
    );
    const result = run("list", "restic", "socat");
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([
      "restic",
      "socat",
      "libasound2t64",
      "libnss3",
    ]);
  });
});
