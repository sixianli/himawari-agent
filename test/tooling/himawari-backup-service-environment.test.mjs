import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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

function executable(file, content) {
  writeFileSync(file, content);
  chmodSync(file, 0o755);
}

function host(releaseName = "2026-11-25-db0859f5") {
  const root = mkdtempSync(path.join(os.tmpdir(), "backup-env-"));
  directories.push(root);
  const serviceNode = path.join(root, "service-node/bin");
  mkdirSync(serviceNode, { recursive: true });
  executable(
    path.join(serviceNode, "node"),
    '#!/bin/sh\n[ "$1" = push ] && [ "$2" = backup ] && [ ! -L "$4" ] || exit 98\n',
  );
  const buildTools = path.join(root, "build-tools/bin");
  mkdirSync(buildTools, { recursive: true });
  writeFileSync(path.join(buildTools, "node"), "#!/bin/sh\nexit 99\n");
  const release = path.join(root, "releases", releaseName);
  mkdirSync(path.join(release, "bin"), { recursive: true });
  executable(path.join(release, "bin/himawari"), '#!/bin/sh\nexec node "$@"\n');
  const unit = path.join(root, "himawari-prod.service");
  writeFileSync(
    unit,
    `[Service]\nEnvironment=PATH=${serviceNode}:/usr/bin:/bin\nEnvironment=HOME=${root}\nExecStart=${release}/bin/himawari\n`,
  );
  return { root, release, unit, buildTools };
}

function sendAlert({ root, release, unit, buildTools }) {
  const settings = {
    unitPath: unit,
    releasesRoot: path.join(root, "releases"),
    serviceAccount: os.userInfo().username,
    config: path.join(root, "config.json"),
    stateRoot: root,
  };
  const program = [
    "import importlib.util, json, sys",
    `spec = importlib.util.spec_from_file_location('backup', ${JSON.stringify(backup)})`,
    "module = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(module)",
    "settings = json.loads(sys.argv[1])",
    "event = {'state': 'failed', 'job': 'drill', 'code': 'DRILL_FAILED', 'at': '2026-11-26T00:00:00.000Z'}",
    "module.alert(settings, event, sys.stdout)",
  ].join("\n");
  expect(release).toBeTruthy();
  return spawnSync("python3", ["-I", "-c", program, JSON.stringify(settings)], {
    encoding: "utf8",
    env: { PATH: `${buildTools}:/usr/bin:/bin` },
  });
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("himawari-backup service commands", () => {
  it("runs the release CLI with the service's own node, not the caller's PATH", () => {
    const child = sendAlert(host());
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("BACKUP_ALERT_SENT failed");
  });

  it("[I-120] finds the release a packet deploy named by date and label", () => {
    const child = sendAlert(host("2026-11-29-first"));
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("BACKUP_ALERT_SENT failed");
  });

  it("[ADR 0447] runs the release the pointer names, with that release's own configuration file", () => {
    const fixture = host("2027-01-02-abcdef12");
    symlinkSync(fixture.release, path.join(fixture.root, "current"));
    writeFileSync(path.join(fixture.release, "config.json"), "{}");
    symlinkSync(path.join(fixture.release, "config.json"), path.join(fixture.root, "config.json"));
    const unit = readFileSync(fixture.unit, "utf8");
    writeFileSync(fixture.unit, unit.replace(fixture.release, path.join(fixture.root, "current")));
    const child = sendAlert(fixture);
    expect(child.stdout).toContain("BACKUP_ALERT_SENT failed");
  });

  it("refuses when the service unit does not name its PATH", () => {
    const fixture = host();
    writeFileSync(fixture.unit, `[Service]\nExecStart=${fixture.release}/bin/himawari\n`);
    const child = sendAlert(fixture);
    expect(child.stdout).toContain("BACKUP_ALERT_FAILED BACKUP_SERVICE_ENVIRONMENT_UNKNOWN");
  });
});
