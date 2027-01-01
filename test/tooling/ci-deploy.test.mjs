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
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { releasePackage, treeOf } from "./release-package-fixture.mjs";

const source = path.resolve(import.meta.dirname, "../../scripts/delivery-mode");
const backupSource = path.resolve(import.meta.dirname, "../../scripts/operations/backup");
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
    "embedding-artifact-check.py",
    "deploy-target-paths.py",
    "handoff_probe.py",
  ])
    cpSync(path.join(source, file), path.join(repo, "scripts/delivery-mode", file));
  cpSync(
    path.join(source, "release-package/package.py"),
    path.join(repo, "scripts/delivery-mode/release-package/package.py"),
  );
  mkdirSync(path.join(repo, "scripts/disk-hygiene"), { recursive: true });
  cpSync(
    path.resolve(source, "../disk-hygiene/prune-rebuildable.py"),
    path.join(repo, "scripts/disk-hygiene/prune-rebuildable.py"),
  );
  mkdirSync(path.join(repo, "scripts/operations/computers"), { recursive: true });
  cpSync(
    path.resolve(source, "../operations/computers/settings.json"),
    path.join(repo, "scripts/operations/computers/settings.json"),
  );
  cpSync(
    path.join(source, "instances/andy-production.json"),
    path.join(repo, "scripts/delivery-mode/instances/andy-production.json"),
  );
  const graceSource = JSON.parse(
    readFileSync(path.join(source, "instances/andy-production.json"), "utf8"),
  ).handoffProbe.appGraceSource;
  mkdirSync(path.dirname(path.join(repo, graceSource)), { recursive: true });
  cpSync(path.resolve(source, "../..", graceSource), path.join(repo, graceSource));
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
      '[ -n "$FAKE_ACCOUNT_ERASE_EXIT" ] || FAKE_ACCOUNT_ERASE_EXIT=0',
      `echo "$command" >> ${repo}-remote.log`,
      'case "$command" in',
      '  "test -f /etc/himawari-backup/settings.json") exit "$FAKE_BACKUP_INSTALLED" ;;',
      "  *install-backup.sh*refresh) exit 0 ;;",
      '  *"systemctl set-property"*) exit "$FAKE_WRITEBACK_EXIT" ;;',
      '  *"himawari-backup run"*) exit "$FAKE_BACKUP_EXIT" ;;',
      '  *"systemctl is-active"*) [ -z "$FAKE_SERVICE_STATE" ] || { echo "$FAKE_SERVICE_STATE"; exit 0; } ;;',
      '  "test -f /etc/himawari-heartbeat/healthcheck-url") exit "$FAKE_HEARTBEAT_INSTALLED" ;;',
      '  *"df --output=avail"*) [ -n "$FAKE_FREE_BYTES" ] || FAKE_FREE_BYTES=60000000000; echo "$FAKE_FREE_BYTES"; exit 0 ;;',
      '  *install-heartbeat.sh*) exit "$FAKE_HEARTBEAT_EXIT" ;;',
      '  *install-account-erase.sh*) exit "$FAKE_ACCOUNT_ERASE_EXIT" ;;',
      `  "/usr/bin/python3 -I -") cat > ${repo}-host-system.py; exit "$FAKE_HOST_SYSTEM_EXIT" ;;`,
      "esac",
      `echo /opt/himawari/releases/2026-11-25-${first.slice(0, 8)}`,
      "",
    ].join("\n"),
  );
  chmodSync(fakeSsh, 0o755);
  return { repo, first, fakeSsh };
}

const UNNOTICED_SWITCH = [
  { kind: "stream", event: "open", at: 0 },
  { kind: "request", start: 0, end: 0.02, ok: true },
  { kind: "probe", event: "stop", at: 1 },
];

function deployMeasuredBy(scripts, deployScript, samples) {
  writeFileSync(
    path.join(scripts, "handoff_probe.py"),
    samples === null
      ? "import sys\nsys.exit(1)\n"
      : [
          "import os, pathlib, runpy, sys",
          "if sys.argv[1] == 'run':",
          "    samples = pathlib.Path(sys.argv[sys.argv.index('--samples') + 1])",
          "    samples.parent.mkdir(parents=True, exist_ok=True)",
          "    draft = samples.with_suffix('.draft')",
          `    draft.write_text(${JSON.stringify(samples.map((sample) => `${JSON.stringify(sample)}\n`).join(""))})`,
          "    os.replace(draft, samples)",
          "else:",
          `    runpy.run_path(${JSON.stringify(path.join(source, "handoff_probe.py"))}, run_name='__main__')`,
          "",
        ].join("\n"),
  );
  const measured =
    samples === null
      ? ""
      : 'until ls "$1"/run-logs/handoff-probe-*.jsonl > /dev/null 2>&1; do sleep 0.05; done\n';
  writeFileSync(path.join(scripts, "deploy.sh"), measured + deployScript);
}

