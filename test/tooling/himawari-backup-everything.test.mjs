import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  server as backupServer,
  buildSqliteRsync,
  command,
  database,
  put,
  removeServers,
  reported,
  resticWithCheapKeys,
  rows,
} from "../support/backup-server.mjs";

let restic;
const server = (options = {}) => backupServer({ restic, ...options });
const summary = (child) => reported(child, "BACKUP_PASSED");

beforeAll(() => {
  buildSqliteRsync();
  restic = resticWithCheapKeys();
}, 240_000);

afterEach(removeServers);

function restored(host) {
  const target = path.join(host.root, "restored");
  rmSync(target, { recursive: true, force: true });
  const child = spawnSync(restic, ["restore", "latest", "--target", target], {
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      HOME: host.root,
      RESTIC_REPOSITORY: path.join(host.root, "store"),
      RESTIC_PASSWORD_FILE: path.join(host.root, "password"),
    },
  });
  expect(child.status, child.stderr).toBe(0);
  return {
    file: (place) => path.join(target, host.root, place),
    copy: (place) =>
      path.join(
        target,
        host.root,
        "var/lib/himawari-backup/replica/live-databases",
        host.root,
        place,
      ),
  };
}

describe("[ADR-0441] everything is backed up unless it is listed", () => {
  it("takes a folder nobody registered, a whole new Himawari folder, and a computer's files as they are", () => {
    const host = server();
    put(path.join(host.data, "added-next-year/deep/file.txt"), "new kind of data");
    put(path.join(host.root, "var/lib/himawari-next-thing/file.txt"));
    const project = path.join(host.computers, "computers/one-project-line/home/home/code");
    put(path.join(project, "main.py"), "print()");
    chmodSync(path.join(project, "main.py"), 0o750);
    symlinkSync("main.py", path.join(project, "latest"));
    const socket = spawnSync(
      "python3",
      ["-c", "import socket, sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])", "agent.sock"],
      { cwd: project, encoding: "utf8" },
    );
    expect(socket.status, socket.stderr).toBe(0);
    utimesSync(path.join(project, "agent.sock"), 1, 1);
    put(path.join(project, "odd [name] * ?\\ \n.txt"), "odd");
    const child = command(host, "run", "--reason", "manual");
    expect(summary(child)).toMatchObject({ result: "passed", notCovered: 0 });
    expect(child.stderr).not.toContain("BACKUP_NOT_COVERED");
    const { file } = restored(host);
    expect(readFileSync(file("var/lib/himawari/added-next-year/deep/file.txt"), "utf8")).toBe(
      "new kind of data",
    );
    expect(existsSync(file("var/lib/himawari-next-thing/file.txt"))).toBe(true);
    const code = "var/lib/himawari-computers/computers/one-project-line/home/home/code";
    expect(lstatSync(file(`${code}/main.py`)).mode & 0o777).toBe(0o750);
    expect(readlinkSync(file(`${code}/latest`))).toBe("main.py");
    expect(readdirSync(file(code))).toHaveLength(3);
  });

  it("REVERSE: leaves out what is listed, and says which listed places are not here", () => {
    const host = server({
      notBackedUp: ["var/lib/himawari/state/models", "var/lib/himawari/*-evidence", "var/lib/gone"],
    });
    put(path.join(host.state, "models/big.onnx"));
    put(path.join(host.data, "c1-evidence/old-copy"));
    put(path.join(host.data, "c1-evidence-kept/file"));
    const taken = summary(command(host, "run", "--reason", "manual"));
    expect(taken.listedButNotHere).toEqual([path.join(host.root, "var/lib/gone")]);
    expect(taken.notCovered).toBe(0);
    const { file } = restored(host);
    expect(existsSync(file("var/lib/himawari/state/models"))).toBe(false);
    expect(existsSync(file("var/lib/himawari/c1-evidence"))).toBe(false);
    expect(existsSync(file("var/lib/himawari/c1-evidence-kept/file"))).toBe(true);
    expect(existsSync(file("var/lib/himawari/state/data/product.sqlite"))).toBe(false);
    expect(rows(file("var/lib/himawari-backup/replica/state/data/product.sqlite"))).toBe(40);
  });

  it("proves on a server that an unlisted folder goes in and the listed ones stay out, and removes only its own", () => {
    const host = server({ notBackedUp: ["var/lib/himawari/state/models"] });
    put(path.join(host.state, "models/big.onnx"));
    const proved = command(host, "prove-sources");
    expect(proved.status, proved.stderr).toBe(0);
    const { newFolderIn, listedAndLeftOut } = reported(proved, "BACKUP_SOURCES_PROVED");
    expect(newFolderIn).toBe(true);
    expect(listedAndLeftOut).toBeGreaterThan(0);
    expect(
      readdirSync(path.join(host.root, "var/lib")).filter((name) => name.includes("proof")),
    ).toEqual([]);
    expect(existsSync(path.join(host.state, "models/big.onnx"))).toBe(true);
  });

  it("says so when a file is neither in the backup nor listed, and tells it once", () => {
    const host = server();
    const pushes = path.join(host.root, "pushes");
    const release = path.join(host.root, "releases/2026-12-31-first");
    const program = put(
      path.join(release, "bin/himawari"),
      `#!/bin/sh\ncat "$8" >> ${pushes}\necho >> ${pushes}\n`,
    );
    chmodSync(program, 0o755);
    writeFileSync(
      path.join(host.root, "himawari-prod.service"),
      `[Service]\nEnvironment=PATH=/usr/bin:/bin\nExecStart=${program}\n`,
    );
    const real = restic;
    const forgetful = put(
      path.join(host.root, "restic"),
      `#!/bin/sh\nif [ "$1" = backup ]; then exec ${real} "$@" --exclude '*/forgotten'; fi\nexec ${real} "$@"\n`,
    );
    chmodSync(forgetful, 0o755);
    const settings = JSON.parse(readFileSync(host.settings, "utf8"));
    writeFileSync(host.settings, JSON.stringify({ ...settings, resticPath: forgetful }));
    const old = new Date(Date.now() - 60_000);
    utimesSync(put(path.join(host.data, "forgotten")), old, old);
    spawnSync("sleep", ["1"]);
    const first = command(host, "run", "--reason", "hourly");
    expect(summary(first).notCovered).toBe(1);
    expect(first.stderr).toContain("BACKUP_NOT_COVERED");
    const second = command(host, "run", "--reason", "hourly");
    expect(summary(second).notCovered).toBe(1);
    const told = readFileSync(pushes, "utf8").trim().split("\n");
    expect(told).toHaveLength(1);
    expect(JSON.parse(told[0])).toMatchObject({ state: "uncovered", count: 1, schemaVersion: 1 });
  });

  it("writes what it uploads to the disk once, not twice, so the live database does not wait behind it", () => {
    const host = server();
    const megabytes = 60;
    const fresh = put(path.join(host.data, "fresh"));
    writeFileSync(fresh, randomBytes(megabytes * 1024 * 1024));
    const { steps, uploadedBytes } = summary(command(host, "run", "--reason", "hourly"));
    expect(uploadedBytes).toBeGreaterThan(megabytes * 1e6);
    expect(Object.keys(steps)).toEqual([
      "checkDatabase",
      "copyDatabase",
      "copyOtherDatabases",
      "upload",
    ]);
    expect(steps.upload.writtenMB).toBeLessThan(megabytes * 1.5);
  });

  it("copies small databases whole while they are being written, on the server and inside a computer", async () => {
    const host = server();
    const inside = "var/lib/himawari-computers/computers/one-browser/home/profile/Cookies";
    const beside = "var/lib/himawari/state/other/list.sqlite";
    for (const place of [inside, beside]) database(path.join(host.root, place), 25).close();
    const writer = spawn(
      "python3",
      [
        "-c",
        `import sqlite3, sys, time
opened = [sqlite3.connect(path, isolation_level=None) for path in sys.argv[1:]]
print("ready", flush=True)
while True:
    for connection in opened:
        connection.execute("BEGIN IMMEDIATE")
        connection.execute("INSERT INTO rows (body) VALUES (randomblob(60000))")
        connection.execute("INSERT INTO rows (body) VALUES (randomblob(60000))")
        connection.execute("COMMIT")
    time.sleep(0.2)`,
        path.join(host.root, inside),
        path.join(host.root, beside),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise((resolve) => writer.stdout.once("data", resolve));
      const child = command(host, "run", "--reason", "manual");
      expect(summary(child)).toMatchObject({ liveDatabases: 2, databasesCopiedAsFiles: 0 });
    } finally {
      writer.kill("SIGKILL");
    }
    const { copy } = restored(host);
    for (const place of [inside, beside]) {
      const count = rows(copy(place));
      expect(count).toBeGreaterThanOrEqual(25);
      expect((count - 25) % 2).toBe(0);
    }
  });

  it("does not follow a link out of a computer", () => {
    const host = server();
    database(path.join(host.root, "outside.sqlite"), 3).close();
    const home = path.join(host.computers, "computers/one/home");
    mkdirSync(home, { recursive: true });
    symlinkSync(path.join(host.root, "outside.sqlite"), path.join(home, "mine.sqlite"));
    expect(summary(command(host, "run", "--reason", "manual")).liveDatabases).toBe(0);
  });

  it("the weekly drill finds the secrets, the settings and the copied databases in what it downloads", () => {
    const host = server();
    database(path.join(host.state, "other/list.sqlite"), 2).close();
    const child = command(host, "drill");
    expect(child.stdout, child.stderr).toContain("DRILL_PASSED");
  });
});
