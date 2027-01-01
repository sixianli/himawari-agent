import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { realRestic } from "../support/backup-server.mjs";
import { quickRestic } from "../support/quick-restic.mjs";

const root = mkdtempSync(path.join(os.tmpdir(), "quick-restic-test-"));
const real = realRestic();
const quick = quickRestic(real);
afterAll(() => rmSync(root, { recursive: true, force: true }));

function restic(program, name, password, ...arguments_) {
  const passwordFile = path.join(root, `${password}.password`);
  writeFileSync(passwordFile, `${password}\n`);
  return spawnSync(program, arguments_, {
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      HOME: root,
      RESTIC_REPOSITORY: path.join(root, name),
      RESTIC_PASSWORD_FILE: passwordFile,
      RESTIC_CACHE_DIR: path.join(root, "cache"),
    },
  });
}

const keyOf = (name) => {
  const [file] = readdirSync(path.join(root, name, "keys"));
  return JSON.parse(readFileSync(path.join(root, name, "keys", file), "utf8"));
};

describe("备份测试用的 restic 只把开锁的代价调低，别的都是真的", () => {
  it("真的 restic 打得开它建的仓库，存进去、查一遍、取回来都对；换一个密码打不开", () => {
    expect(restic(quick, "quick", "right", "init").status).toBe(0);
    const kept = path.join(root, "kept.txt");
    writeFileSync(kept, "留着");
    expect(restic(real, "quick", "right", "backup", kept).status).toBe(0);
    expect(restic(real, "quick", "right", "check", "--read-data").status).toBe(0);
    expect(restic(real, "quick", "right", "dump", "latest", kept).stdout).toBe("留着");
    const wrong = restic(real, "quick", "wrong", "snapshots");
    expect(wrong.status).not.toBe(0);
    expect(wrong.stderr).toContain("wrong password");
  });

  it("和真的 init 建出来的仓库样子一样，只有开锁的代价不同；已经有仓库时照样拒绝", () => {
    expect(restic(real, "real", "right", "init").status).toBe(0);
    const shape = (name) =>
      Object.keys(JSON.parse(restic(real, name, "right", "cat", "config").stdout));
    expect(shape("quick")).toEqual(shape("real"));
    expect(Object.keys(keyOf("quick")).sort()).toEqual(Object.keys(keyOf("real")).sort());
    expect(keyOf("quick").N).toBeLessThan(keyOf("real").N);
    const again = restic(quick, "quick", "right", "init");
    expect(again.status).not.toBe(0);
    expect(again.stderr).toContain("already");
  });
});
