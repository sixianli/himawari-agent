import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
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

const entry = path.resolve(
  import.meta.dirname,
  "../../scripts/install/deploy-entry/himawari-deploy-entry",
);
const shim = path.resolve(import.meta.dirname, "../../scripts/install/deploy-entry/shim");
const directories = [];

function temporary() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "deploy-entry-"));
  directories.push(directory);
  return directory;
}

function git(repo, ...args) {
  const child = spawnSync(
    "git",
    ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { encoding: "utf8" },
  );
  expect(child.status).toBe(0);
  return child.stdout.trim();
}

function source({ builderLock } = {}) {
  const repo = temporary();
  git(repo, "init", "-q", "-b", "main");
  mkdirSync(path.join(repo, "scripts/delivery-mode"), { recursive: true });
  writeFileSync(
    path.join(repo, "scripts/delivery-mode/ci-deploy.sh"),
    '#!/bin/bash\necho "STUB commit=$HIMAWARI_DEPLOY_COMMIT since=$HIMAWARI_DEPLOY_SINCE force=$HIMAWARI_DEPLOY_FORCE host=$HIMAWARI_PACKET_HOST skipShadow=$HIMAWARI_DEPLOY_SKIP_SHADOW rehearseOnly=$HIMAWARI_DEPLOY_REHEARSE_ONLY path=$PATH"\n',
  );
  mkdirSync(path.join(repo, "scripts/delivery-mode/hermes"), { recursive: true });
  writeFileSync(
    path.join(repo, "scripts/delivery-mode/hermes/install-dependencies-if-changed.sh"),
    '#!/bin/bash\nmkdir "$3" || exit 5\n[[ -f node_modules/kept ]] && echo "dependencies=kept"\nmkdir -p node_modules .ci-output && touch node_modules/kept .ci-output/marker\necho "dependencies=stub evidence=$3"\n',
  );
  if (builderLock)
    writeFileSync(
      path.join(repo, "scripts/delivery-mode/hermes/builder-arm64.json"),
      JSON.stringify({ lockFile: builderLock }),
    );
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main");
  const main = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "-b", "side");
  writeFileSync(path.join(repo, "side.txt"), "side");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "side");
  const side = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "main");
  return { repo, main, side };
}

function fakeTools() {
  const tools = temporary();
  mkdirSync(path.join(tools, "bin"));
  symlinkSync(process.execPath, path.join(tools, "bin/node"));
  return tools;
}

function runEntry(request, repo, tools = fakeTools(), base = temporary(), extra = {}) {
  return spawnSync("bash", [entry], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      SSH_ORIGINAL_COMMAND: request,
      HIMAWARI_DEPLOY_BASE: base,
      HIMAWARI_DEPLOY_REPO_URL: repo,
      HIMAWARI_DEPLOY_TOOLS: tools,
      ...extra,
    },
  });
}