function failedPacket(repo, name, { rollbackPassed = false, result = "recovery-failed" } = {}) {
  const packet = path.join(repo, ".ci-output/production", name);
  mkdirSync(path.join(packet, "run-logs"), { recursive: true });
  writeFileSync(
    path.join(packet, "run-logs/deploy-20261213T031702Z.log"),
    `DEPLOY_STOPPED_AT S7_HANDOVER exit=1\nDEPLOY_RESULT {"result":"${result}","stoppedAt":"S7_HANDOVER","exit":1,"log":"x"}\n`,
  );
  writeFileSync(
    path.join(packet, "run-logs/rollback-20261213T032215Z.log"),
    "ROLLBACK_STOPPED REMOTE_PREPARE_FAILED\n",
  );
  if (rollbackPassed)
    writeFileSync(
      path.join(packet, "run-logs/rollback-20261213T041000Z.log"),
      "ROLLBACK_PASSED route=originals-put-back release=/opt/himawari/releases/old\n",
    );
  return packet;
}

function recordingRollback(repo, exit = 0) {
  const seen = `${repo}-rollback.log`;
  directories.push(seen);
  writeFileSync(
    path.join(repo, "scripts/delivery-mode/rollback.sh"),
    `echo "$@" >> ${JSON.stringify(seen)}\nexit ${exit}\n`,
  );
  return seen;
}

