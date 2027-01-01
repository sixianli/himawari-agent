import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { backupDirectory, commandMeanwhile, put, reported } from "../support/backup-server.mjs";
import {
  DAY,
  locked,
  prepareCloudflare,
  removeCloudflare,
  runOn,
  serverWithCloudflare,
  systemctlCalls,
} from "../support/cloudflare-server.mjs";

const program = (name) => path.join(backupDirectory, name);
const TODAY = new Date("2027-01-27T03:20:00Z");
const READ = {
  newestMessageCharacters: 9,
  memoryCharacters: 14,
  attachmentBytes: 1500,
};
const followers = [];

beforeAll(prepareCloudflare, 240_000);
afterEach(async () => {
  for (const child of followers.splice(0)) child.kill("SIGKILL");
  await removeCloudflare();
});

async function livingServer({ said = [`READ_BACK ${JSON.stringify(READ)}`], exit = 0 } = {}) {
  const host = await serverWithCloudflare();
  const settings = JSON.parse(readFileSync(host.settings, "utf8"));
  const release = path.join(settings.releasesRoot, "2027-01-20-abc1234");
  put(path.join(release, "bin/himawari"), '#!/bin/sh\necho "$*" >> "$0-calls"\n');
  chmodSync(path.join(release, "bin/himawari"), 0o755);
  put(
    settings.unitPath,
    `[Service]\nEnvironment=PATH=${path.dirname(process.execPath)}:/bin\nExecStart=${release}/x\n`,
  );
  put(
    settings.config,
    JSON.stringify({ http: { listenSocketPath: "/run/himawari/service.sock" }, today: "now" }),
  );
  const models = path.join(settings.stateRoot, "models");
  put(path.join(models, "model.onnx"), "public");
  settings.notBackedUp.push({ path: models, reason: "下载的模型", downloadedAgain: true });
  settings.locked.lockDays = locked.lockDays;
  settings.systemdRunPath = path.join(host.root, "systemd-run");
  writeFileSync(
    settings.systemdRunPath,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "$0-asked"\nroot=$(sed -n 's/^RootDirectory=//p' "$0-asked")\nrm -rf "$0-saw"\ncp -a "$root" "$0-saw"\nstat -c %a "$root" > "$0-mode"\nprintf '%s\\n' ${said.map((line) => `'${line}'`).join(" ")}\nexit ${exit}\n`,
    { mode: 0o755 },
  );
  const restic = path.join(host.root, "restic-on-that-day");
  writeFileSync(
    restic,
    `#!/bin/sh\n[ "$1" != backup ] || set -- "$@" --time "$(cat "$0-day")"\nexec ${settings.resticPath} "$@"\n`,
    { mode: 0o755 },
  );
  settings.resticPath = restic;
  writeFileSync(host.settings, JSON.stringify(settings));
  host.product.exec("CREATE TABLE thread_messages (committed_at TEXT)");
  host.product.exec("CREATE TABLE memory_records (id TEXT)");
  host.product.exec("CREATE TABLE thread_artifacts (id TEXT)");
  host.product.exec("INSERT INTO thread_messages VALUES ('2027-01-01T00:00:00.000Z')");
  host.product.exec("INSERT INTO memory_records VALUES ('one')");
  host.product.exec("INSERT INTO thread_artifacts VALUES ('one')");
  return {
    ...host,
    configuration: settings,
    asked: () => readFileSync(`${settings.systemdRunPath}-asked`, "utf8").split("\n"),
    saw: (place) => path.join(`${settings.systemdRunPath}-saw`, place),
    calls: () => {
      const file = path.join(release, "bin/himawari-calls");
      return existsSync(file) ? readFileSync(file, "utf8") : "";
    },
  };
}