function runEntryReleasingAfterWait(request, repo, base, holder, extra) {
  const child = spawn("bash", [entry], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      SSH_ORIGINAL_COMMAND: request,
      HIMAWARI_DEPLOY_BASE: base,
      HIMAWARI_DEPLOY_REPO_URL: repo,
      HIMAWARI_DEPLOY_TOOLS: fakeTools(),
      ...extra,
    },
  });
  let stdout = "";
  let stderr = "";
  let released = false;
  child.stdout.setEncoding("utf8").on("data", (text) => {
    stdout += text;
    if (released || !stdout.includes("DEPLOY_ENTRY_WAITING")) return;
    released = true;
    process.kill(holder, "SIGKILL");
  });
  child.stderr.setEncoding("utf8").on("data", (text) => {
    stderr += text;
  });
  return new Promise((resolve) => {
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function holdLock(base, { detached, lock = path.join(base, "deploy.lock") }) {
  const ready = path.join(base, "holder.ready");
  const pidFile = path.join(base, "holder.pid");
  const script = `exec 9> ${JSON.stringify(lock)}; flock -n 9 || exit 3; echo $$ > ${JSON.stringify(pidFile)}; touch ${JSON.stringify(ready)}; exec sleep 60`;
  const child = detached
    ? spawn("setsid", ["-f", "bash", "-c", script], { stdio: "ignore" })
    : spawn("bash", ["-c", script], { stdio: "ignore" });
  const until = Date.now() + 10000;
  while (Date.now() < until) {
    try {
      readFileSync(ready);
      break;
    } catch {
      spawnSync("sleep", ["0.1"]);
    }
  }
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  directories.push({
    kill: () => {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    },
  });
  return { child, pid };
}

function openManyFiles({ processes, filesEach }) {
  const ready = path.join(temporary(), "ready");
  const script = [
    "import os, sys, time",
    "files = [os.open('/dev/null', os.O_RDONLY) for _ in range(int(sys.argv[2]))]",
    "for _ in range(int(sys.argv[1]) - 1):",
    "    if os.fork() == 0:",
    "        break",
    "else:",
    "    open(sys.argv[3], 'w').close()",
    "time.sleep(120)",
  ].join("\n");
  const child = spawn(
    "python3",
    ["-I", "-c", script, String(processes), String(filesEach), ready],
    { stdio: "ignore", detached: true },
  );
  directories.push({
    kill: () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    },
  });
  const until = Date.now() + 10000;
  while (Date.now() < until && !existsSync(ready)) spawnSync("sleep", ["0.1"]);
  expect(existsSync(ready)).toBe(true);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    const state = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.[0];
    return state !== "Z";
  } catch {
    return false;
  }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    if (typeof directory === "string") rmSync(directory, { recursive: true, force: true });
    else directory.kill();
  }
});

