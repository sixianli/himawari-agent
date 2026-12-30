import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const installer = path.join(root, "scripts/magpie/host/install-magpie-update.sh");
const instance = path.join(root, "scripts/delivery-mode/instances/andy-production.json");
const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("[MAGPIE-UPDATE] the weekly Magpie update on the host", () => {
  it("installs a timer, a command for the owner and the alert, and removes them all", () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "magpie-update-"));
    directories.push(directory);
    const calls = path.join(directory, "calls");
    const systemctl = path.join(directory, "systemctl");
    writeFileSync(systemctl, `#!/bin/bash\necho "$*" >> ${calls}\n`);
    chmodSync(systemctl, 0o755);
    const prefix = path.join(directory, "root");
    const run = (...args) =>
      spawnSync("bash", [installer, ...args], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          MAGPIE_UPDATE_ROOT: prefix,
          MAGPIE_UPDATE_SYSTEMCTL: systemctl,
        },
      });
    const read = (file) => readFileSync(path.join(prefix, file), "utf8");
    const installed = run("install", "--instance", instance, "--lock", "/var/lib/d/deploy.lock");
    expect(installed.stderr).toBe("");
    expect(installed.stdout).toContain("MAGPIE_UPDATE_INSTALLED");
    expect(readFileSync(calls, "utf8")).toContain(
      "enable --now magpie-update.timer magpie-update-push.path\nrestart magpie-update.timer",
    );
    expect(read("etc/systemd/system/magpie-update.timer")).toContain(
      "OnCalendar=Wed *-*-* 05:05:00 Asia/Tokyo",
    );
    expect(read("etc/systemd/system/magpie-update.service")).toContain(
      "ExecStart=/usr/local/sbin/magpie-update auto",
    );
    expect(read("etc/systemd/system/magpie-update-push.service")).toContain(
      "--kind magpie --unit-path /etc/systemd/system/himawari-prod.service",
    );
    const command = read("usr/local/sbin/magpie-update");
    expect(command).toContain("HIMAWARI_OPS_STATE_ROOT=/var/lib/himawari ");
    expect(command).toContain("9> /var/lib/d/deploy.lock");
    expect(
      spawnSync("bash", ["-n", path.join(prefix, "usr/local/sbin/magpie-update")]).status,
    ).toBe(0);
    expect(existsSync(path.join(prefix, "usr/local/lib/magpie-update/push.py"))).toBe(true);

    expect(run("remove").stdout).toContain("MAGPIE_UPDATE_REMOVED");
    for (const file of [
      "etc/systemd/system/magpie-update.timer",
      "etc/systemd/system/magpie-update-push.path",
      "usr/local/sbin/magpie-update",
    ])
      expect(existsSync(path.join(prefix, file))).toBe(false);
  });

  it("REVERSE: installs nothing without the lock that deploys hold", () => {
    expect(
      spawnSync("bash", [installer, "install", "--instance", instance], {
        env: { PATH: process.env.PATH, MAGPIE_UPDATE_ROOT: "/nonexistent" },
      }).status,
    ).toBe(64);
  });
});
