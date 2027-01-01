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
      retention: { hourly: 24, daily: 7, weekly: 4, preDeploy: 5, manual: 5, drill: 2 },
      sources: [],
      notBackedUp: [],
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
  it("when a pre-deploy backup fails, with only the error code", () => {
    const fixture = host({ restic: wrongPassword });
    const child = backupCommand(fixture, "run", "--reason", "pre-deploy");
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
      reason: "pre-deploy",
      code: "BACKUP_PASSWORD_WRONG",
    });
    expect(new Date(event.at).toISOString()).toBe(event.at);
    expect(JSON.stringify(event)).not.toContain("secret-bucket");
    expect(existsSync(args[args.indexOf("--event-file") + 1])).toBe(false);
  });

  it("when the backup a restore drill starts with fails, as a failed backup and not as one that cannot be restored", () => {
    const fixture = host({ restic: wrongPassword });
    const child = backupCommand(fixture, "drill");
    expect(child.status).toBe(1);
    expect(child.stderr).toContain("DRILL_FAILED BACKUP_PASSWORD_WRONG");
    expect(pushed(fixture).event).toMatchObject({
      state: "failed",
      job: "backup",
      reason: "drill",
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

  it("stays quiet when one hourly backup fails, leaving the check to speak if failures keep up", () => {
    const fixture = host({ restic: wrongPassword });
    const child = backupCommand(fixture, "run", "--reason", "hourly");
    expect(child.status).toBe(1);
    expect(child.stderr).toContain("BACKUP_FAILED BACKUP_PASSWORD_WRONG");
    expect(existsSync(path.join(fixture.record, "0.args"))).toBe(false);
  });

  it("when no backup succeeded within the allowed hours, not counting drills", () => {
    const fixture = host({ restic: snapshotsAgo(["hourly", 4], ["daily", 31], ["drill", 1]) });
    const child = backupCommand(fixture, "check", "--max-age-hours", "3");
    expect(child.status).toBe(1);
    expect(child.stdout).toContain("BACKUP_CHECK_STALE");
    const { event } = pushed(fixture);
    expect(event).toMatchObject({ schemaVersion: 1, state: "stale", copy: "every" });
    expect(Date.parse(event.at) - Date.parse(event.lastSuccessAt)).toBeGreaterThan(
      4 * 3_600_000 - 60_000,
    );
  });

  it("when there has never been a backup", () => {
    const fixture = host({ restic: snapshotsAgo(["drill", 2]) });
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

  it("and stays quiet while a recent backup of any scheduled kind exists", () => {
    const fixture = host({ restic: snapshotsAgo(["daily", 30], ["pre-deploy", 1]) });
    const child = backupCommand(fixture, "check", "--max-age-hours", "3");
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("BACKUP_CHECK_OK");
    expect(existsSync(path.join(fixture.record, "0.args"))).toBe(false);
  });
});

const followed = JSON.parse(
  readFileSync(
    path.resolve(import.meta.dirname, "../../scripts/operations/backup/cloudflare-storage.json"),
    "utf8",
  ),
).follow;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const replay = `import datetime, importlib.util, io, json, sys
spec = importlib.util.spec_from_file_location("backup", sys.argv[1])
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)
for at, behind in json.load(sys.stdin):
    with open(sys.argv[3], "w") as handle:
        json.dump({"followedAt": at - behind, "startedAt": 0}, handle)
    moment = datetime.datetime.fromtimestamp(at, datetime.timezone.utc)
    backup.main(["--settings", sys.argv[2], "check-follow"], clock=lambda: moment, output=io.StringIO())`;

function followingHost() {
  const fixture = host({ restic: "exit 97" });
  const stateDirectory = path.join(fixture.root, "follow");
  mkdirSync(stateDirectory);
  const rcloneConfig = path.join(fixture.root, "rclone-cloudflare.conf");
  writeFileSync(rcloneConfig, "");
  executable(
    path.join(fixture.root, "systemctl"),
    "#!/bin/sh\necho ActiveState=active\necho ActiveEnterTimestamp=@0\n",
  );
  const settings = JSON.parse(readFileSync(fixture.settings, "utf8"));
  writeFileSync(
    fixture.settings,
    JSON.stringify({
      ...settings,
      systemctlPath: path.join(fixture.root, "systemctl"),
      follow: { ...followed, stateDirectory, rcloneConfig },
    }),
  );
  return { ...fixture, status: path.join(stateDirectory, "status.json") };
}

function everyMinute(from, to, behindAt) {
  const checks = [];
  for (let at = from; at <= to; at += MINUTE) checks.push([at / 1_000, behindAt(at) / 1_000]);
  return checks;
}

function told(fixture, checks) {
  const child = spawnSync(
    "python3",
    ["-I", "-c", replay, backup, fixture.settings, fixture.status],
    {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin" },
      input: JSON.stringify(checks),
    },
  );
  expect(child.status, child.stderr).toBe(0);
  return events(fixture).map(({ state, at }) => [state, at]);
}

function events(fixture) {
  return readdirSync(fixture.record)
    .filter((name) => name.endsWith(".json"))
    .sort((left, right) => Number.parseInt(left, 10) - Number.parseInt(right, 10))
    .map((name) => JSON.parse(readFileSync(path.join(fixture.record, name), "utf8")));
}

const ALERTS_ON_NEW_YEARS_DAY = [
  "07:41:08",
  "08:00:49",
  "09:07:11",
  "09:39:41",
  "09:58:33",
  "10:14:15",
  "10:28:53",
  "10:49:44",
  "11:01:13",
  "11:21:03",
  "11:34:33",
  "11:50:17",
  "12:04:58",
].map((time) => Date.parse(`2027-01-01T${time}.000Z`));
const FIRST = ALERTS_ON_NEW_YEARS_DAY[0];
const LAST = ALERTS_ON_NEW_YEARS_DAY.at(-1);
const onNewYearsDay = (at) => {
  const since = ALERTS_ON_NEW_YEARS_DAY.map((alert) => at - alert).find(
    (past) => past >= 0 && past < 2 * MINUTE,
  );
  return since === undefined ? 10_000 : 305_000 + since;
};
const iso = (at) => new Date(at).toISOString();

describe("himawari-backup says one trouble once", () => {
  it("[I-270101-37gt] the copy that fell behind and caught up 13 times on 2027-01-01 is one event, and one more when it has held for a day", () => {
    const fixture = followingHost();
    const thatDay = everyMinute(FIRST, LAST + 2 * MINUTE, onNewYearsDay);
    expect(
      thatDay.filter(([, behind]) => behind > followed.staleAfterSeconds).length,
    ).toBeGreaterThan(ALERTS_ON_NEW_YEARS_DAY.length);
    expect(told(fixture, thatDay)).toEqual([["stale", iso(FIRST)]]);

    const fine = (from, to) => [from, to].map((at) => [at / 1_000, 10]);
    expect(told(fixture, fine(LAST + HOUR, LAST + 23 * HOUR))).toHaveLength(1);
    expect(told(fixture, fine(LAST + 25 * HOUR, LAST + 26 * HOUR))).toEqual([
      ["stale", iso(FIRST)],
      ["recovered", iso(LAST + 25 * HOUR)],
    ]);
    const nextTime = LAST + 30 * HOUR;
    expect(told(fixture, [[nextTime / 1_000, 301]]).at(-1)).toEqual(["stale", iso(nextTime)]);
  });

  it("[I-270101-37gt] [reverse] one that catches up and then stays behind past an hour is told again, once", () => {
    const fixture = followingHost();
    const stuckFrom = FIRST + 2 * HOUR;
    const checks = everyMinute(FIRST, stuckFrom + 5 * HOUR, (at) =>
      at < FIRST + 2 * MINUTE ? 305_000 : at < stuckFrom ? 10_000 : at - stuckFrom + 10_000,
    );
    expect(told(fixture, checks)).toEqual([
      ["stale", iso(FIRST)],
      ["stale", iso(stuckFrom + HOUR)],
    ]);
  });

  it("[I-270101-37gt] no hourly backup is told once however often it is checked, and ends with the next good one", () => {
    const fixture = host({ restic: snapshotsAgo(["hourly", 5]) });
    for (const _ of [1, 2, 3]) backupCommand(fixture, "check", "--max-age-hours", "3");
    executable(path.join(fixture.root, "restic"), `#!/bin/sh\n${snapshotsAgo(["hourly", 1])}\n`);
    for (const _ of [1, 2]) backupCommand(fixture, "check", "--max-age-hours", "3");
    expect(readdirSync(fixture.record).filter((name) => name.endsWith(".json"))).toHaveLength(2);
    expect(pushed(fixture, 0).event).toMatchObject({ state: "stale", copy: "every" });
    expect(pushed(fixture, 2).event).toMatchObject({ state: "recovered", copy: "every" });
  });

  it("[ADR-0452-D3] hourly backups that stop while another copy is still fresh are not called lost data, and become it once that copy is old too", () => {
    const fixture = followingHost();
    executable(path.join(fixture.root, "restic"), `#!/bin/sh\n${snapshotsAgo(["hourly", 5])}\n`);
    const followedAgo = (hours) =>
      writeFileSync(
        fixture.status,
        JSON.stringify({ followedAt: Date.now() / 1_000 - hours * 3_600, startedAt: 0 }),
      );
    const check = () => backupCommand(fixture, "check", "--max-age-hours", "3");
    followedAgo(0.1);
    check();
    expect(pushed(fixture, 0).event).toMatchObject({ state: "stale" });
    expect(pushed(fixture, 0).event.copy).toBeUndefined();
    followedAgo(4);
    for (const _ of [1, 2]) check();
    expect(events(fixture).slice(1)).toEqual([
      expect.objectContaining({ state: "stale", copy: "every" }),
    ]);
    followedAgo(0.1);
    for (const _ of [1, 2]) check();
    expect(events(fixture).slice(2)).toEqual([
      expect.objectContaining({ state: "recovered", copy: "every" }),
    ]);
  });

  it("[ADR-0452-D3] a list that stays unreadable counts by the newest copy it last showed", () => {
    const fixture = host({ restic: snapshotsAgo(["hourly", 1]) });
    const check = (hours) => backupCommand(fixture, "check", "--max-age-hours", String(hours));
    check(3);
    executable(path.join(fixture.root, "restic"), `#!/bin/sh\n${wrongPassword}\n`);
    check(3);
    expect(events(fixture)).toEqual([expect.objectContaining({ state: "failed", job: "check" })]);
    check(0);
    expect(events(fixture).slice(1)).toEqual([
      expect.objectContaining({ state: "stale", copy: "every" }),
    ]);
  });
});