describe("himawari-deploy-entry", () => {
  it("accepts only the one deploy request shape", () => {
    const { repo, main } = source();
    for (const request of [
      "",
      "ls",
      `deploy ${main}; id - 0`,
      `deploy ${main} - 2`,
      `deploy ${main.toUpperCase()} - 0`,
      `deploy ${main} - 0 skip-shadow`,
      `rehearse ${main} boot`,
      `rehearse ${main} full`,
    ]) {
      const child = runEntry(request, repo);
      expect(child.status).toBe(64);
      expect(child.stderr).toContain("REQUEST_INVALID");
    }
  });

  it("runs the production ops script from main without touching the deploy checkout", () => {
    const { repo } = source();
    mkdirSync(path.join(repo, "scripts/operations"), { recursive: true });
    writeFileSync(
      path.join(repo, "scripts/operations/production-ops.sh"),
      '#!/bin/bash\necho "OPS_STUB action=$1 key=$(head -c 4 "$HIMAWARI_OPS_PUBLIC_KEY") lock=$HIMAWARI_OPS_LOCK"\n',
    );
    writeFileSync(path.join(repo, "scripts/operations/production-ops.pub.pem"), "KEY!");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "ops");
    const base = temporary();
    const child = runEntry("ops diagnose", repo, fakeTools(), base);
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("OPS_STUB action=diagnose key=KEY!");
    expect(child.stdout).toContain(`lock=${path.join(base, "deploy.lock")}`);
    expect(spawnSync("test", ["-e", path.join(base, "checkout")]).status).not.toBe(0);
    const passed = runEntry("ops senses", repo, fakeTools(), base);
    expect(passed.stdout).toContain("OPS_STUB action=senses");
    for (const request of ["ops", "ops Stop", "ops diagnose; id", "ops restart now", "ops ../x"]) {
      const refused = runEntry(request, repo);
      expect(refused.status).toBe(64);
      expect(refused.stderr).toContain("REQUEST_INVALID");
    }
  });

  it("refuses a commit that exists in the repository but is not on main", () => {
    const { repo, side } = source();
    const child = runEntry(`deploy ${side} - 0`, repo);
    expect(child.status).toBe(65);
    expect(child.stderr).toContain("COMMIT_NOT_ON_MAIN");
  });

  it("deploys the same commit again after an earlier attempt and keeps installed dependencies", () => {
    const { repo, main } = source();
    const tools = fakeTools();
    const base = temporary();
    const first = runEntry(`deploy ${main} - 1`, repo, tools, base);
    expect(first.status).toBe(0);
    expect(first.stdout).not.toContain("dependencies=kept");
    const second = runEntry(`deploy ${main} - 1`, repo, tools, base);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain("dependencies=kept");
    const evidence = (output) => output.match(/evidence=(\S+)/)[1];
    expect(evidence(second.stdout)).not.toBe(evidence(first.stdout));
  });

  it("stops before building when the build account has no node tools", () => {
    const { repo, main } = source();
    const child = runEntry(`deploy ${main} - 0`, repo, path.join(temporary(), "none"));
    expect(child.status).toBe(70);
    expect(child.stderr).toContain("TOOLS_MISSING");
  });

  it("[I-120] refuses once its wait runs out while the holder of the lock is still in a connected session", () => {
    const { repo, main } = source();
    const base = temporary();
    const { pid } = holdLock(base, { detached: false });
    const child = runEntry(`deploy ${main} - 1`, repo, fakeTools(), base, {
      HIMAWARI_DEPLOY_SESSION_COMMAND: "node",
      HIMAWARI_DEPLOY_LOCK_WAIT_SECONDS: "2",
      HIMAWARI_DEPLOY_LOCK_POLL_SECONDS: "1",
    });
    expect(child.status).toBe(75);
    expect(child.stdout).toContain(`DEPLOY_ENTRY_WAITING pid=${pid}`);
    expect(child.stderr).toContain(`ALREADY_RUNNING`);
    expect(child.stderr).toContain(`pid ${pid} is still in a connected session`);
    expect(alive(pid)).toBe(true);
  });

  it("[I-261210-n3jw] waits for an ops action that holds the lock in a connected session and deploys after it", async () => {
    const { repo, main } = source();
    const base = temporary();
    const { pid } = holdLock(base, { detached: false });
    const child = await runEntryReleasingAfterWait(`deploy ${main} - 1`, repo, base, pid, {
      HIMAWARI_DEPLOY_SESSION_COMMAND: "node",
      HIMAWARI_DEPLOY_LOCK_POLL_SECONDS: "1",
    });
    expect(child.stdout).toContain(`DEPLOY_ENTRY_WAITING pid=${pid}`);
    expect(child.stderr).not.toContain("ALREADY_RUNNING");
    expect(child.stdout).not.toContain("DEPLOY_ENTRY_ORPHAN_CLEARED");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(`STUB commit=${main}`);
  });

  it("[I-120] stops what a cut-off deploy left holding the lock and goes on", () => {
    const { repo, main } = source();
    const base = temporary();
    const { pid } = holdLock(base, { detached: true });
    const child = runEntry(`deploy ${main} - 1`, repo, fakeTools(), base, {
      HIMAWARI_DEPLOY_SESSION_COMMAND: "node",
      HIMAWARI_DEPLOY_LOCK_POLL_SECONDS: "1",
    });
    expect(child.stdout).toMatch(new RegExp(`DEPLOY_ENTRY_ORPHAN_SUSPECTED pids=${pid} ?:`));
    expect(child.stdout).toMatch(new RegExp(`DEPLOY_ENTRY_ORPHAN_CLEARED pids=${pid} ?:`));
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(`STUB commit=${main}`);
    expect(alive(pid)).toBe(false);
  });

  it("[I-261211-n0b3] counts only other processes as holders of the lock, not the entry's own short-lived scanners", () => {
    const { repo, main } = source();
    const base = temporary();
    const { pid } = holdLock(base, { detached: true });
    const child = runEntry(`deploy ${main} - 1`, repo, fakeTools(), base, {
      HIMAWARI_DEPLOY_SESSION_COMMAND: "node",
      HIMAWARI_DEPLOY_LOCK_POLL_SECONDS: "1",
    });
    const named = [...child.stdout.matchAll(/DEPLOY_ENTRY_ORPHAN_\w+ pids=([\d ]*):/g)].map(
      (match) => match[1].trim(),
    );
    expect(named.length).toBeGreaterThan(0);
    expect(new Set(named)).toEqual(new Set([String(pid)]));
  });

  it("[I-120] stops a packet builder a cut-off deploy left holding the builder lock and goes on", () => {
    const holderBase = temporary();
    const builderLock = path.join(holderBase, "builder.lock");
    const { repo, main } = source({ builderLock });
    const { pid } = holdLock(holderBase, { detached: true, lock: builderLock });
    const child = runEntry(`deploy ${main} - 1`, repo);
    expect(child.stdout).toContain(`DEPLOY_ENTRY_BUILDER_ORPHAN_CLEARED pids=${pid}`);
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(`STUB commit=${main}`);
    expect(alive(pid)).toBe(false);
  });

  it("leaves a free builder lock alone", () => {
    const builderLock = path.join(temporary(), "builder.lock");
    writeFileSync(builderLock, "");
    const { repo, main } = source({ builderLock });
    const child = runEntry(`deploy ${main} - 1`, repo);
    expect(child.status).toBe(0);
    expect(child.stdout).not.toContain("BUILDER_ORPHAN_CLEARED");
  });

  it("[I-261222-zgib] goes on within seconds while other programs keep tens of thousands of files open", () => {
    const holderBase = temporary();
    const builderLock = path.join(holderBase, "builder.lock");
    const { repo, main } = source({ builderLock });
    openManyFiles({ processes: 60, filesEach: 500 });
    const { pid } = holdLock(holderBase, { detached: true, lock: builderLock });
    const started = Date.now();
    const child = runEntry(`deploy ${main} - 1`, repo);
    expect(Date.now() - started).toBeLessThan(15000);
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(`DEPLOY_ENTRY_BUILDER_ORPHAN_CLEARED pids=${pid}`);
    expect(child.stdout).toContain(`STUB commit=${main}`);
  });

  it("[I-261222-zgib] says when it has fetched main and when the commit is checked out", () => {
    const { repo, main } = source();
    const child = runEntry(`deploy ${main} - 1`, repo);
    expect(child.stdout).toMatch(
      new RegExp(
        `DEPLOY_ENTRY_FETCHED main=${main}\\nDEPLOY_ENTRY_CHECKED_OUT ${main}\\n[^]*STUB commit=${main}`,
      ),
    );
  });

  it("[I-120] hands ci-deploy.sh no shadow or rehearsal switches", () => {
    const { repo, main } = source();
    const child = runEntry(`deploy ${main} - 0`, repo);
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      `STUB commit=${main} since= force=0 host=127.0.0.1 skipShadow= rehearseOnly= path=`,
    );
  });

  it("checks out a main commit and runs its own ci-deploy.sh against the local machine", () => {
    const { repo, main } = source();
    const child = runEntry(`deploy ${main} - 1`, repo);
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(`STUB commit=${main} since= force=1 host=127.0.0.1`);
    expect(child.stdout).toContain(shim);
  });
});

describe("local ssh and scp shims", () => {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };

  it("runs the remote command locally and passes standard input through", () => {
    const child = spawnSync(
      path.join(shim, "ssh"),
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "root@127.0.0.1", "cat && echo done"],
      { input: "hello\n", encoding: "utf8", env },
    );
    expect(child.stdout).toBe("hello\ndone\n");
  });

  it("copies a file to the destination path", () => {
    const directory = temporary();
    const from = path.join(directory, "from.txt");
    const to = path.join(directory, "to file.txt");
    writeFileSync(from, "payload");
    const child = spawnSync(
      path.join(shim, "scp"),
      ["-q", "-o", "BatchMode=yes", from, `root@127.0.0.1:${to}`],
      { encoding: "utf8", env },
    );
    expect(child.status).toBe(0);
    expect(readFileSync(to, "utf8")).toBe("payload");
    chmodSync(from, 0o600);
  });

  it("refuses an account name that is not a plain login", () => {
    const child = spawnSync(path.join(shim, "ssh"), ["a;b@127.0.0.1", "id"], {
      encoding: "utf8",
      env,
    });
    expect(child.status).toBe(255);
  });
});
