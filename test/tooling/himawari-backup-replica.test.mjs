import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const backupDirectory = path.resolve(import.meta.dirname, "../../scripts/operations/backup");
const backup = path.join(backupDirectory, "himawari-backup.py");
const pins = JSON.parse(readFileSync(path.join(backupDirectory, "pins.json"), "utf8"));
const toolRoot = path.join(os.tmpdir(), `himawari-sqlite-rsync-${pins.sqliteRsync.version}`);
const sqliteRsync = path.join(toolRoot, "usr/local/bin/sqlite3_rsync");
const directories = [];

beforeAll(() => {
  const built = spawnSync(
    "bash",
    [path.join(backupDirectory, "install-backup.sh"), "sqlite-rsync"],
    {
      encoding: "utf8",
      env: { ...process.env, BACKUP_ROOT: toolRoot },
    },
  );
  expect(built.status, built.stderr).toBe(0);
}, 240_000);

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function executable(file, content) {
  writeFileSync(file, content);
  chmodSync(file, 0o755);
}

const fakeRestic = (log) => `#!/usr/bin/python3
import json, os, shutil, sys
log = ${JSON.stringify(log)}
arguments = sys.argv[1:]
with open(log, "a") as handle:
    handle.write(json.dumps(arguments) + "\\n")
command = arguments[0]
if command == "cat":
    sys.exit(0)
if command == "backup":
    sources = [value for flag, value in zip(arguments, arguments[1:]) if value.startswith("/") and flag != "--exclude"]
    if "chat-deletions" in arguments:
        print(json.dumps({"message_type": "summary", "snapshot_id": "list", "data_added": 1}))
        sys.exit(0)
    with open(log + ".source", "w") as handle:
        handle.write(json.dumps(sources))
    print(json.dumps({"message_type": "summary", "snapshot_id": "snap%d" % sum(1 for _ in open(log)), "data_added": 4096}))
    sys.exit(0)
if command == "restore":
    target = arguments[arguments.index("--target") + 1]
    for source in json.load(open(log + ".source")):
        if os.path.isdir(source):
            shutil.copytree(source, target + source, symlinks=True, dirs_exist_ok=True)
        else:
            shutil.copy(source, target + source)
    sys.exit(0)
if command == "ls":
    for source in json.load(open(log + ".source")):
        print(json.dumps({"path": source}))
        for folder, folders, files in os.walk(source):
            for name in folders + files:
                print(json.dumps({"path": os.path.join(folder, name)}))
    sys.exit(0)
if command == "snapshots":
    listed = log + ".snapshots"
    print(open(listed).read() if os.path.exists(listed) else "[]")
    sys.exit(0)
if command in ("check", "forget", "prune"):
    sys.exit(0)
sys.exit(97)
`;

function host({ brokenRelease = false } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "backup-replica-"));
  directories.push(root);
  const state = path.join(root, "state");
  mkdirSync(path.join(state, "data", "payload-ciphertext"), { recursive: true });
  mkdirSync(path.join(state, "secrets"));
  writeFileSync(path.join(state, "secrets", "payload-key.v1"), "11".repeat(32));
  writeFileSync(path.join(state, "data", "payload-ciphertext", "a.bin"), "sealed");
  writeFileSync(path.join(state, "authority.json"), "{}");
  writeFileSync(path.join(root, "config.json"), '{"stateRoot":"/var/lib/himawari/state"}');
  const release = path.join(root, "releases", "2026-12-11-first");
  mkdirSync(path.join(release, "bin"), { recursive: true });
  executable(
    path.join(release, "bin/himawari"),
    brokenRelease ? "#!/bin/sh\necho ERR_FS_FILE_TOO_LARGE >&2\nexit 1\n" : "#!/bin/sh\nexit 0\n",
  );
  const unit = path.join(root, "himawari-prod.service");
  writeFileSync(
    unit,
    `[Service]\nEnvironment=PATH=/usr/bin:/bin\nExecStart=${release}/bin/himawari\n`,
  );
  executable(path.join(root, "restic"), fakeRestic(path.join(root, "restic.log")));
  const settings = path.join(root, "settings.json");
  writeFileSync(
    settings,
    JSON.stringify({
      repository: "rclone:himawari-oci:bucket/restic",
      serviceAccount: os.userInfo().username,
      config: path.join(root, "config.json"),
      stateRoot: state,
      unitPath: unit,
      releasesRoot: path.join(root, "releases"),
      workRoot: path.join(root, "work"),
      passwordFile: path.join(root, "password"),
      rcloneConfig: path.join(root, "rclone.conf"),
      resticPath: path.join(root, "restic"),
      sqliteRsyncPath: sqliteRsync,
      retention: { hourly: 24, daily: 7, weekly: 4, preDeploy: 5, manual: 5, drill: 2 },
      sources: [state, path.join(root, "config.json")],
      notBackedUp: [
        { path: path.join(state, "data/product.sqlite*"), reason: "copied by sqlite3_rsync" },
      ],
    }),
  );
  const database = new DatabaseSync(path.join(state, "data", "product.sqlite"));
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("CREATE TABLE runs (id INTEGER PRIMARY KEY, body BLOB)");
  const insert = database.prepare("INSERT INTO runs (body) VALUES (randomblob(?))");
  for (let index = 0; index < 400; index += 1) insert.run(20_000);
  return { root, state, settings, database, log: path.join(root, "restic.log") };
}

