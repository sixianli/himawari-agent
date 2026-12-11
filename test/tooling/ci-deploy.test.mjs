import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const source = path.resolve(import.meta.dirname, "../../scripts/delivery-mode");
const backupSource = path.resolve(import.meta.dirname, "../../scripts/operations/backup");
const computerImageSource = path.resolve(
  import.meta.dirname,
  "../../packages/runtime-sandbox/computer-image",
);
const directories = [];

function git(repo, ...args) {
  const child = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  expect(child.status).toBe(0);
  return child.stdout.trim();
}

function commitFile(repo, file, content) {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), content);
  git(repo, "add", "-A");
  git(
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-q",
    "-m",
    file + content.length,
  );
  return git(repo, "rev-parse", "HEAD");
}

function workspace() {
  const repo = mkdtempSync(path.join(os.tmpdir(), "ci-deploy-"));
  directories.push(`${repo}-fake-ssh.sh`, `${repo}-lost-ssh.sh`);
  directories.push(repo);
  git(repo, "init", "-q");
  mkdirSync(path.join(repo, "scripts/delivery-mode/instances"), { recursive: true });
  for (const file of [
    "ci-deploy.sh",
    "host-system.py",
    "deploy-preflight.py",
    "sandbox-command-links.py",
    "embedding-artifact-check.py",
    "deploy-target-paths.py",
  ])
    cpSync(path.join(source, file), path.join(repo, "scripts/delivery-mode", file));
  cpSync(
    path.join(source, "instances/andy-production.json"),
    path.join(repo, "scripts/delivery-mode/instances/andy-production.json"),
  );
  mkdirSync(path.join(repo, "packages/runtime-sandbox/computer-image"), { recursive: true });
  cpSync(
    path.join(computerImageSource, "document-python-requirements.txt"),
    path.join(repo, "packages/runtime-sandbox/computer-image/document-python-requirements.txt"),
  );
  mkdirSync(path.join(repo, "scripts/operations/backup"), { recursive: true });
  for (const file of ["himawari-backup.py", "install-backup.sh", "pins.json"])
    cpSync(path.join(backupSource, file), path.join(repo, "scripts/operations/backup", file));
  const first = commitFile(repo, "src/app.ts", "one");
  const fakeSsh = `${repo}-fake-ssh.sh`;
  directories.push(`${repo}-remote.log`, `${repo}-host-system.py`);
  writeFileSync(
    fakeSsh,
    [
      "#!/bin/bash",
      "for command; do :; done",
      '[ -n "$FAKE_BACKUP_INSTALLED" ] || FAKE_BACKUP_INSTALLED=1',
      '[ -n "$FAKE_BACKUP_EXIT" ] || FAKE_BACKUP_EXIT=0',
      '[ -n "$FAKE_HOST_SYSTEM_EXIT" ] || FAKE_HOST_SYSTEM_EXIT=0',
      '[ -n "$FAKE_HEARTBEAT_INSTALLED" ] || FAKE_HEARTBEAT_INSTALLED=1',
      '[ -n "$FAKE_HEARTBEAT_EXIT" ] || FAKE_HEARTBEAT_EXIT=0',
      '[ -n "$FAKE_WRITEBACK_EXIT" ] || FAKE_WRITEBACK_EXIT=0',
      `echo "$command" >> ${repo}-remote.log`,
      'case "$command" in',
      '  "test -f /etc/himawari-backup/settings.json") exit "$FAKE_BACKUP_INSTALLED" ;;',
      "  *install-backup.sh*refresh) exit 0 ;;",
      '  *"systemctl set-property"*) exit "$FAKE_WRITEBACK_EXIT" ;;',
      '  *"himawari-backup run"*) exit "$FAKE_BACKUP_EXIT" ;;',
      '  "test -f /etc/himawari-heartbeat/healthcheck-url") exit "$FAKE_HEARTBEAT_INSTALLED" ;;',
      '  *install-heartbeat.sh*) exit "$FAKE_HEARTBEAT_EXIT" ;;',
      `  "/usr/bin/python3 -I -") cat > ${repo}-host-system.py; exit "$FAKE_HOST_SYSTEM_EXIT" ;;`,
      "esac",
      `echo /opt/himawari/releases/2026-11-25-${first.slice(0, 8)}`,
      "",
    ].join("\n"),
  );
  chmodSync(fakeSsh, 0o755);
  return { repo, first, fakeSsh };
}

