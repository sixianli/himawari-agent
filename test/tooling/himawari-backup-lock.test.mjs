import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const backup = path.resolve(
  import.meta.dirname,
  "../../scripts/operations/backup/himawari-backup.py",
);
const directories = [];
const holders = [];

afterEach(() => {
  for (const holder of holders.splice(0)) holder.kill("SIGKILL");
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function host() {
  const root = mkdtempSync(path.join(os.tmpdir(), "backup-lock-"));
  directories.push(root);
  const work = path.join(root, "work");
  mkdirSync(work);
  const settings = path.join(root, "settings.json");
  writeFileSync(
    settings,
    JSON.stringify({
      repository: "rclone:himawari-oci:bucket/restic",
      serviceAccount: os.userInfo().username,
      config: path.join(root, "config.json"),
      stateRoot: path.join(root, "state"),
      unitPath: path.join(root, "missing.service"),
      releasesRoot: path.join(root, "releases"),
      workRoot: work,
      passwordFile: path.join(root, "password"),
      rcloneConfig: path.join(root, "rclone.conf"),
      retention: {},
      sources: [],
      notBackedUp: [],
      keepLocal: 1,
    }),
  );
  return { settings, lock: path.join(work, "backup.lock") };
}

function holdLock(lock, seconds) {
  const holder = spawn(
    "python3",
    [
      "-I",
      "-c",
      "import fcntl, sys, time\nf = open(sys.argv[1], 'w')\nfcntl.flock(f, fcntl.LOCK_EX)\nprint('held', flush=True)\ntime.sleep(float(sys.argv[2]))",
      lock,
      String(seconds),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  holders.push(holder);
  return new Promise((resolve) => holder.stdout.once("data", () => resolve(holder)));
}

function runBackup(settings, extra) {
  return new Promise((resolve) => {
    const child = spawn("python3", [
      "-I",
      backup,
      "--settings",
      settings,
      "run",
      "--reason",
      "pre-deploy",
      ...extra,
    ]);
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (status) => resolve({ status, stderr }));
  });
}

describe("himawari-backup lock", () => {
  it("[I-261210-n3jw] a pre-deploy backup waits for the daily backup to finish instead of failing the deploy", async () => {
    const { settings, lock } = host();
    await holdLock(lock, 1.5);
    const result = await runBackup(settings, ["--wait-seconds", "30"]);
    expect(result.stderr).toContain("BACKUP_WAITING");
    expect(result.stderr).not.toContain("BACKUP_ALREADY_RUNNING");
    expect(result.status).not.toBe(75);
  }, 20000);

  it("still refuses once the wait runs out, so a stuck backup cannot hold a deploy forever", async () => {
    const { settings, lock } = host();
    await holdLock(lock, 30);
    const result = await runBackup(settings, ["--wait-seconds", "1"]);
    expect(result.stderr).toContain("BACKUP_ALREADY_RUNNING");
    expect(result.status).toBe(75);
  }, 20000);

  it("refuses at once without a wait, as the daily timer does", async () => {
    const { settings, lock } = host();
    await holdLock(lock, 30);
    const result = await runBackup(settings, []);
    expect(result.stderr).not.toContain("BACKUP_WAITING");
    expect(result.status).toBe(75);
  }, 20000);
});
