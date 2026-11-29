import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const backup = path.resolve(
  import.meta.dirname,
  "../../scripts/operations/backup/himawari-backup.py",
);
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function executable(file, content) {
  writeFileSync(file, content);
  chmodSync(file, 0o755);
}

function host({ restic, pushExit = 0 }) {
  const root = mkdtempSync(path.join(os.tmpdir(), "backup-alert-"));
  directories.push(root);
  const record = path.join(root, "pushes");
  mkdirSync(record);
  const serviceNode = path.join(root, "service-node/bin");
  mkdirSync(serviceNode, { recursive: true });
  executable(
    path.join(serviceNode, "node"),
    `#!/bin/sh\n[ "$1" = push ] || exit 98\nn=$(ls ${JSON.stringify(record)} | wc -l)\nprintf '%s\\n' "$*" > ${JSON.stringify(record)}/$n.args\nwhile [ $# -gt 0 ]; do [ "$1" = --event-file ] && cp "$2" ${JSON.stringify(record)}/$n.json; shift; done\nexit ${pushExit}\n`,
  );
  const release = path.join(root, "releases", "2026-11-29-first");
  mkdirSync(path.join(release, "bin"), { recursive: true });
  executable(path.join(release, "bin/himawari"), '#!/bin/sh\nexec node "$@"\n');
  const unit = path.join(root, "himawari-prod.service");
  writeFileSync(
    unit,
    `[Service]\nEnvironment=PATH=${serviceNode}:/usr/bin:/bin\nEnvironment=HOME=${root}\nExecStart=${release}/bin/himawari\n`,
  );
  executable(path.join(root, "restic"), `#!/bin/sh\n${restic}\n`);
  const settings = path.join(root, "settings.json");
  writeFileSync(
    settings,
    JSON.stringify({
      repository: "rclone:himawari-oci:secret-bucket/restic",
      serviceAccount: os.userInfo().username,
      config: path.join(root, "config.json"),
      stateRoot: path.join(root, "state"),
      unitPath: unit,
      releasesRoot: path.join(root, "releases"),
      workRoot: path.join(root, "work"),
      passwordFile: path.join(root, "password"),
      rcloneConfig: path.join(root, "rclone.conf"),
      resticPath: path.join(root, "restic"),
      retention: { daily: 7, weekly: 4, preDeploy: 5, drill: 2 },
      keepLocal: 3,
    }),
  );
  return { root, record, settings };
}

function backupCommand(fixture, ...command) {
  return spawnSync("python3", ["-I", backup, "--settings", fixture.settings, ...command], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin" },
  });
}

function pushed(fixture, index = 0) {
  return {
    args: readFileSync(path.join(fixture.record, `${index}.args`), "utf8")
      .trim()
      .split(" "),
    event: JSON.parse(readFileSync(path.join(fixture.record, `${index}.json`), "utf8")),
  };
}

const wrongPassword = 'echo "Fatal: wrong password or no key found" >&2\nexit 1';

function snapshotsAgo(...hoursAgo) {
  const now = Date.now();
  const rows = hoursAgo.map(([tag, hours], index) => ({
    short_id: `s${index}`,
    time: new Date(now - hours * 3_600_000).toISOString(),
    tags: [tag, `auto-${tag}-x`],
  }));
  return `[ "$1" = snapshots ] || exit 97\necho '${JSON.stringify(rows)}'`;
}

describe("himawari-backup tells the owner's iPhone", () => {
  it("when a daily backup fails, with only the error code", () => {
    const fixture = host({ restic: wrongPassword });
    const child = backupCommand(fixture, "run", "--reason", "daily");
    expect(child.status).toBe(1);
    expect(child.stderr).toContain("BACKUP_FAILED BACKUP_PASSWORD_WRONG");
    expect(child.stderr).toContain("BACKUP_ALERT_SENT");
    const { args, event } = pushed(fixture);
    expect(args.slice(0, 2)).toEqual(["push", "backup"]);
    expect(args).toContain("--config");
    expect(args[args.indexOf("--secret-dir") + 1]).toBe(path.join(fixture.root, "state/secrets"));
    expect(event).toMatchObject({
      schemaVersion: 1,
      state: "failed",
      job: "backup",
      reason: "daily",
      code: "BACKUP_PASSWORD_WRONG",
    });
    expect(new Date(event.at).toISOString()).toBe(event.at);
    expect(JSON.stringify(event)).not.toContain("secret-bucket");
    expect(existsSync(args[args.indexOf("--event-file") + 1])).toBe(false);
  });

  it("when a restore drill fails", () => {
    const fixture = host({ restic: wrongPassword });
    const child = backupCommand(fixture, "drill");
    expect(child.status).toBe(1);
    expect(child.stderr).toContain("DRILL_FAILED BACKUP_PASSWORD_WRONG");
    expect(pushed(fixture).event).toMatchObject({
      state: "failed",
      job: "drill",
      code: "BACKUP_PASSWORD_WRONG",
    });
  });

  it("keeps the backup's own exit code when the push itself fails", () => {
    const fixture = host({ restic: wrongPassword, pushExit: 3 });
    const child = backupCommand(fixture, "run", "--reason", "manual");
    expect(child.status).toBe(1);
    expect(child.stderr).toContain("BACKUP_ALERT_FAILED exit=3");
    expect(pushed(fixture).event.reason).toBe("manual");
  });

  it("when no daily backup succeeded within the allowed hours", () => {
    const fixture = host({ restic: snapshotsAgo(["daily", 31], ["pre-deploy", 2], ["drill", 1]) });
    const child = backupCommand(fixture, "check", "--max-age-hours", "26");
    expect(child.status).toBe(1);
    expect(child.stdout).toContain("BACKUP_CHECK_STALE");
    const { event } = pushed(fixture);
    expect(event).toMatchObject({ schemaVersion: 1, state: "stale" });
    expect(Date.parse(event.at) - Date.parse(event.lastSuccessAt)).toBeGreaterThan(
      31 * 3_600_000 - 60_000,
    );
  });

  it("when there has never been a daily backup", () => {
    const fixture = host({ restic: snapshotsAgo(["pre-deploy", 2]) });
    expect(backupCommand(fixture, "check").status).toBe(1);
    expect(pushed(fixture).event).toMatchObject({ state: "stale", lastSuccessAt: null });
  });

  it("when the snapshot list cannot be read", () => {
    const fixture = host({ restic: wrongPassword });
    const child = backupCommand(fixture, "check");
    expect(child.status).toBe(1);
    expect(pushed(fixture).event).toMatchObject({
      state: "failed",
      job: "check",
      code: "BACKUP_COMMAND_FAILED",
    });
  });

  it("and stays quiet while the daily backups are fresh", () => {
    const fixture = host({ restic: snapshotsAgo(["daily", 30], ["daily", 9]) });
    const child = backupCommand(fixture, "check", "--max-age-hours", "26");
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("BACKUP_CHECK_OK");
    expect(existsSync(path.join(fixture.record, "0.args"))).toBe(false);
  });
});
