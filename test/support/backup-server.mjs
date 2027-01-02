import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import { quickRestic } from "./quick-restic.mjs";

export const backupDirectory = path.resolve(import.meta.dirname, "../../scripts/operations/backup");
export const backupProgram = path.join(backupDirectory, "himawari-backup.py");
export const pins = JSON.parse(readFileSync(path.join(backupDirectory, "pins.json"), "utf8"));
const toolRoot = path.join(os.tmpdir(), `himawari-sqlite-rsync-${pins.sqliteRsync.version}`);
const directories = [];

export function removeServers() {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
}

export function realRestic() {
  const installed = spawnSync("sh", ["-c", "command -v restic"], { encoding: "utf8" });
  if (installed.status === 0) return installed.stdout.trim();
  const unpacked = path.join(os.tmpdir(), "himawari-real-restic");
  const program = path.join(unpacked, "usr/bin/restic");
  if (existsSync(program)) return program;
  const download = mkdtempSync(path.join(os.tmpdir(), "restic-package-"));
  directories.push(download);
  const fetched = spawnSync(
    "sh",
    [
      "-c",
      'apt-get download "$1" && dpkg-deb -x "$1"_*.deb unpacked',
      "sh",
      pins.restic.aptPackage,
    ],
    { cwd: download, encoding: "utf8" },
  );
  expect(fetched.status, fetched.stderr).toBe(0);
  renameSync(path.join(download, "unpacked"), unpacked);
  return program;
}

const debian = () => execFileSync("dpkg", ["--print-architecture"], { encoding: "utf8" }).trim();

function pinned(name, arch, unpack) {
  const { version, url, sha256 } = pins[name];
  const folder = path.join(os.tmpdir(), `himawari-real-${name}-${version}`);
  const program = path.join(folder, name);
  if (existsSync(program)) return program;
  const download = mkdtempSync(path.join(os.tmpdir(), `${name}-download-`));
  directories.push(download);
  const address = url.replaceAll("{version}", version).replaceAll("{arch}", arch);
  const fetched = spawnSync(
    "sh",
    [
      "-c",
      `curl -fsSL --max-time 200 -o archive "$1" && echo "$2  archive" | sha256sum -c --quiet - && mkdir unpacked && ${unpack}`,
      "sh",
      address,
      sha256[arch],
    ],
    { cwd: download, encoding: "utf8" },
  );
  expect(fetched.status, fetched.stderr).toBe(0);
  try {
    renameSync(path.join(download, "unpacked"), folder);
  } catch (error) {
    if (!existsSync(program)) throw error;
  }
  return program;
}

export const realRclone = () =>
  pinned("rclone", debian(), 'unzip -q -j archive "*/rclone" -d unpacked');
export const realLitestream = () =>
  pinned("litestream", debian(), "install -m 0755 archive unpacked/litestream");

export const resticWithCheapKeys = () => quickRestic(realRestic());

export function buildSqliteRsync() {
  const built = spawnSync(
    "bash",
    [path.join(backupDirectory, "install-backup.sh"), "sqlite-rsync"],
    { encoding: "utf8", env: { ...process.env, BACKUP_ROOT: toolRoot } },
  );
  expect(built.status, built.stderr).toBe(0);
}

export function put(file, content = "kept") {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

export function database(file, rows) {
  mkdirSync(path.dirname(file), { recursive: true });
  const opened = new DatabaseSync(file);
  opened.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000");
  opened.exec("CREATE TABLE rows (id INTEGER PRIMARY KEY, body BLOB)");
  const insert = opened.prepare("INSERT INTO rows (body) VALUES (randomblob(4000))");
  for (let index = 0; index < rows; index += 1) insert.run();
  return opened;
}

export function server({ restic, notBackedUp = [], extra = () => ({}) }) {
  const root = mkdtempSync(path.join(os.tmpdir(), "backup-server-"));
  directories.push(root);
  const data = path.join(root, "var/lib/himawari");
  const state = path.join(data, "state");
  const computers = path.join(root, "var/lib/himawari-computers");
  const product = database(path.join(state, "data/product.sqlite"), 40);
  put(path.join(state, "secrets/payload-key.v1"));
  put(path.join(state, "data/payload-ciphertext/a.bin"));
  put(path.join(root, "etc/himawari/config.json"), "{}");
  put(path.join(root, "password"), "test");
  const unit = put(path.join(root, "himawari-prod.service"), "[Service]\nEnvironment=PATH=/bin\n");
  const settings = path.join(root, "settings.json");
  writeFileSync(
    settings,
    JSON.stringify({
      repository: path.join(root, "store"),
      serviceAccount: os.userInfo().username,
      config: path.join(root, "etc/himawari/config.json"),
      stateRoot: state,
      unitPath: unit,
      releasesRoot: path.join(root, "releases"),
      workRoot: path.join(root, "var/lib/himawari-backup"),
      passwordFile: path.join(root, "password"),
      rcloneConfig: path.join(root, "rclone.conf"),
      resticPath: restic,
      sqliteRsyncPath: path.join(toolRoot, "usr/local/bin/sqlite3_rsync"),
      retention: { hourly: 24, daily: 7, weekly: 4, preDeploy: 5, manual: 5, drill: 2 },
      checkSubset: "100%",
      computersDirectory: computers,
      sources: [path.join(root, "var/lib/himawari*"), path.join(root, "etc/himawari*")],
      notBackedUp: [
        { path: path.join(root, "var/lib/himawari-backup"), reason: "the backup's own copy" },
        { path: path.join(state, "data/product.sqlite*"), reason: "copied by sqlite3_rsync" },
        ...notBackedUp.map((place) => ({ path: path.join(root, place), reason: "test" })),
      ],
      ...extra(root),
    }),
  );
  return { root, data, state, computers, settings, product };
}

export const command = (host, ...arguments_) =>
  spawnSync("python3", ["-I", backupProgram, "--settings", host.settings, ...arguments_], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin" },
  });

export const commandMeanwhile = (host, arguments_, program = [backupProgram]) =>
  new Promise((resolve) => {
    const child = spawn("python3", ["-I", ...program, "--settings", host.settings, ...arguments_], {
      env: { PATH: "/usr/bin:/bin" },
    });
    const said = { stdout: "", stderr: "" };
    for (const stream of ["stdout", "stderr"])
      child[stream].on("data", (chunk) => {
        said[stream] += chunk;
      });
    child.on("close", (status) => resolve({ status, ...said }));
  });

export function reported(child, name) {
  const line = child.stdout.split("\n").find((row) => row.startsWith(`${name} `));
  expect(line, child.stderr).toBeTruthy();
  return JSON.parse(line.slice(name.length + 1));
}

export const rows = (file) => {
  const opened = new DatabaseSync(file);
  try {
    expect(opened.prepare("PRAGMA integrity_check").get().integrity_check).toBe("ok");
    return opened.prepare("SELECT count(*) AS n FROM rows").get().n;
  } finally {
    opened.close();
  }
};