async function follows(host) {
  const child = spawn(
    "python3",
    ["-I", program("himawari-follow.py"), "--settings", host.settings, "run"],
    {
      env: { PATH: "/usr/bin:/bin" },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  followers.push(child);
  const since = Date.now() / 1000;
  const status = path.join(host.configuration.follow.stateDirectory, "status.json");
  await vi.waitFor(
    () => expect(JSON.parse(readFileSync(status, "utf8")).followedAt ?? 0).toBeGreaterThan(since),
    { timeout: 25_000, interval: 100 },
  );
  const ended = new Promise((resolve) => child.on("close", resolve));
  child.kill("SIGTERM");
  await ended;
}

const restore = (host, date, ...arguments_) =>
  commandMeanwhile(host, arguments_, [
    "-c",
    `import datetime, importlib.util, sys
spec = importlib.util.spec_from_file_location("restore", sys.argv.pop(1))
restore = importlib.util.module_from_spec(spec)
spec.loader.exec_module(restore)
moment = datetime.datetime.fromtimestamp(float(sys.argv.pop(1)), datetime.timezone.utc)
sys.exit(restore.main(sys.argv[1:], clock=lambda: moment))`,
    program("himawari-restore.py"),
    String(date.getTime() / 1000),
  ]);

const backedUp = async (host, date) => {
  writeFileSync(
    `${host.configuration.resticPath}-day`,
    execFileSync("date", ["-d", date.toISOString(), "+%Y-%m-%d %H:%M:%S"], {
      encoding: "utf8",
    }).trim(),
  );
  const done = await runOn(host, date, "run", "--reason", "hourly");
  expect(done.status, done.stderr).toBe(0);
  reported(done, "BACKUP_LOCKED_COPY");
};
const words = (file) => {
  const opened = new DatabaseSync(file, { readOnly: true });
  try {
    return opened
      .prepare("SELECT words FROM said ORDER BY words")
      .all()
      .map((row) => row.words);
  } finally {
    opened.close();
  }
};

describe("[ADR-0441] Himawari starts again from the copies at Cloudflare alone", () => {
  it("runs the newest data in a place with nothing else of the server's and no way out, and the 21-day-old data too", async () => {
    const host = await livingServer();
    const { stateRoot, config, workRoot } = host.configuration;
    host.product.exec("CREATE TABLE said (words TEXT)");
    host.product.exec("INSERT INTO said VALUES ('three weeks ago')");
    put(path.join(stateRoot, "added-later/file.txt"), "old");
    const running = path.join(stateRoot, ".himawari-state-root.lock/owner.json");
    put(running, '{"host":"the-lost-server"}');
    await backedUp(host, new Date(TODAY.getTime() - 22 * DAY));
    put(path.join(stateRoot, "added-later/file.txt"), "new");
    put(config, readFileSync(config, "utf8").replace("now", "later"));
    await backedUp(host, TODAY);
    host.product.exec("INSERT INTO said VALUES ('seconds ago')");
    put(path.join(stateRoot, "data/chat-deletions.json"), '{"deleted":["dinner"]}');
    await follows(host);
    const settings = JSON.parse(readFileSync(host.settings, "utf8"));
    settings.notBackedUp.push({
      path: path.join(stateRoot, ".himawari-*lock*"),
      reason: "谁正在用",
    });
    writeFileSync(host.settings, JSON.stringify(settings));

    const newest = await restore(host, TODAY, "fetch", "--into", path.join(host.root, "fetched"));
    expect(newest.status, newest.stderr).toBe(0);
    const fetched = (place) => path.join(host.root, "fetched", place);
    expect(words(fetched(`${stateRoot}/data/product.sqlite`))).toEqual([
      "seconds ago",
      "three weeks ago",
    ]);
    expect(readFileSync(fetched(`${stateRoot}/added-later/file.txt`), "utf8")).toBe("new");
    expect(readFileSync(fetched(`${stateRoot}/data/chat-deletions.json`), "utf8")).toContain(
      "dinner",
    );
    expect(existsSync(fetched(workRoot))).toBe(false);
    expect(existsSync(fetched(running))).toBe(false);
    expect(readdirSync(fetched(".")).filter((name) => name.startsWith("."))).toEqual([]);

    const done = await restore(host, TODAY, "drill");
    expect(done.status, done.stderr).toBe(0);
    const passed = reported(done, "RESTORE_DRILL_PASSED");
    expect(passed.newest).toMatchObject({ ...READ, database: "follow" });
    expect(passed.oldest).toMatchObject({ ...READ, database: "locked" });
    expect(words(host.saw(`${stateRoot}/data/product.sqlite`))).toEqual(["three weeks ago"]);
    expect(readFileSync(host.saw(`${stateRoot}/added-later/file.txt`), "utf8")).toBe("old");
    expect(readFileSync(host.saw(config), "utf8")).toContain("later");
    expect(readFileSync(host.saw(`${stateRoot}/data/chat-deletions.json`), "utf8")).toContain(
      "dinner",
    );

    const asked = host.asked();
    for (const wanted of [
      "PrivateNetwork=yes",
      "NoNewPrivileges=yes",
      "CapabilityBoundingSet=",
      `RootDirectory=${workRoot}/restore-drill/root`,
    ])
      expect(asked).toContain(wanted);
    const shown = asked.filter((part) => /^Bind(ReadOnly)?Paths=/u.test(part)).join("\n");
    expect(shown).toContain(`${stateRoot}/models`);
    expect(shown).toMatch(/^BindPaths=.*\.listening:\/run\/himawari$/mu);
    for (const kept of [
      host.configuration.passwordFile,
      "rclone",
      "docker",
      `${stateRoot}/data`,
      `${stateRoot}/secrets`,
    ])
      expect(shown).not.toContain(kept);
    expect(asked.join("\n")).not.toContain(
      readFileSync(host.configuration.passwordFile, "utf8").trim(),
    );
    expect(existsSync(path.join(workRoot, "restore-drill"))).toBe(false);
    expect(systemctlCalls(host)).toContain("stop himawari-restore-sandbox.service");
    expect(host.calls()).toBe("");
  }, 120_000);

  it("[ADR 0447] brings back the settings of the release that ran, although their file is a link into a folder no backup holds", async () => {
    const host = await livingServer();
    const { config, releasesRoot } = host.configuration;
    const own = path.join(releasesRoot, "2027-01-20-abc1234/config.json");
    renameSync(config, own);
    symlinkSync(own, config);
    await backedUp(host, new Date(TODAY.getTime() - 22 * DAY));
    writeFileSync(own, readFileSync(own, "utf8").replace("now", "later"));
    await backedUp(host, TODAY);
    await follows(host);
    const into = path.join(host.root, "fetched");

    const fetched = await restore(host, TODAY, "fetch", "--into", into);
    const drilled = await restore(host, TODAY, "drill");

    expect(fetched.status, fetched.stderr).toBe(0);
    expect(drilled.status, drilled.stderr).toBe(0);
    for (const place of [path.join(into, config), host.saw(config)]) {
      expect(lstatSync(place).isFile()).toBe(true);
      expect(readFileSync(place, "utf8")).toContain("later");
    }
  }, 120_000);

  it.each([
    [
      "does not start",
      { said: ["READ_BACK_FAILED READ_BACK_NEVER_READY"], exit: 1 },
      "READ_BACK_NEVER_READY",
    ],
    ["is killed without a word", { said: [], exit: 137 }, "RESTORED_COPY_DID_NOT_RUN"],
    [
      "comes back without its memories",
      { said: [`READ_BACK ${JSON.stringify({ ...READ, memoryCharacters: 0 })}`] },
      "RESTORED_COPY_IS_MISSING_SOMETHING",
    ],
  ])(
    "REVERSE: tells the owner when it %s, and leaves nothing behind",
    async (_, sandbox, code) => {
      const host = await livingServer(sandbox);
      await backedUp(host, TODAY);
      await follows(host);
      const done = await restore(host, TODAY, "drill");
      expect(done.status).toBe(1);
      expect(done.stderr).toContain(`RESTORE_FAILED ${code}`);
      expect(done.stderr).toContain("BACKUP_ALERT_SENT failed");
      expect(host.calls()).toContain("push backup");
      expect(existsSync(path.join(host.configuration.workRoot, "restore-drill"))).toBe(false);
    },
    60_000,
  );

  it("REVERSE: tells the owner once when the machine went down in the middle of it", async () => {
    const host = await livingServer();
    await backedUp(host, TODAY);
    const note = path.join(host.configuration.workRoot, "restore-drill.json");
    mkdirSync(path.dirname(note), { recursive: true });
    writeFileSync(
      note,
      JSON.stringify({ state: "running", at: new Date(TODAY.getTime() - DAY / 2).toISOString() }),
    );
    const first = await runOn(host, TODAY, "check", "--max-age-hours", "3");
    expect(first.stderr).toContain("RESTORE_DRILL_CUT_OFF");
    const again = await runOn(host, TODAY, "check", "--max-age-hours", "3");
    expect(again.status, again.stderr).toBe(0);
  }, 60_000);

  it("REVERSE: does not touch a folder that already has something in it", async () => {
    const host = await livingServer();
    await backedUp(host, TODAY);
    const kept = put(path.join(host.root, "in-use/state.txt"), "in use");
    const done = await restore(host, TODAY, "fetch", "--into", path.dirname(kept));
    expect(done.stderr).toContain("RESTORE_TARGET_NOT_EMPTY");
    expect(readdirSync(path.dirname(kept))).toEqual(["state.txt"]);
  }, 60_000);
});