function run(repo, environment, input = releasePackage({ tree: treeOf(repo) })) {
  return spawnSync("bash", [path.join(repo, "scripts/delivery-mode/ci-deploy.sh")], {
    encoding: "utf8",
    input,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      HIMAWARI_DEPLOY_PROGRAM: "packet",
      ...environment,
    },
  });
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("[ADR-0447] ci-deploy.sh 用哪种上线做法看实例文件", () => {
  function withProgram(written) {
    const { repo, first, fakeSsh } = workspace();
    mkdirSync(path.join(repo, "scripts/deploy"), { recursive: true });
    writeFileSync(
      path.join(repo, "scripts/deploy/deploy.py"),
      "import sys\nprint('FOLDER_PROGRAM', *sys.argv[1:], len(sys.stdin.buffer.read()))\n",
    );
    const instance = path.join(repo, "scripts/delivery-mode/instances/andy-production.json");
    const settings = JSON.parse(readFileSync(instance, "utf8"));
    writeFileSync(instance, JSON.stringify({ ...settings, ...written }));
    return run(
      repo,
      {
        HIMAWARI_DEPLOY_PROGRAM: "",
        HIMAWARI_PACKET_HOST: "198.51.100.9",
        HIMAWARI_PACKET_SSH: fakeSsh,
        HIMAWARI_DEPLOY_COMMIT: first,
      },
      Buffer.from("package"),
    );
  }

  it("生产现在用一个版本一个文件夹的做法，安装包原样交给它", () => {
    const deployed = withProgram({});
    expect(deployed.stdout).toBe("FOLDER_PROGRAM deploy 7\n");
    expect(deployed.status).toBe(0);
  });

  it("实例文件改回 packet 就走旧做法", () => {
    expect(withProgram({ deployProgram: "packet" }).stdout).toContain("CI_DEPLOY_RUNNING ");
  });

  it("写了不认识的做法就不上线", () => {
    const refused = withProgram({ deployProgram: "other" });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("CI_DEPLOY_REFUSED PROGRAM_UNKNOWN");
  });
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
    const child = run(
      repo,
      {
        HIMAWARI_PACKET_HOST: "198.51.100.9",
        HIMAWARI_PACKET_SSH: fakeSsh,
        HIMAWARI_DEPLOY_COMMIT: first,
      },
      releasePackage({ tree: treeOf(repo, first) }),
    );
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("CI_DEPLOY_SKIPPED already-running");
  });

  it("[I-120] when this commit already runs, it still installs the computers, so a computers step that failed is retried by running the deploy again", () => {
    const { repo, first, fakeSsh } = workspace();
    const child = run(
      repo,
      {
        HIMAWARI_PACKET_HOST: "198.51.100.9",
        HIMAWARI_PACKET_SSH: fakeSsh,
        HIMAWARI_DEPLOY_COMMIT: first,
      },
      releasePackage({ tree: treeOf(repo, first) }),
    );
    const release = `/opt/himawari/releases/2026-11-25-${first.slice(0, 8)}`;
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("CI_DEPLOY_SKIPPED already-running");
    expect(child.stdout).toContain(`CI_DEPLOY_COMPUTERS ${release}`);
    expect(readFileSync(`${repo}-remote.log`, "utf8")).toContain(
      `install-computers.sh' ensure --release '${release}' --images '`,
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

  it("[ADR-0436] hands the package it received to the packet, and keeps no copy of it afterwards", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const seen = `${repo}-package.json`;
    directories.push(seen);
    writeFileSync(
      path.join(repo, "scripts/delivery-mode/make-packet.py"),
      `import pathlib, shutil, sys\nshutil.copy(pathlib.Path(sys.argv[sys.argv.index("--package") + 1]) / "package.json", ${JSON.stringify(seen)})\nsys.exit(1)\n`,
    );
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(JSON.parse(readFileSync(seen, "utf8")).tree).toBe(treeOf(repo, second));
    expect(child.stdout).toContain("RELEASE_PACKAGE_CHECK build passed");
    expect(existsSync(path.join(repo, ".ci-output/production/incoming-package"))).toBe(false);
  });

  it.each([
    ["nothing was sent", () => "", "PACKAGE_MISSING"],
    ["what was sent is not a package", () => "not a package", "PACKAGE_UNREADABLE"],
    [
      "the package holds other content",
      () => releasePackage({ tree: "c".repeat(40) }),
      "PACKAGE_OTHER_CONTENT",
    ],
  ])("[ADR-0436][reverse] deploys nothing, and starts no backup, when %s", (_what, sent, code) => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(
      repo,
      {
        HIMAWARI_PACKET_HOST: "198.51.100.9",
        HIMAWARI_PACKET_SSH: fakeSsh,
        HIMAWARI_DEPLOY_COMMIT: second,
        FAKE_BACKUP_INSTALLED: "0",
      },
      sent(),
    );
    expect(child.stderr).toContain(`RELEASE_PACKAGE_REFUSED ${code}`);
    expect(child.stderr).toContain("CI_DEPLOY_REFUSED PACKAGE_REFUSED");
    expect(child.stdout).not.toContain("CI_DEPLOY_BACKUP_START");
    expect(child.stdout).not.toContain("CI_DEPLOY_PREPARE");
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

  it("[I-261230-rkn0] deploys nothing when too little room is left, clears what earlier attempts left first, and a forced deploy still goes on", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const packets = path.join(repo, ".ci-output/production");
    const material = (name) => {
      const file = path.join(packets, name, "materials/node-modules.tar.gz");
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, "x");
      const twoHoursAgo = Date.now() / 1000 - 7200;
      utimesSync(file, twoHoursAgo, twoHoursAgo);
      return file;
    };
    const failed = material("2026-12-01-first-change-packet-01");
    const kept = [
      material("2026-12-02-second-change-packet-01"),
      material("2026-12-03-third-change-packet-01"),
    ];
    const environment = {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_FREE_BYTES: "9000000000",
    };
    const child = run(repo, environment);
    expect(child.stderr).toContain("CI_DEPLOY_REFUSED ROOM_TOO_SMALL");
    expect(child.stdout).not.toContain("CI_DEPLOY_PREPARE");
    expect(child.status).toBe(11);
    expect(existsSync(failed)).toBe(false);
    expect(kept.map((file) => existsSync(file))).toEqual([true, true]);
    const forced = run(repo, { ...environment, HIMAWARI_DEPLOY_FORCE: "1" });
    expect(forced.stdout).toContain("CI_DEPLOY_PREPARE");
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
      "CI_DEPLOY_WRITEBACK\n",
      "CI_DEPLOY_BACKUP_START\n",
      "CI_DEPLOY_PREPARE",
    ].map((line) => output.indexOf(line));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    const log = readFileSync(`${repo}-remote.log`, "utf8");
    expect(log).toContain(
      "printf 'vm.dirty_background_bytes = %s\\nvm.dirty_bytes = %s\\n' '4194304' '16777216' > /etc/sysctl.d/60-himawari-writeback.conf && /usr/sbin/sysctl -q -p /etc/sysctl.d/60-himawari-writeback.conf",
    );
    expect(log).toMatch(
      /systemctl set-property user-\$\{uid\}\.slice IOReadBandwidthMax= IOWriteBandwidthMax= CPUWeight=20/,
    );
    expect(log).not.toMatch(/BandwidthMax='/);
    expect(log).not.toContain("vm.dirty_ratio");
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

  it("每次上线都把到期清空账号的程序一起更新，更新不了就不上线", () => {
    const { repo, fakeSsh } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const settings = {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
    };
    expect(run(repo, settings).stdout).toContain("CI_DEPLOY_PREPARE");
    expect(readFileSync(`${repo}-remote.log`, "utf8")).toContain(
      `bash '${repo}/scripts/operations/account/install-account-erase.sh' install --instance '${repo}/scripts/delivery-mode/instances/andy-production.json'`,
    );
    const failed = run(repo, { ...settings, FAKE_ACCOUNT_ERASE_EXIT: "2" });
    expect(failed.status).toBe(3);
    expect(failed.stderr).toContain("CI_DEPLOY_REFUSED ACCOUNT_ERASE_REFRESH_FAILED");
    expect(failed.stdout).not.toContain("CI_DEPLOY_PREPARE");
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
      `#!/bin/bash\necho "$@" >> ${log}\ncat > /dev/null\ncase "$*" in *"df --output=avail"*) echo 60000000000; exit 0 ;; esac\necho /opt/himawari/releases/2026-11-25-${first.slice(0, 8)}\n`,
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
  });

  it("[I-120] gives the service account the configuration directory so S7 can write config.json.next beside config.json", () => {
    const { repo, first } = workspace();
    const second = commitFile(repo, "src/app.ts", "changed");
    const log = `${repo}-ssh-calls.log`;
    directories.push(log);
    const recorder = `${repo}-fake-ssh.sh`;
    writeFileSync(
      recorder,
      `#!/bin/bash\necho "$@" >> ${log}\ncat > /dev/null\ncase "$*" in *"df --output=avail"*) echo 60000000000; exit 0 ;; esac\necho /opt/himawari/releases/2026-11-25-${first.slice(0, 8)}\n`,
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

  it("pins the next boot before building the packet", () => {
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
    expect(program).toContain("ensure_boot_pinned()");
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
    deployMeasuredBy(scripts, "exit 0\n", UNNOTICED_SWITCH);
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
        '  *"df --output=avail"*) [ -n "$FAKE_FREE_BYTES" ] || FAKE_FREE_BYTES=60000000000; echo "$FAKE_FREE_BYTES" ;;',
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
      "install-computers.sh' ensure --release '/opt/himawari/releases/2026-11-29-first' --images '",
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

  function packetDeploy(deployScript, extra = {}, samples = UNNOTICED_SWITCH, browser = {}) {
    const { walks = [], goBack = 0, unchanged = false } = browser;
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
    deployMeasuredBy(scripts, deployScript(log), samples);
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
        '  *"df --output=avail"*) [ -n "$FAKE_FREE_BYTES" ] || FAKE_FREE_BYTES=60000000000; echo "$FAKE_FREE_BYTES" ;;',
        '  *"grep -o -m1 -E"*) echo /opt/himawari/releases/2026-11-29-first ;;',
        `  "/usr/bin/python3 -I - '/etc/himawari/config.json'") exit "\${FAKE_PUBLIC_ORIGIN_EXIT:-0}" ;;`,
        `  *"install-computers.sh' ensure"*) echo "${unchanged ? "COMPUTERS_BROWSER_UNCHANGED image=sha256:same" : "COMPUTERS_STEP image"}" ;;`,
        `  *"install-computers.sh' go-back"*) exit ${goBack} ;;`,
        `  *"/browser-walk.sh'"*) walks=(${walks.join(" ")}); exit "\${walks[$(($(grep -c "/browser-walk.sh'" ${log}) - 1))]:-0}" ;;`,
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

  function browserSteps(lines) {
    return lines
      .map((line) =>
        /(browser-walk)\.sh' ?(\S*)|install-computers\.sh' (ensure|go-back)/u.exec(line),
      )
      .filter(Boolean)
      .map(([, walk, option, step]) => step ?? `${walk}${option}`);
  }
  const walked = (walks, goBack) =>
    packetDeploy(() => "exit 0\n", {}, undefined, { walks, goBack });

  it("[ADR-0392] walks the browser once the release serves, and a site that never passed does not undo the deploy", () => {
    const fine = walked([0]);
    expect(fine.child.status, fine.child.stderr).toBe(0);
    expect(browserSteps(fine.lines)).toEqual(["ensure", "browser-walk"]);
    const partly = walked([1]);
    expect(partly.child.status, partly.child.stderr).toBe(0);
    expect(partly.child.stderr).toContain("CI_DEPLOY_BROWSER_SITES_FAILED");
    expect(browserSteps(partly.lines)).toEqual(["ensure", "browser-walk"]);
  });

  it("[ADR-0392] puts back only the browser that ran before when the new one does worse, and fails so no later deploy follows by itself", () => {
    const { child, lines } = walked([3, 0, 3]);
    expect(child.status).toBe(10);
    expect(child.stderr).toContain("CI_DEPLOY_REFUSED BROWSER_WENT_BACK");
    expect(browserSteps(lines)).toEqual([
      "ensure",
      "browser-walk",
      "go-back",
      "browser-walk--same-questions",
      "ensure",
      "browser-walk--same-questions",
      "go-back",
    ]);
    expect(lines.some((line) => /rollback/u.test(line))).toBe(false);
  });

  it.each([[[3, 0, 0]], [[3, 1, 1]]])(
    "[I-261224-hvke] a changed browser that opens the same sites when asked again after the one before keeps running: %j",
    (walks) => {
      const { child, lines } = walked(walks);
      expect(child.status, child.stderr).toBe(0);
      expect(child.stderr).toContain("CI_DEPLOY_BROWSER_SITE_RECOVERED");
      expect(browserSteps(lines)).toEqual([
        "ensure",
        "browser-walk",
        "go-back",
        "browser-walk--same-questions",
        "ensure",
        "browser-walk--same-questions",
      ]);
    },
  );

  it("[I-261224-hvke][reverse] a changed browser whose second walk stops goes back and fails the deploy", () => {
    const { child, lines } = walked([3, 0, 70]);
    expect(child.status).toBe(10);
    expect(child.stderr).toContain("CI_DEPLOY_REFUSED BROWSER_WENT_BACK");
    expect(browserSteps(lines).at(-1)).toBe("go-back");
  });

  it("[ADR-0392][reverse] keeps the new browser when the one before is no better, and still fails", () => {
    const noBetter = walked([3, 3]);
    expect(noBetter.child.status).toBe(10);
    expect(noBetter.child.stderr).toContain("CI_DEPLOY_REFUSED BROWSER_BROKEN");
    expect(browserSteps(noBetter.lines).slice(-2)).toEqual([
      "browser-walk--same-questions",
      "ensure",
    ]);
  });

  it("[ADR-0392][reverse] keeps the new browser when the one before is gone, and still fails", () => {
    const gone = walked([3], 5);
    expect(gone.child.status).toBe(10);
    expect(browserSteps(gone.lines).at(-1)).toBe("go-back");
  });

  it("[ADR-0392][reverse] fails when the walk itself stops, and leaves the browser alone", () => {
    const unchecked = walked([70]);
    expect(unchecked.child.status).toBe(10);
    expect(unchecked.child.stderr).toContain("CI_DEPLOY_REFUSED BROWSER_NOT_CHECKED");
    expect(browserSteps(unchecked.lines)).toEqual(["ensure", "browser-walk"]);
  });

  it("[I-261224-hvke] a site that does not open is not blamed on a browser this release did not change", () => {
    const again = (walks) =>
      packetDeploy(() => "exit 0\n", {}, undefined, { walks, unchanged: true });
    const passing = again([3, 0]);
    expect(passing.child.status, passing.child.stderr).toBe(0);
    expect(passing.child.stderr).toContain("CI_DEPLOY_BROWSER_UNCHANGED");
    expect(browserSteps(passing.lines)).toEqual([
      "ensure",
      "browser-walk",
      "browser-walk--same-questions",
    ]);
  });

  it("[I-261224-hvke][reverse] an unchanged browser that does worse twice, or whose walk stops, still fails the deploy", () => {
    const again = (walks) =>
      packetDeploy(() => "exit 0\n", {}, undefined, { walks, unchanged: true });
    for (const walks of [
      [3, 3],
      [3, 70],
    ]) {
      const { child, lines } = again(walks);
      expect(child.status).toBe(10);
      expect(child.stderr).toContain("CI_DEPLOY_REFUSED BROWSER_BROKEN");
      expect(browserSteps(lines)).not.toContain("go-back");
    }
  });

  it("[I-261129-45rf] a deploy the app would notice, or one the probe could not measure, is a failed deploy even though the new release runs", () => {
    const refused = { kind: "request", start: 0.5, end: 0.6, ok: false };
    for (const samples of [[...UNNOTICED_SWITCH, refused], null]) {
      const { child } = packetDeploy(() => "exit 0\n", {}, samples);
      expect(child.stdout).toContain("CI_DEPLOY_READY");
      expect(child.status).toBe(9);
      expect(child.stderr).toContain("CI_DEPLOY_REFUSED HANDOFF_GAP_OVER");
    }
  });

  it("[I-261230-rkn0] a deploy that leaves too little room for a project computer goes through and says so, and one with room says nothing is short", () => {
    const low = packetDeploy(() => "exit 0\n", { FAKE_FREE_BYTES: "20000000000" }).child;
    expect(low.status).toBe(0);
    expect(low.stderr).toMatch(/^CI_DEPLOY_ROOM_LOW free=20000000000 wanted=25769803776/mu);
    const enough = packetDeploy(() => "exit 0\n").child;
    expect(enough.status).toBe(0);
    expect(enough.stderr).not.toContain("CI_DEPLOY_ROOM_LOW");
    expect(enough.stdout).toContain("CI_DEPLOY_ROOM_ENOUGH");
  });

  it("[I-261129-45rf] does not start a deploy it could not measure", () => {
    const { child, lines } = packetDeploy((log) => `echo DEPLOY_SH_RAN >> '${log}'\nexit 0\n`, {
      FAKE_PUBLIC_ORIGIN_EXIT: "1",
    });
    expect(child.status).toBe(3);
    expect(child.stderr).toContain("CI_DEPLOY_REFUSED HANDOFF_PROBE_NOT_STARTED");
    expect(lines).not.toContain("DEPLOY_SH_RAN");
  });

  it("[I-120] a deploy that fails and rolls back starts the computers again on the release that runs afterwards", () => {
    const { child, lines } = packetDeploy((log) => `echo DEPLOY_SH_RAN >> '${log}'\nexit 1\n`);
    expect(child.status).toBe(4);
    expect(child.stderr).toContain("CI_DEPLOY_FAILED exit=1");
    expect(child.stderr).not.toContain("CI_DEPLOY_COMPUTERS_NOT_RESTARTED");
    const deploy = lines.indexOf("DEPLOY_SH_RAN");
    const ensure = lines.findIndex((line) =>
      line.includes(
        "install-computers.sh' ensure --release '/opt/himawari/releases/2026-11-29-first' --images '",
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

describe("ci-deploy.sh 上线期间不让备份碰库、把没做完的退回做完（I-261213-2367）", () => {
  it("12:22 那次：上线前停掉每小时备份和恢复演练的定时器，先停再拍上线前备份，结束（哪怕失败）再恢复", () => {
    const { repo, fakeSsh } = workspace();
    writeFileSync(
      path.join(repo, "scripts/delivery-mode/make-packet.py"),
      "import sys\nsys.exit(3)\n",
    );
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_BACKUP_INSTALLED: "0",
    });
    expect(child.status).toBe(3);
    const log = readFileSync(`${repo}-remote.log`, "utf8");
    const refresh = log.indexOf("install-backup.sh' refresh");
    const pause = log.indexOf(
      "/usr/bin/systemctl stop himawari-backup.timer himawari-backup-drill.timer",
    );
    const backup = log.indexOf(
      "python3 -I /usr/local/sbin/himawari-backup run --reason pre-deploy",
    );
    const resume = log.indexOf(
      "/usr/bin/systemctl start himawari-backup.timer himawari-backup-drill.timer",
    );
    expect(refresh, log).toBeGreaterThan(-1);
    expect(pause, log).toBeGreaterThan(refresh);
    expect(backup).toBeGreaterThan(pause);
    expect(resume).toBeGreaterThan(backup);
    expect(child.stdout).toContain(
      "CI_DEPLOY_BACKUP_TIMERS_RESUMED himawari-backup.timer himawari-backup-drill.timer",
    );
  });

  it("定时器停不下来就不上线", () => {
    const { repo, fakeSsh } = workspace();
    const wrapped = `${repo}-pause-fails.sh`;
    directories.push(wrapped);
    writeFileSync(
      wrapped,
      `#!/bin/bash\nfor command; do :; done\ncase "$command" in *"systemctl stop himawari-backup.timer"*) exit 1 ;; esac\nexec ${fakeSsh} "$@"\n`,
    );
    chmodSync(wrapped, 0o755);
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: wrapped,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_BACKUP_INSTALLED: "0",
    });
    expect(child.status).toBe(6);
    expect(child.stderr).toContain("BACKUP_TIMERS_NOT_PAUSED");
    expect(readFileSync(`${repo}-remote.log`, "utf8")).not.toContain(
      "python3 -I /usr/local/sbin/himawari-backup run --reason pre-deploy",
    );
  });

  it("上一次上线的退回没做完、服务也没起来：先把退回做完，再清理和出包", () => {
    const { repo, fakeSsh } = workspace();
    const seen = recordingRollback(repo);
    const packet = failedPacket(repo, "2026-12-13-c2df0e781f895-change-packet-01");
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_SERVICE_STATE: "activating",
    });
    expect(readFileSync(seen, "utf8")).toBe(`${packet}\n`);
    const finish = child.stdout.indexOf(`CI_DEPLOY_FINISH_ROLLBACK ${packet}`);
    expect(finish).toBeGreaterThan(-1);
    expect(child.stdout).toContain(`CI_DEPLOY_ROLLBACK_FINISHED ${packet}`);
    expect(finish).toBeLessThan(child.stdout.indexOf("CI_DEPLOY_PREPARE"));
  });

  it("再跑一次退回也失败，就停下不出包，说明生产还没起来", () => {
    const { repo, fakeSsh } = workspace();
    recordingRollback(repo, 1);
    failedPacket(repo, "2026-12-13-c2df0e781f895-change-packet-01");
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
      FAKE_SERVICE_STATE: "activating",
    });
    expect(child.status).toBe(4);
    expect(child.stderr).toContain("ROLLBACK_NOT_FINISHED");
    expect(child.stdout).not.toContain("CI_DEPLOY_PREPARE");
  });

  it("REVERSE: 退回已经做完、服务在跑、或上次上线没走到退回失败，都不再退回", () => {
    for (const [options, state] of [
      [{ rollbackPassed: true }, "activating"],
      [{}, "active"],
      [{ result: "rolled-back" }, "activating"],
    ]) {
      const { repo, fakeSsh } = workspace();
      const seen = recordingRollback(repo);
      failedPacket(repo, "2026-12-13-c2df0e781f895-change-packet-01", options);
      const second = commitFile(repo, "src/app.ts", "changed");
      const child = run(repo, {
        HIMAWARI_PACKET_HOST: "198.51.100.9",
        HIMAWARI_PACKET_SSH: fakeSsh,
        HIMAWARI_DEPLOY_COMMIT: second,
        FAKE_SERVICE_STATE: state,
      });
      expect(existsSync(seen)).toBe(false);
      expect(child.stdout).not.toContain("CI_DEPLOY_FINISH_ROLLBACK");
      expect(child.stdout).toContain("CI_DEPLOY_PREPARE");
    }
  });

  it("上一次上线认最后修改的那个包，不按名字排序（c2df… 比 cfb9… 新，名字却排在前面）", () => {
    const { repo, fakeSsh } = workspace();
    const older = failedPacket(repo, "2026-12-13-cfb9fc1ff59b0-change-packet-01", {
      result: "deployed",
    });
    const newer = failedPacket(repo, "2026-12-13-c2df0e781f895-change-packet-01");
    const past = new Date("2026-12-13T02:05:30Z");
    utimesSync(older, past, past);
    const second = commitFile(repo, "src/app.ts", "changed");
    const child = run(repo, {
      HIMAWARI_PACKET_HOST: "198.51.100.9",
      HIMAWARI_PACKET_SSH: fakeSsh,
      HIMAWARI_DEPLOY_COMMIT: second,
    });
    expect(child.stdout).toContain(`CI_DEPLOY_LAST_FAILURE_REPORT ${newer}`);
  });
});
