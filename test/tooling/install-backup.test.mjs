import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const installer = path.resolve(
  import.meta.dirname,
  "../../scripts/operations/backup/install-backup.sh",
);
const pins = JSON.parse(readFileSync(path.resolve(path.dirname(installer), "pins.json"), "utf8"));
const listed = JSON.parse(
  readFileSync(path.resolve(path.dirname(installer), "sources.json"), "utf8"),
);
const storage = JSON.parse(
  readFileSync(path.resolve(path.dirname(installer), "cloudflare-storage.json"), "utf8"),
);
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function productionShape() {
  const root = mkdtempSync(path.join(os.tmpdir(), "install-backup-"));
  directories.push(root);
  const secrets = path.join(root, "var/lib/himawari/state/secrets");
  mkdirSync(secrets, { recursive: true });
  writeFileSync(path.join(secrets, "payload-key.v1"), "11".repeat(32), { mode: 0o600 });
  mkdirSync(path.join(root, "etc/himawari"), { recursive: true });
  const configPath = path.join(root, "etc/himawari/config.json");
  writeFileSync(
    configPath,
    `${JSON.stringify({
      deploymentId: "d",
      secretReferences: [
        { ref: "magpie", version: "v1", purpose: "model-provider", scope: "prod" },
        { ref: "payload-key", version: "v1", purpose: "payload-encryption", scope: "prod" },
      ],
    })}\n`,
    { mode: 0o640 },
  );
  const rclone = path.join(root, "usr/local/bin/rclone");
  mkdirSync(path.dirname(rclone), { recursive: true });
  writeFileSync(rclone, "#!/bin/sh\necho rclone v1.71.2\n");
  chmodSync(rclone, 0o755);
  const sqliteRsync = path.join(root, "usr/local/bin/sqlite3_rsync");
  writeFileSync(sqliteRsync, `#!/bin/sh\necho '${pins.sqliteRsync.sourceId}'\n`);
  chmodSync(sqliteRsync, 0o755);
  const metadata = path.join(root, "metadata.json");
  writeFileSync(
    metadata,
    JSON.stringify({
      canonicalRegionName: "ap-tokyo-1",
      compartmentId: "ocid1.tenancy.oc1..aaaaexample",
    }),
  );
  return { root, secrets, configPath, metadata };
}

function install(shape) {
  return spawnSync(
    "bash",
    [installer, "install", "--namespace", "nsexample", "--bucket", "himawari-backup"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        BACKUP_ROOT: shape.root,
        BACKUP_SYSTEMCTL: "true",
        BACKUP_METADATA_URL: `file://${shape.metadata}`,
      },
    },
  );
}

