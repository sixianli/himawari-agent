import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

function stage(settings, backupId) {
  const program = [
    "import importlib.util, json, sys, datetime, pathlib",
    `spec = importlib.util.spec_from_file_location('backup', ${JSON.stringify(backup)})`,
    "module = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(module)",
    "settings = json.loads(sys.argv[1])",
    "clock = lambda: datetime.datetime(2026, 12, 10, tzinfo=datetime.timezone.utc)",
    "bundle, info = module.stage_bundle(settings, sys.argv[2], {'fileCount': 1}, 'pre-deploy', pathlib.Path('/opt/himawari/releases/r1'), clock)",
    "print(bundle)",
  ].join("\n");
  return spawnSync("python3", ["-I", "-c", program, JSON.stringify(settings), backupId], {
    encoding: "utf8",
  });
}

describe("himawari-backup staging", () => {
  it("links the recovery point into the bundle instead of writing a second copy of the database", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "backup-stage-"));
    directories.push(root);
    const state = path.join(root, "state");
    const backupId = "auto-pre-deploy-20261210T000000000Z";
    const point = path.join(state, "recovery-points", backupId);
    mkdirSync(path.join(point, "objects"), { recursive: true });
    writeFileSync(path.join(point, "objects", "file-000001.bin"), "encrypted database");
    writeFileSync(path.join(point, "manifest.json"), JSON.stringify({ schemaSequence: 7 }));
    writeFileSync(path.join(state, "authority.json"), "{}");
    mkdirSync(path.join(state, "secrets"));
    writeFileSync(path.join(root, "config.json"), "{}");
    const settings = {
      workRoot: path.join(root, "work"),
      stateRoot: state,
      config: path.join(root, "config.json"),
      secretDirectory: path.join(state, "secrets"),
      serviceAccount: os.userInfo().username,
    };
    const child = stage(settings, backupId);
    expect(child.status, child.stderr).toBe(0);
    const bundle = child.stdout.trim();
    const source = statSync(path.join(point, "objects", "file-000001.bin"));
    const staged = statSync(
      path.join(bundle, "state", "recovery-points", backupId, "objects", "file-000001.bin"),
    );
    expect(staged.ino).toBe(source.ino);
    expect(source.nlink).toBe(2);
    rmSync(bundle, { recursive: true });
    expect(readFileSync(path.join(point, "objects", "file-000001.bin"), "utf8")).toBe(
      "encrypted database",
    );
  });
});