function run(repo, environment) {
  return spawnSync("bash", [path.join(repo, "scripts/delivery-mode/ci-deploy.sh")], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...environment },
  });
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("ci-deploy.sh", () => {
  it("refuses without a host and with an unsafe host", () => {
    const { repo, first } = workspace();
    const none = run(repo, { HIMAWARI_DEPLOY_COMMIT: first });
    expect(none.status).toBe(2);
    expect(none.stderr).toContain("HOST_MISSING");
    const unsafe = run(repo, { HIMAWARI_PACKET_HOST: "a;b", HIMAWARI_DEPLOY_COMMIT: first });
    expect(unsafe.stderr).toContain("HOST_UNSAFE");
  });

  it("refuses a commit that is not the checkout", () => {
    const { repo, first } = workspace();
    commitFile(repo, "src/app.ts", "two");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_DEPLOY_COMMIT: first,
    });
    expect(child.stderr).toContain("CHECKOUT_MISMATCH");
  });

  it("skips when the running release is already this commit", () => {
    const { repo, first, fakeSsh } = workspace();
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: first,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("CI_DEPLOY_SKIPPED already-running");
  });

  it("[I-120] when this commit already runs, it still installs the computers, so a computers step that failed is retried by running the deploy again", () => {
    const { repo, first, fakeSsh } = workspace();
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: first,
    });
    const release = `/opt/himawari/releases/2026-11-25-${first.slice(0, 8)}`;
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("CI_DEPLOY_SKIPPED already-running");
    expect(child.stdout).toContain(`CI_DEPLOY_COMPUTERS ${release}`);
    expect(readFileSync(`${repo}-remote.log`, "utf8")).toContain(
      `install-computers.sh' ensure --release '${release}'`,
    );
  });

  it("REVERSE: when the caller only says this commit already runs, nothing is installed on the host", () => {
    const { repo, first, fakeSsh } = workspace();
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: first,
      HIMAWARI_DEPLOY_SINCE: first,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("CI_DEPLOY_SKIPPED already-running");
    expect(child.stdout).not.toContain("CI_DEPLOY_COMPUTERS");
    expect(existsSync(`${repo}-remote.log`)).toBe(false);
  });

  it("[I-120] skips an older confirmed commit when production already runs a newer one", () => {
    const { repo, first, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "two");
    git(repo, "checkout", "-q", "--detach", first);
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: first,
      HIMAWARI_DEPLOY_SINCE: second,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("CI_DEPLOY_SKIPPED running-is-newer");
    expect(child.stdout).not.toContain("CI_DEPLOY_PREPARE");
  });

  it("[I-120] installs the deploy entry of the commit it runs so entry fixes reach the server", () => {
    const { repo, first, fakeSsh } = workspace();
    const entrySource = path.resolve(import.meta.dirname, "../../scripts/install/deploy-entry");
    cpSync(entrySource, path.join(repo, "scripts/install/deploy-entry"), { recursive: true });
    const library = mkdtempSync(path.join(os.tmpdir(), "entry-library-"));
    directories.push(library, `${library}.old`);
    writeFileSync(path.join(library, "himawari-deploy-entry"), "old entry\n");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: first,
      HIMAWARI_DEPLOY_ENTRY_LIBRARY: library,
    });
    expect(child.stdout).toContain(`CI_DEPLOY_ENTRY_UPDATED ${library} from ${first}`);
    expect(readFileSync(path.join(library, "himawari-deploy-entry"), "utf8")).toBe(
      readFileSync(path.join(entrySource, "himawari-deploy-entry"), "utf8"),
    );
    expect(statSync(path.join(library, "shim/ssh")).mode & 0o777).toBe(0o755);
    const again = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: first,
      HIMAWARI_DEPLOY_ENTRY_LIBRARY: library,
    });
    expect(again.stdout).not.toContain("CI_DEPLOY_ENTRY_UPDATED");
  });

  it("[I-120] keeps the installed deploy entry when the new one does not parse, so a broken entry cannot lock everyone out of the server", () => {
    const { repo, first, fakeSsh } = workspace();
    const entrySource = path.resolve(import.meta.dirname, "../../scripts/install/deploy-entry");
    const copied = path.join(repo, "scripts/install/deploy-entry");
    cpSync(entrySource, copied, { recursive: true });
    writeFileSync(path.join(copied, "himawari-deploy-entry"), "#!/bin/bash\nif [[ broken\n");
    const library = mkdtempSync(path.join(os.tmpdir(), "entry-library-"));
    directories.push(library, `${library}.old`);
    writeFileSync(path.join(library, "himawari-deploy-entry"), "old entry\n");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: first,
      HIMAWARI_DEPLOY_ENTRY_LIBRARY: library,
    });
    expect(child.stderr).toContain("CI_DEPLOY_ENTRY_UPDATE_FAILED");
    expect(child.stdout).not.toContain("CI_DEPLOY_ENTRY_UPDATED");
    expect(readFileSync(path.join(library, "himawari-deploy-entry"), "utf8")).toBe("old entry\n");
    expect(
      readdirSync(path.dirname(library)).filter((name) =>
        name.startsWith(`${path.basename(library)}.new.`),
      ),
    ).toEqual([]);
  });

  it("skips when only documents changed since the running release", () => {
    const { repo, first, fakeSsh } = workspace();
    const second = commitFile(repo, "docs/notes.md", "notes");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(child.stdout).toContain(`CI_DEPLOY_RUNNING ${first}`);
    expect(child.stdout).toContain("CI_DEPLOY_SKIPPED no-deployable-files-changed");
    expect(child.status).toBe(0);
  });

  it("goes on to build a packet when program files changed", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(child.stdout).toContain("CI_DEPLOY_PREPARE");
    expect(child.stderr).toContain("PREPARE_FAILED");
    expect(child.status).toBe(3);
  });

  it("[I-120] runs deploy.sh on the built packet with rollback on failure and no shadow machine", () => {
    const { repo, fakeSsh } = workspace();
    const scripts = path.join(repo, "scripts/delivery-mode");
    const packet = path.join(repo, "built-packet");
    const seen = `${repo}-deploy-environment`;
    directories.push(seen);
    writeFileSync(
      path.join(scripts, "make-packet.py"),
      `import json\nprint("PACKET_READY " + json.dumps({"packet": ${JSON.stringify(packet)}}))\n`,
    );
    writeFileSync(
      path.join(scripts, "deploy.sh"),
      `echo "shadow=\${HIMAWARI_DEPLOY_SHADOW_REHEARSAL:-unset} rehearseOnly=\${HIMAWARI_DEPLOY_REHEARSE_ONLY:-unset} onFailure=$HIMAWARI_DEPLOY_ON_FAILURE packet=$1" > ${JSON.stringify(seen)}\necho "DEPLOY_STOPPED_AT S1_COPY_CHECK" >&2\nexit 10\n`,
    );
    mkdirSync(packet, { recursive: true });
    writeFileSync(path.join(packet, "keep"), "");
    writeFileSync(
      path.join(packet, "packet-parameters.json"),
      JSON.stringify({ DATE: "2026-11-29", LABEL: "first" }),
    );
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(readFileSync(seen, "utf8")).toBe(
      `shadow=unset rehearseOnly=unset onFailure=rollback packet=${packet}\n`,
    );
    expect(child.stderr).toContain("CI_DEPLOY_FAILED exit=10");
    expect(child.stdout).not.toContain("CI_DEPLOY_READBACK");
    expect(child.status).toBe(4);
  });

  it("warns and goes on when the backup is not installed yet", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(child.stderr).toContain("CI_DEPLOY_BACKUP_NOT_INSTALLED");
    expect(child.stdout).toContain("CI_DEPLOY_PREPARE");
  });

  it("backs up before building a packet and refreshes the backup tool from the deployed commit", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_BACKUP_INSTALLED: "0",
    });
    const output = child.stdout;
    expect(output.indexOf("CI_DEPLOY_BACKUP_START")).toBeGreaterThan(-1);
    expect(output.indexOf("CI_DEPLOY_BACKUP_START")).toBeLessThan(
      output.indexOf("CI_DEPLOY_PREPARE"),
    );
    const log = readFileSync(`${repo}-remote.log`, "utf8");
    expect(log).toContain("himawari-backup run --reason pre-deploy");
    expect(log).toContain(`bash '${repo}/scripts/operations/backup/install-backup.sh' refresh`);
    expect(log.indexOf("install-backup.sh' refresh")).toBeLessThan(
      log.indexOf("python3 -I /usr/local/sbin/himawari-backup run --reason pre-deploy"),
    );
  });

  it("[I-261210-n3jw] waits for a daily backup that holds the backup lock instead of refusing the deploy", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_BACKUP_INSTALLED: "0",
    });
    const log = readFileSync(`${repo}-remote.log`, "utf8");
    expect(log).toContain("himawari-backup run --reason pre-deploy --wait-seconds 2700");
  });

  it("caps unwritten data instead of rate limiting the packet builder and the backup, so their writes never queue in front of the live database", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_BACKUP_INSTALLED: "0",
    });
    const output = child.stdout;
    const order = [
      "CI_DEPLOY_STALE_BACKUP\n",
      "CI_DEPLOY_WRITEBACK_DEFAULTS_FOR_BACKUP\n",
      "CI_DEPLOY_BACKUP_START\n",
      "CI_DEPLOY_WRITEBACK\n",
      "CI_DEPLOY_PREPARE",
    ].map((line) => output.indexOf(line));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    const log = readFileSync(`${repo}-remote.log`, "utf8");
    expect(log).toContain(
      "printf 'vm.dirty_background_bytes = %s\\nvm.dirty_bytes = %s\\n' '16777216' '67108864' > /etc/sysctl.d/60-himawari-writeback.conf && /usr/sbin/sysctl -q -p /etc/sysctl.d/60-himawari-writeback.conf",
    );
    expect(log).toMatch(
      /systemctl set-property user-\$\{uid\}\.slice IOReadBandwidthMax= IOWriteBandwidthMax= CPUWeight=20/,
    );
    expect(log).not.toMatch(/BandwidthMax='/);
    expect(log).toContain(
      "rm -f /etc/sysctl.d/60-himawari-writeback.conf && /usr/sbin/sysctl -q -w vm.dirty_background_ratio=10 vm.dirty_ratio=20",
    );
    expect(log).toMatch(
      /systemctl list-units --type=service --state=active --plain --no-legend 'run-\*'.*grep -q 'himawari-backup run --reason pre-deploy'.*systemctl stop/,
    );
    expect(log).toContain(
      "/usr/bin/systemd-run --quiet --wait --collect --pipe -p Nice=19 -p CPUWeight=20 /usr/bin/python3 -I /usr/local/sbin/himawari-backup run --reason pre-deploy",
    );
  });

  it("keeps deploying and says so when the cap on unwritten data cannot be applied", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_WRITEBACK_EXIT: "1",
    });
    expect(child.stderr).toContain("CI_DEPLOY_WRITEBACK_NOT_APPLIED");
    expect(child.stdout).toContain("CI_DEPLOY_PREPARE");
  });

  it("deploys nothing when the backup before deploying fails", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_BACKUP_INSTALLED: "0",
      FAKE_BACKUP_EXIT: "1",
    });
    expect(child.status).toBe(6);
    expect(child.stderr).toContain("CI_DEPLOY_REFUSED BACKUP_FAILED");
    expect(child.stdout).not.toContain("CI_DEPLOY_PREPARE");
  });

  it("reinstalls the heartbeat with the outage push from the deployed commit before building", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_HEARTBEAT_INSTALLED: "0",
    });
    const output = child.stdout;
    expect(output.indexOf("CI_DEPLOY_HEARTBEAT_REFRESH")).toBeGreaterThan(-1);
    expect(output.indexOf("CI_DEPLOY_HEARTBEAT_REFRESH")).toBeLessThan(
      output.indexOf("CI_DEPLOY_PREPARE"),
    );
    expect(readFileSync(`${repo}-remote.log`, "utf8")).toContain(
      `bash '${repo}/scripts/operations/heartbeat/install-heartbeat.sh' install --keep-url --instance '${repo}/scripts/delivery-mode/instances/andy-production.json'`,
    );
  });

  it("deploys nothing when the heartbeat cannot be reinstalled, and only warns when it was never installed", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const failed = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_HEARTBEAT_INSTALLED: "0",
      FAKE_HEARTBEAT_EXIT: "2",
    });
    expect(failed.status).toBe(3);
    expect(failed.stderr).toContain("CI_DEPLOY_REFUSED HEARTBEAT_REFRESH_FAILED");
    expect(failed.stdout).not.toContain("CI_DEPLOY_PREPARE");
    const missing = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(missing.stderr).toContain("CI_DEPLOY_HEARTBEAT_NOT_INSTALLED");
    expect(missing.stdout).toContain("CI_DEPLOY_PREPARE");
  });

  it("tightens the database file modes before building the packet", () => {
    const { repo, first } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const log = `${repo}-ssh-calls.log`;
    directories.push(log);
    const recorder = `${repo}-fake-ssh.sh`;
    writeFileSync(
      recorder,
      `#!/bin/bash\necho "$@" >> ${log}\ncat > /dev/null\necho /opt/himawari/releases/2026-11-25-${first.slice(0, 8)}\n`,
    );
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: recorder,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(child.stdout).toContain("CI_DEPLOY_DB_PERMISSIONS");
    expect(child.stdout.indexOf("CI_DEPLOY_DB_PERMISSIONS")).toBeLessThan(
      child.stdout.indexOf("CI_DEPLOY_PREPARE"),
    );
    expect(readFileSync(log, "utf8")).toContain("chmod 600");
    expect(child.stdout.indexOf("CI_DEPLOY_NODE_OWNERSHIP")).toBeGreaterThan(-1);
    expect(child.stdout.indexOf("CI_DEPLOY_NODE_OWNERSHIP")).toBeLessThan(
      child.stdout.indexOf("CI_DEPLOY_PREPARE"),
    );
    expect(readFileSync(log, "utf8")).toContain("chown -R root:root /opt/himawari/node");
    expect(child.stdout.indexOf("CI_DEPLOY_BUILDER_HOME_OWNERSHIP")).toBeGreaterThan(-1);
    expect(child.stdout.indexOf("CI_DEPLOY_BUILDER_HOME_OWNERSHIP")).toBeLessThan(
      child.stdout.indexOf("CI_DEPLOY_PREPARE"),
    );
    expect(readFileSync(log, "utf8")).toContain("chown -R himawari-build:himawari-build");
  });

  it("[I-120] gives the service account the configuration directory so S7 can write config.json.next beside config.json", () => {
    const { repo, first } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const log = `${repo}-ssh-calls.log`;
    directories.push(log);
    const recorder = `${repo}-fake-ssh.sh`;
    writeFileSync(
      recorder,
      `#!/bin/bash\necho "$@" >> ${log}\ncat > /dev/null\necho /opt/himawari/releases/2026-11-25-${first.slice(0, 8)}\n`,
    );
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: recorder,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(child.stdout.indexOf("CI_DEPLOY_CONFIG_DIRECTORY_OWNERSHIP")).toBeGreaterThan(-1);
    expect(child.stdout.indexOf("CI_DEPLOY_CONFIG_DIRECTORY_OWNERSHIP")).toBeLessThan(
      child.stdout.indexOf("CI_DEPLOY_PREPARE"),
    );
    expect(readFileSync(log, "utf8")).toContain('chown "$owner:$owner" "$config"');
  });

  it("installs the document tools and pins the next boot before building the packet", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(child.stdout.indexOf("CI_DEPLOY_HOST_SYSTEM")).toBeGreaterThan(-1);
    expect(child.stdout.indexOf("CI_DEPLOY_HOST_SYSTEM")).toBeLessThan(
      child.stdout.indexOf("CI_DEPLOY_PREPARE"),
    );
    const program = readFileSync(`${repo}-host-system.py`, "utf8");
    expect(program).toContain("HOST_SYSTEM_OK");
    expect(program).toContain("weasyprint==70.0");
  });

  it("[I-120] clears what the last failed attempt left on the host before building the next packet", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const outputRoot = path.join(repo, ".ci-output/production");
    for (const name of ["2026-11-27-first-change-packet-06", "2026-11-27-first-change-packet-07"]) {
      mkdirSync(path.join(outputRoot, name, "inputs"), { recursive: true });
      writeFileSync(path.join(outputRoot, name, "inputs/bindings.json"), "{}");
      writeFileSync(path.join(outputRoot, name, "freeze-manifest.json"), "{}");
    }
    directories.push(`${repo}-cleanup.log`);
    writeFileSync(
      path.join(repo, "scripts/delivery-mode/release-cleanup.py"),
      `import sys\nopen(${JSON.stringify(`${repo}-cleanup.log`)}, "a").write(" ".join(sys.argv[1:]) + "\\n")\n`,
    );
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    const cleanup = child.stdout.indexOf("CI_DEPLOY_PREVIOUS_CLEANUP ");
    expect(cleanup).toBeGreaterThan(-1);
    const report = child.stdout.indexOf(
      `CI_DEPLOY_LAST_FAILURE_REPORT ${path.join(outputRoot, "2026-11-27-first-change-packet-07")}`,
    );
    expect(report).toBeGreaterThan(-1);
    expect(report).toBeLessThan(cleanup);
    expect(cleanup).toBeLessThan(child.stdout.indexOf("CI_DEPLOY_PREPARE"));
    expect(readFileSync(`${repo}-cleanup.log`, "utf8")).toBe(
      `${path.join(outputRoot, "2026-11-27-first-change-packet-07")} apply\n`,
    );
  });

  it("skips the previous-attempt cleanup when no packet was built before", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(child.stdout).not.toContain("CI_DEPLOY_PREVIOUS_CLEANUP");
    expect(child.stdout).toContain("CI_DEPLOY_PREPARE");
  });

  it("deploys nothing when the host system step fails", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_HOST_SYSTEM_EXIT: "1",
    });
    expect(child.status).toBe(3);
    expect(child.stderr).toContain("CI_DEPLOY_REFUSED HOST_SYSTEM_FAILED");
    expect(child.stdout).not.toContain("CI_DEPLOY_PREPARE");
  });

  it("[I-120] after a packet deploy the release is named by date and label, and the deploy, the computers and the next deploy still know what is running", () => {
    const { repo, first } = workspace();
    const scripts = path.join(repo, "scripts/delivery-mode");
    const packet = path.join(repo, "built-packet");
    const outputRoot = `${repo}-production-output`;
    directories.push(outputRoot);
    const log = `${repo}-label-remote.log`;
    directories.push(log);
    writeFileSync(
      path.join(scripts, "make-packet.py"),
      `import json\nprint("PACKET_READY " + json.dumps({"packet": ${JSON.stringify(packet)}}))\n`,
    );
    writeFileSync(path.join(scripts, "deploy.sh"), "exit 0\n");
    mkdirSync(packet, { recursive: true });
    writeFileSync(
      path.join(packet, "packet-parameters.json"),
      JSON.stringify({ DATE: "2026-11-29", LABEL: "first" }),
    );
    const labelled = `${repo}-label-ssh.sh`;
    const unit = `${repo}-label-unit.service`;
    directories.push(labelled, unit);
    writeFileSync(
      unit,
      "ExecStart=/opt/himawari/node/bin/node pair-supervisor.mjs --prefix /opt/himawari/releases/2026-11-29-first --config /etc/himawari/config.json\n",
    );
    writeFileSync(
      labelled,
      [
        "#!/bin/bash",
        "for command; do :; done",
        `echo "$command" >> ${log}`,
        "cat > /dev/null",
        'case "$command" in',
        '  *"systemctl is-active"*) echo active ;;',
        `  *"grep -o -m1 -E"*) eval "\${command//\\/etc\\/systemd\\/system\\/himawari-prod.service/${unit}}" ;;`,
        "esac",
        "",
      ].join("\n"),
    );
    chmodSync(labelled, 0o755);
    const second = commitFile(repo, "src/app.ts", "changed");
    const deployed = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: labelled,
      HIMAWARI_DEPLOY_COMMIT: second,
      HIMAWARI_DEPLOY_SINCE: first,
      HIMAWARI_DEPLOY_OUTPUT_ROOT: outputRoot,
    });
    expect(deployed.stderr).not.toContain("CI_DEPLOY_REFUSED");
    expect(deployed.stdout).toContain(`CI_DEPLOY_RELEASE_RECORDED 2026-11-29-first ${second}`);
    expect(deployed.stdout).toContain(
      "CI_DEPLOY_COMPUTERS /opt/himawari/releases/2026-11-29-first",
    );
    expect(deployed.status).toBe(0);
    expect(readFileSync(log, "utf8")).toContain(
      "install-computers.sh' ensure --release '/opt/himawari/releases/2026-11-29-first'",
    );
    const third = commitFile(repo, "docs/notes.md", "notes");
    const next = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: labelled,
      HIMAWARI_DEPLOY_COMMIT: third,
      HIMAWARI_DEPLOY_OUTPUT_ROOT: outputRoot,
    });
    expect(next.stdout).toContain(`CI_DEPLOY_RUNNING ${second}`);
    expect(next.stderr).not.toContain("RUNNING_");
  });

  function packetDeploy(deployScript, extra = {}) {
    const { repo, first } = workspace();
    const scripts = path.join(repo, "scripts/delivery-mode");
    const packet = path.join(repo, "built-packet");
    const outputRoot = `${repo}-production-output`;
    const log = `${repo}-computers-remote.log`;
    const ssh = `${repo}-computers-ssh.sh`;
    directories.push(outputRoot, log, ssh);
    writeFileSync(
      path.join(scripts, "make-packet.py"),
      `import json\nprint("PACKET_READY " + json.dumps({"packet": ${JSON.stringify(packet)}}))\n`,
    );
    writeFileSync(path.join(scripts, "deploy.sh"), deployScript(log));
    mkdirSync(packet, { recursive: true });
    writeFileSync(
      path.join(packet, "packet-parameters.json"),
      JSON.stringify({ DATE: "2026-11-29", LABEL: "second" }),
    );
    writeFileSync(
      ssh,
      [
        "#!/bin/bash",
        "for command; do :; done",
        `echo "$command" >> ${log}`,
        "cat > /dev/null",
        'case "$command" in',
        '  *"systemctl is-active"*) echo active ;;',
        '  *"grep -o -m1 -E"*) echo /opt/himawari/releases/2026-11-29-first ;;',
        "esac",
        "",
      ].join("\n"),
    );
    chmodSync(ssh, 0o755);
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: ssh,
      HIMAWARI_DEPLOY_COMMIT: second,
      HIMAWARI_DEPLOY_SINCE: first,
      HIMAWARI_DEPLOY_OUTPUT_ROOT: outputRoot,
      ...extra,
    });
    return { child, lines: readFileSync(log, "utf8").split("\n") };
  }

  it("[I-120] each user's computer service keeps running through the deploy and moves to the new release after the switch", () => {
    const { child, lines } = packetDeploy((log) => `echo DEPLOY_SH_RAN >> '${log}'\nexit 0\n`);
    expect(child.status, child.stderr).toBe(0);
    const deploy = lines.indexOf("DEPLOY_SH_RAN");
    const ensure = lines.findIndex((line) => line.includes("install-computers.sh' ensure"));
    expect(lines.some((line) => line.includes("install-computers.sh' stop"))).toBe(false);
    expect(deploy).toBeGreaterThan(-1);
    expect(ensure).toBeGreaterThan(deploy);
  });

  it("[I-120] a deploy that fails and rolls back starts the computers again on the release that runs afterwards", () => {
    const { child, lines } = packetDeploy((log) => `echo DEPLOY_SH_RAN >> '${log}'\nexit 1\n`);
    expect(child.status).toBe(4);
    expect(child.stderr).toContain("CI_DEPLOY_FAILED exit=1");
    expect(child.stderr).not.toContain("CI_DEPLOY_COMPUTERS_NOT_RESTARTED");
    const deploy = lines.indexOf("DEPLOY_SH_RAN");
    const ensure = lines.findIndex((line) =>
      line.includes(
        "install-computers.sh' ensure --release '/opt/himawari/releases/2026-11-29-first'",
      ),
    );
    expect(ensure).toBeGreaterThan(deploy);
  });

  it("refuses when the running release is not a known commit", () => {
    const { repo, first } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const lost = `${repo}-lost-ssh.sh`;
    writeFileSync(lost, "#!/bin/bash\necho /opt/himawari/releases/2026-11-25-deadbeef\n");
    chmodSync(lost, 0o755);
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: lost,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(child.stderr).toContain("RUNNING_COMMIT_UNKNOWN");
    expect(first).not.toBe(second);
  });
});