function backupCommand(fixture, ...command) {
  return spawnSync("python3", ["-I", backup, "--settings", fixture.settings, ...command], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin" },
  });
}

function passed(child) {
  const line = child.stdout.split("\n").find((row) => row.startsWith("BACKUP_PASSED "));
  expect(line, child.stderr).toBeTruthy();
  return JSON.parse(line.slice("BACKUP_PASSED ".length));
}

const replicaOf = (fixture) => path.join(fixture.root, "work/replica/state/data/product.sqlite");

describe("himawari-backup keeps a replica and uploads it", () => {
  it("[I-261211-ba0u] backs up while the serving release's own backup code is broken, so a broken release cannot block deploying its fix", () => {
    const fixture = host({ brokenRelease: true });
    const child = backupCommand(fixture, "run", "--reason", "pre-deploy");
    expect(child.status, child.stderr).toBe(0);
    const summary = passed(child);
    expect(summary).toMatchObject({
      reason: "pre-deploy",
      uploadedBytes: 4096,
      release: "2026-12-11-first",
    });
    fixture.database.close();
  });

  it("updates the same replica in place while the service keeps writing, and uploads the replica folder", () => {
    const fixture = host();
    const first = backupCommand(fixture, "run", "--reason", "hourly");
    expect(first.status, first.stderr).toBe(0);
    const before = statSync(replicaOf(fixture));
    fixture.database.prepare("INSERT INTO runs (body) VALUES (randomblob(10))").run();
    const second = backupCommand(fixture, "run", "--reason", "hourly");
    expect(second.status, second.stderr).toBe(0);
    expect(statSync(replicaOf(fixture)).ino).toBe(before.ino);
    expect(existsSync(`${replicaOf(fixture)}-wal`)).toBe(false);
    const replica = new DatabaseSync(replicaOf(fixture), { readOnly: true });
    expect(replica.prepare("SELECT count(*) AS n FROM runs").get().n).toBe(401);
    replica.close();
    const info = JSON.parse(
      readFileSync(path.join(fixture.root, "work/replica/backup-info.json"), "utf8"),
    );
    expect(info).toMatchObject({
      schema: "himawari.offsite-backup.v3",
      reason: "hourly",
      rowCounts: { runs: 401 },
    });
    const uploads = readFileSync(fixture.log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((call) => call[0] === "backup");
    expect(uploads).toHaveLength(2);
    const everything = ["work/replica", "config.json", "state"].map((place) =>
      path.join(fixture.root, place),
    );
    expect(uploads.map((call) => call.slice(-3))).toEqual([everything, everything]);
    expect(uploads[1]).toEqual(expect.arrayContaining(["--tag", "hourly"]));
    expect(existsSync(path.join(fixture.root, "work/replica/state/data/payload-ciphertext"))).toBe(
      false,
    );
    fixture.database.close();
  });

  it("[ADR-0351] brings the replica up to this moment without uploading, as the handover's fallback point", () => {
    const fixture = host();
    const first = backupCommand(fixture, "run", "--reason", "pre-deploy");
    expect(first.status, first.stderr).toBe(0);
    const before = statSync(replicaOf(fixture));
    fixture.database.prepare("INSERT INTO runs (body) VALUES (randomblob(10))").run();
    const child = backupCommand(fixture, "snapshot");
    expect(child.status, child.stderr).toBe(0);
    const line = child.stdout.split("\n").find((row) => row.startsWith("BACKUP_SNAPSHOT "));
    expect(JSON.parse(line.slice("BACKUP_SNAPSHOT ".length))).toMatchObject({
      path: replicaOf(fixture),
      seconds: expect.any(Number),
      bytes: expect.any(Number),
    });
    expect(statSync(replicaOf(fixture)).ino).toBe(before.ino);
    const replica = new DatabaseSync(replicaOf(fixture), { readOnly: true });
    expect(replica.prepare("SELECT count(*) AS n FROM runs").get().n).toBe(401);
    replica.close();
    const uploads = readFileSync(fixture.log, "utf8")
      .trim()
      .split("\n")
      .filter((row) => JSON.parse(row)[0] === "backup");
    expect(uploads).toHaveLength(1);
    fixture.database.close();
  });

  it("[ADR-0351] refuses a handover snapshot while another backup holds the lock", () => {
    const fixture = host();
    mkdirSync(path.join(fixture.root, "work"), { recursive: true });
    const holder = spawnSync(
      "python3",
      [
        "-c",
        "import fcntl,subprocess,sys; lock=open(sys.argv[1],'w'); fcntl.flock(lock, fcntl.LOCK_EX); r=subprocess.run(sys.argv[2:], capture_output=True, text=True); print(r.returncode); print(r.stderr)",
        path.join(fixture.root, "work/backup.lock"),
        "python3",
        "-I",
        backup,
        "--settings",
        fixture.settings,
        "snapshot",
      ],
      { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } },
    );
    const [code, ...rest] = holder.stdout.split("\n");
    expect(code).toBe("75");
    expect(rest.join("\n")).toContain("BACKUP_ALREADY_RUNNING");
    expect(existsSync(replicaOf(fixture))).toBe(false);
    fixture.database.close();
  });

  it("restores the latest backup in a drill and checks it table by table", () => {
    const fixture = host();
    const child = backupCommand(fixture, "drill");
    expect(child.status, child.stderr).toBe(0);
    const line = child.stdout.split("\n").find((row) => row.startsWith("DRILL_PASSED "));
    expect(JSON.parse(line.slice("DRILL_PASSED ".length))).toMatchObject({
      result: "passed",
      rows: { totalRows: 400 },
    });
    expect(readFileSync(fixture.log, "utf8")).toContain('"check"');
    fixture.database.close();
  });

  it("applies retention only in the daily maintenance job, never in an hourly run", () => {
    const fixture = host();
    expect(backupCommand(fixture, "run", "--reason", "hourly").status).toBe(0);
    expect(readFileSync(fixture.log, "utf8")).not.toContain('"prune"');
    const child = backupCommand(fixture, "maintain");
    expect(child.status, child.stderr).toBe(0);
    const calls = readFileSync(fixture.log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(calls).toContainEqual([
      "forget",
      "--tag",
      "hourly",
      "--tag",
      "daily",
      "--group-by",
      "host",
      "--keep-hourly",
      "24",
      "--keep-daily",
      "7",
      "--keep-weekly",
      "4",
    ]);
    expect(calls.at(-1)).toEqual(["prune"]);
    fixture.database.close();
  });
});

const daysAgo = (days) => new Date(Date.now() - days * 86_400_000);
const callsOf = (fixture) =>
  readFileSync(fixture.log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

describe("[ADR-0375] deleted chats do not come back from a backup", () => {
  const listOf = (fixture) => path.join(fixture.state, "data/chat-deletions.json");

  it("puts the list of deleted chats in every backup, and the newest one beside them", () => {
    const fixture = host();
    writeFileSync(listOf(fixture), '{"format":1,"deletions":[]}\n');
    expect(backupCommand(fixture, "run", "--reason", "hourly").status).toBe(0);
    expect(callsOf(fixture).find(([command]) => command === "backup")).toContain(fixture.state);
    expect(callsOf(fixture).filter((call) => call.includes("chat-deletions"))).toEqual([
      [
        "backup",
        "--json",
        "--host",
        "himawari-production",
        "--tag",
        "chat-deletions",
        path.join(fixture.root, "work/chat-deletions"),
      ],
      ["forget", "--tag", "chat-deletions", "--group-by", "host", "--keep-last", "1"],
    ]);
    fixture.database.close();
  });

  it("uploads the list again only when it changed, and does nothing before the first deletion", () => {
    const fixture = host();
    expect(backupCommand(fixture, "deletions").stdout).toContain("BACKUP_DELETIONS UNCHANGED");
    writeFileSync(listOf(fixture), "one");
    expect(backupCommand(fixture, "deletions").stdout).toContain("BACKUP_DELETIONS SAVED");
    expect(backupCommand(fixture, "deletions").stdout).toContain("BACKUP_DELETIONS UNCHANGED");
    writeFileSync(listOf(fixture), "two");
    expect(backupCommand(fixture, "deletions").stdout).toContain("BACKUP_DELETIONS SAVED");
    expect(callsOf(fixture).filter(([command]) => command === "backup")).toHaveLength(2);
    expect(
      readFileSync(path.join(fixture.root, "work/chat-deletions/chat-deletions.json"), "utf8"),
    ).toBe("two");
    fixture.database.close();
  });
});

describe("[ADR-0375] no copy of the data is kept longer than the limit", () => {
  function hostWithOldCopies(retention = {}) {
    const fixture = host();
    const settings = JSON.parse(readFileSync(fixture.settings, "utf8"));
    writeFileSync(
      fixture.settings,
      JSON.stringify({ ...settings, retention: { ...settings.retention, ...retention } }),
    );
    writeFileSync(
      `${fixture.log}.snapshots`,
      JSON.stringify(
        [
          ["old-manual", 45, "manual"],
          ["list", 40, "chat-deletions"],
          ["old-hourly", 31, "hourly"],
          ["young", 29, "pre-deploy"],
          ["newest", 0, "hourly"],
        ].map(([id, days, tag]) => ({
          id,
          short_id: id,
          time: daysAgo(days).toISOString().replace("Z", "123456Z"),
          tags: [tag],
        })),
      ),
    );
    const copies = [
      ["state/data/pre-migration-old", 31],
      ["state/data/pre-migration-young", 3],
      ["state/recovery-points/point-old", 60],
      ["state/.raw-restore-x-original", 40],
      ["prod-20261101-evidence/run/prod-raw-schema12", 50],
    ].map(([name, days]) => {
      const folder = path.join(fixture.root, name);
      mkdirSync(path.join(folder, "data"), { recursive: true });
      const file = path.join(folder, "data/product.sqlite");
      writeFileSync(file, "copy");
      utimesSync(file, daysAgo(days), daysAgo(days));
      return folder;
    });
    const link = path.join(fixture.root, "state/data/pre-migration-link");
    symlinkSync(copies[1], link);
    return { fixture, copies };
  }

  it("lists what the limit would delete without deleting any of it", () => {
    const { fixture, copies } = hostWithOldCopies();
    const child = backupCommand(fixture, "expiring", "--max-days", "30");
    expect(child.status, child.stderr).toBe(0);
    const due = JSON.parse(child.stdout.slice("BACKUP_EXPIRING ".length));
    expect(due.snapshots.map(({ id }) => id)).toEqual(["old-manual", "old-hourly"]);
    expect(due.localCopies.map((item) => item.path)).toEqual([
      copies[2],
      copies[4],
      copies[3],
      copies[0],
    ]);
    expect(copies.every((folder) => existsSync(folder))).toBe(true);
    expect(callsOf(fixture).map(([command]) => command)).toEqual(["snapshots"]);
    fixture.database.close();
  });

  it("deletes nothing by age without a limit", () => {
    const { fixture, copies } = hostWithOldCopies();
    expect(backupCommand(fixture, "maintain").status).toBe(0);
    expect(callsOf(fixture).filter(([command]) => command === "snapshots")).toEqual([]);
    expect(callsOf(fixture).at(-1)).toEqual(["prune"]);
    expect(copies.every((folder) => existsSync(folder))).toBe(true);
    fixture.database.close();
  });

  it("deletes older backups and copies on the machine under the shipped limits, and the app says the same number of days", () => {
    const { retention } = JSON.parse(
      readFileSync(new URL("../../scripts/operations/backup/pins.json", import.meta.url), "utf8"),
    );
    expect(retention.maxDays).toBe(30);
    expect(retention.localMaxDays).toBe(30);
    const strings = readFileSync(
      new URL(
        "../../clients/apple/Sources/HimawariManage/ChatDeletion/ChatDeletionStrings.swift",
        import.meta.url,
      ),
      "utf8",
    );
    const said = Number(strings.match(/backupKeepDays = (\d+)/)?.[1]);
    expect(said).toBe(Math.max(retention.maxDays, retention.localMaxDays));
    const { fixture, copies } = hostWithOldCopies(retention);
    const child = backupCommand(fixture, "maintain");
    expect(child.status, child.stderr).toBe(0);
    expect(callsOf(fixture)).toContainEqual(["forget", "old-manual", "old-hourly"]);
    expect(copies.map((folder) => existsSync(folder))).toEqual([false, true, false, false, false]);
    fixture.database.close();
  });

  it("deletes local copies too once they have a limit, but never the newest backup or the list", () => {
    const { fixture, copies } = hostWithOldCopies({ maxDays: 30, localMaxDays: 30 });
    const child = backupCommand(fixture, "maintain");
    expect(child.status, child.stderr).toBe(0);
    expect(callsOf(fixture)).toContainEqual(["forget", "old-manual", "old-hourly"]);
    expect(callsOf(fixture).at(-1)).toEqual(["prune", "--max-unused", "0"]);
    expect(copies.map((folder) => existsSync(folder))).toEqual([false, true, false, false, false]);
    expect(existsSync(path.join(fixture.state, "data/product.sqlite"))).toBe(true);
    writeFileSync(
      `${fixture.log}.snapshots`,
      JSON.stringify([
        { id: "only", short_id: "only", time: daysAgo(90).toISOString(), tags: ["hourly"] },
      ]),
    );
    expect(backupCommand(fixture, "maintain").status).toBe(0);
    expect(callsOf(fixture).some((call) => call[0] === "forget" && call[1] === "only")).toBe(false);
    fixture.database.close();
  });
});