describe("install-backup.sh", () => {
  it("adds a backup-encryption key once when the production config has none", () => {
    const shape = productionShape();
    const first = install(shape);
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    expect(first.stdout).toContain("BACKUP_KEY_CREATED backup-key.v1");
    const key = readFileSync(path.join(shape.secrets, "backup-key.v1"), "utf8");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(path.join(shape.secrets, "backup-key.v1")).mode & 0o777).toBe(0o600);
    const config = JSON.parse(readFileSync(shape.configPath, "utf8"));
    expect(config.secretReferences).toContainEqual({
      ref: "backup-key",
      version: "v1",
      purpose: "backup-encryption",
      scope: "prod",
    });
    expect(statSync(shape.configPath).mode & 0o777).toBe(0o640);

    const second = install(shape);
    expect(second.status).toBe(0);
    expect(second.stdout).not.toContain("BACKUP_KEY_CREATED");
    expect(readFileSync(path.join(shape.secrets, "backup-key.v1"), "utf8")).toBe(key);
    const again = JSON.parse(readFileSync(shape.configPath, "utf8"));
    expect(
      again.secretReferences.filter((entry) => entry.purpose === "backup-encryption"),
    ).toHaveLength(1);
  });

  it("refuses when the config has no single payload key to copy the scope from", () => {
    const shape = productionShape();
    writeFileSync(shape.configPath, `${JSON.stringify({ secretReferences: [] })}\n`);
    const result = install(shape);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("BACKUP_INSTALL_REFUSED PAYLOAD_KEY_UNKNOWN");
  });

  it("refresh puts the deployed backup tool in place, runs it every hour and takes the retention policy from the pins without touching anything else", () => {
    const shape = productionShape();
    const settingsDirectory = path.join(shape.root, "etc/himawari-backup");
    mkdirSync(settingsDirectory, { recursive: true });
    const settings = path.join(settingsDirectory, "settings.json");
    writeFileSync(
      settings,
      '{"repository":"kept","stateRoot":"/var/lib/himawari/state","keepLocal":3,"retention":{"daily":7}}\n',
      {
        mode: 0o600,
      },
    );
    writeFileSync(path.join(settingsDirectory, "restic-password"), "kept", { mode: 0o600 });
    const calls = path.join(shape.root, "systemctl-calls");
    const systemctl = path.join(shape.root, "systemctl");
    writeFileSync(systemctl, `#!/bin/sh\necho "$*" >> ${JSON.stringify(calls)}\n`);
    chmodSync(systemctl, 0o755);
    const result = spawnSync("bash", [installer, "refresh"], {
      encoding: "utf8",
      env: { ...process.env, BACKUP_ROOT: shape.root, BACKUP_SYSTEMCTL: systemctl },
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("BACKUP_REFRESHED");
    expect(readFileSync(path.join(shape.root, "usr/local/sbin/himawari-backup"), "utf8")).toBe(
      readFileSync(path.resolve(path.dirname(installer), "himawari-backup.py"), "utf8"),
    );
    const units = path.join(shape.root, "etc/systemd/system");
    expect(readFileSync(path.join(units, "himawari-backup-check.service"), "utf8")).toContain(
      `ExecStart=/usr/bin/python3 -I /usr/local/sbin/himawari-backup check --max-age-hours ${pins.schedule.checkMaxAgeHours}`,
    );
    expect(readFileSync(path.join(units, "himawari-backup-check.timer"), "utf8")).toContain(
      `OnCalendar=${pins.schedule.check}`,
    );
    expect(readFileSync(path.join(units, "himawari-backup.service"), "utf8")).toContain(
      "himawari-backup run --reason hourly",
    );
    expect(readFileSync(path.join(units, "himawari-backup.timer"), "utf8")).toContain(
      `OnCalendar=${pins.schedule.backup}`,
    );
    expect(readFileSync(path.join(units, "himawari-backup-maintain.service"), "utf8")).toContain(
      "himawari-backup maintain",
    );
    expect(statSync(path.join(units, "himawari-backup-check.timer")).mode & 0o777).toBe(0o644);
    expect(readFileSync(calls, "utf8")).toContain(
      "enable --now himawari-backup.timer himawari-backup-maintain.timer himawari-backup-drill.timer himawari-restore-drill.timer himawari-backup-check.timer himawari-backup-deletions.path himawari-follow-check.timer himawari-follow.service",
    );
    expect(readFileSync(path.join(units, "himawari-backup-deletions.path"), "utf8")).toContain(
      "PathChanged=/var/lib/himawari/state/data/chat-deletions.json",
    );
    expect(readFileSync(path.join(units, "himawari-backup-deletions.service"), "utf8")).toContain(
      "himawari-backup deletions --wait-seconds 2700",
    );
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({
      repository: "kept",
      stateRoot: "/var/lib/himawari/state",
      retention: pins.retention,
      sources: listed.sources,
      notBackedUp: listed.notBackedUp.map(({ madeBy, ...entry }) => entry),
      computersDirectory: "/var/lib/himawari-computers",
      locked: {
        bucket: storage.locked.bucket,
        lockDays: storage.locked.lockDays,
        repositories: storage.locked.repositories,
        weeklyRepositories: storage.locked.weeklyRepositories,
        everyHours: storage.locked.everyHours,
        staleAfterHours: storage.locked.staleAfterHours,
        rcloneConfig: "/etc/himawari-backup/rclone-cloudflare.conf",
      },
      follow: {
        ...storage.follow,
        rcloneConfig: "/etc/himawari-backup/rclone-cloudflare.conf",
        litestreamPath: "/usr/local/bin/litestream",
      },
    });
    const follow = readFileSync(path.join(units, "himawari-follow.service"), "utf8");
    expect(follow).toContain("PartOf=himawari-backup.timer");
    expect(follow).toContain("WantedBy=himawari-backup.timer");
    expect(follow).toContain("After=network-online.target himawari-backup.timer");
    expect(follow).toContain("ConditionPathExists=/etc/himawari-backup/rclone-cloudflare.conf");
    expect(existsSync(path.join(shape.root, "usr/local/bin/litestream"))).toBe(false);
    expect(statSync(settings).mode & 0o777).toBe(0o600);
    expect(readFileSync(path.join(settingsDirectory, "restic-password"), "utf8")).toBe("kept");
  });

  it("[ADR-0441] keeps the Cloudflare key readable by root only, never prints it, and refuses anything else", () => {
    const shape = productionShape();
    const settingsDirectory = path.join(shape.root, "etc/himawari-backup");
    mkdirSync(settingsDirectory, { recursive: true });
    writeFileSync(
      path.join(settingsDirectory, "settings.json"),
      '{"repository":"kept","stateRoot":"/var/lib/himawari/state"}\n',
    );
    const calls = path.join(shape.root, "systemctl-calls");
    const systemctl = path.join(shape.root, "systemctl");
    writeFileSync(systemctl, `#!/bin/sh\necho "$*" >> ${JSON.stringify(calls)}\n`);
    chmodSync(systemctl, 0o755);
    const cloudflare = (input) =>
      spawnSync("bash", [installer, "cloudflare"], {
        encoding: "utf8",
        input,
        env: { ...process.env, BACKUP_ROOT: shape.root, BACKUP_SYSTEMCTL: systemctl },
      });
    const target = path.join(settingsDirectory, "rclone-cloudflare.conf");
    const key = {
      accountId: "a1".repeat(16),
      accessKeyId: "b2".repeat(16),
      secretAccessKey: "c3".repeat(32),
    };
    for (const wrong of ["", "{}", JSON.stringify({ ...key, accountId: "x\ntype = local" })]) {
      const refused = cloudflare(wrong);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("CLOUDFLARE_KEY_INVALID");
      expect(existsSync(target)).toBe(false);
    }
    const installed = cloudflare(JSON.stringify(key));
    expect(installed.stderr).toBe("");
    expect(installed.stdout).toContain("BACKUP_CLOUDFLARE_KEY_INSTALLED\n");
    expect(installed.stdout).not.toContain("c3c3");
    expect(
      spawnSync(path.join(shape.root, "usr/local/bin/litestream"), ["version"], {
        encoding: "utf8",
      }).stdout,
    ).toContain(pins.litestream.version);
    expect(existsSync(path.join(shape.root, "usr/local/sbin/himawari-follow"))).toBe(true);
    expect(readFileSync(calls, "utf8")).toMatch(/restart himawari-follow\.service\n$/u);
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(readFileSync(target, "utf8")).toContain(
      `endpoint = https://${key.accountId}.r2.cloudflarestorage.com`,
    );
    expect(
      JSON.parse(readFileSync(path.join(settingsDirectory, "settings.json"), "utf8")).locked.bucket,
    ).toBe(storage.locked.bucket);
  });
  it("[ADR-0441] makes a new machine able to fetch the data with only the kept password and a Cloudflare key, without Oracle", () => {
    const shape = productionShape();
    const litestream = path.join(shape.root, "usr/local/bin/litestream");
    writeFileSync(litestream, `#!/bin/sh\necho '${pins.litestream.version}'\n`);
    chmodSync(litestream, 0o755);
    const key = JSON.stringify({
      accountId: "a1".repeat(16),
      accessKeyId: "b2".repeat(16),
      secretAccessKey: "c3".repeat(32),
    });
    const restoreOnly = () =>
      spawnSync("bash", [installer, "restore-only"], {
        encoding: "utf8",
        input: key,
        env: {
          ...process.env,
          BACKUP_ROOT: shape.root,
          BACKUP_SYSTEMCTL: "false",
          BACKUP_METADATA_URL: "file:///nowhere",
        },
      });
    const settingsDirectory = path.join(shape.root, "etc/himawari-backup");
    const refused = restoreOnly();
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("PASSWORD_MISSING");
    expect(existsSync(path.join(settingsDirectory, "settings.json"))).toBe(false);

    writeFileSync(path.join(settingsDirectory, "restic-password"), "kept");
    const ready = restoreOnly();
    expect(ready.stderr).toBe("");
    expect(ready.stdout).toBe("BACKUP_READY_TO_RESTORE run himawari-restore list\n");
    expect(readFileSync(path.join(settingsDirectory, "restic-password"), "utf8")).toBe("kept");
    const settings = JSON.parse(
      readFileSync(path.join(settingsDirectory, "settings.json"), "utf8"),
    );
    expect(settings).toMatchObject({
      stateRoot: "/var/lib/himawari/state",
      locked: { bucket: storage.locked.bucket },
      follow: { bucket: storage.follow.bucket },
    });
    expect(existsSync(path.join(shape.root, "etc/systemd/system"))).toBe(false);
    const library = path.join(shape.root, "usr/local/lib/himawari-restore");
    expect(statSync(library).mode & 0o777).toBe(0o755);
    const reader = spawnSync(
      process.execPath,
      [path.join(library, "scripts/operations/backup/start-and-read.mjs"), "/none", "/none"],
      { encoding: "utf8" },
    );
    expect(reader.stdout).toMatch(/^READ_BACK_FAILED /u);
    expect(reader.stderr).not.toContain("ERR_MODULE_NOT_FOUND");
    const restore = path.join(shape.root, "usr/local/sbin/himawari-restore");
    expect(spawnSync("python3", ["-I", restore, "--help"], { encoding: "utf8" }).stdout).toContain(
      "fetch",
    );
  });
});
