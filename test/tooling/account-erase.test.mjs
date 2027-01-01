import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  RETIRED_MAIL_ADDRESSES_FILE,
  retiredMailAddresses,
  retireMailAddresses,
} from "../../apps/agent-service/src/retired-mail-addresses.ts";
import { ownPort } from "../../packages/runtime-sandbox/test/own-port.ts";

const repository = path.resolve(import.meta.dirname, "../..");
const accountDirectory = path.join(repository, "scripts/operations/account");
const eraser = path.join(accountDirectory, "himawari-account-erase.py");
const installer = path.join(accountDirectory, "install-account-erase.sh");
const backupTool = path.join(repository, "scripts/operations/backup/himawari-backup.py");
const shipped = JSON.parse(readFileSync(path.join(accountDirectory, "settings.json"), "utf8"));
const SECRET_WORD = "翡翠渡口的体检报告";
const DAY = 24 * 60 * 60 * 1000;
const directories = [];
const servers = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.kill("SIGKILL");
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function executable(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  chmodSync(file, 0o755);
}

function put(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function everyFile(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

function filesWithTheSecretWord(root) {
  return everyFile(root).filter(
    (file) => file.includes(SECRET_WORD) || readFileSync(file).includes(SECRET_WORD),
  );
}

const fakeSystemctl = (state) => `#!/usr/bin/python3
import json, os, sys
arguments = sys.argv[1:]
with open(${JSON.stringify(`${state}.log`)}, "a") as handle:
    handle.write(json.dumps(arguments) + "\\n")
running = json.load(open(${JSON.stringify(state)}))
if arguments[0] == "is-active":
    print("active" if arguments[1] in running else "inactive")
    sys.exit(0 if arguments[1] in running else 3)
if arguments[0] == "stop":
    running = [unit for unit in running if unit != arguments[1]]
if arguments[0] == "start":
    running.append(arguments[1])
json.dump(running, open(${JSON.stringify(state)}, "w"))
`;

const fakeDocker = (containers) => `#!/usr/bin/python3
import os, sys
arguments = sys.argv[1:]
listed = ${JSON.stringify(containers)}
if arguments[0] == "ps":
    assert "label=io.himawari.computer" in arguments
    print(open(listed).read() if os.path.exists(listed) else "")
    sys.exit(0)
if arguments[0] == "rm":
    if os.path.exists(listed + ".refuses"):
        print("container is wedged", file=sys.stderr)
        sys.exit(1)
    os.unlink(listed)
    sys.exit(0)
sys.exit(97)
`;

const fakeRclone = (bucket) => `#!/usr/bin/python3
import os, shutil, sys
arguments = sys.argv[1:]
directory = os.path.join(${JSON.stringify(bucket)}, arguments[-1].split(":", 1)[1])
if not os.path.isdir(directory):
    print("directory not found", file=sys.stderr)
    sys.exit(3)
if arguments[0] == "lsf":
    for parent, _, files in os.walk(directory):
        for name in files:
            print(os.path.relpath(os.path.join(parent, name), directory))
    sys.exit(0)
if arguments[0] == "purge":
    if os.path.exists(${JSON.stringify(`${bucket}.unreachable`)}):
        print("connection reset", file=sys.stderr)
        sys.exit(1)
    shutil.rmtree(directory)
    sys.exit(0)
sys.exit(97)
`;

const fakeHimawari = (root) => `#!/usr/bin/python3
import json, os, sys
arguments = sys.argv[1:]
with open(${JSON.stringify(`${root}/himawari.log`)}, "a") as handle:
    handle.write(json.dumps(arguments) + "\\n")
if arguments[0] == "init":
    state = json.load(open(arguments[2]))["stateRoot"]
    os.mkdir(state, 0o700)
    refusal = ${JSON.stringify(`${root}/init-refuses`)}
    if os.path.exists(refusal):
        os.unlink(refusal)
        print("INITIALIZATION_FAILED", file=sys.stderr)
        sys.exit(1)
    os.mkdir(state + "/data", 0o700)
    open(state + "/data/product.sqlite", "w").write("fresh")
    open(state + "/authority.json", "w").write("{}")
`;

async function machine({ closing, progress, ready = true } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "account-erase-"));
  directories.push(root);
  const dataRoot = path.join(root, "var/lib/himawari");
  const stateRoot = path.join(dataRoot, "state");
  const at = (...parts) => path.join(root, ...parts);
  const port = await ownPort();
  if (ready) {
    put(at("web/health/ready"), "{}");
    const server = spawn(
      "/usr/bin/python3",
      ["-I", "-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", at("web")],
      { stdio: "ignore" },
    );
    servers.push(server);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const answered = await fetch(`http://127.0.0.1:${port}/health/ready`).catch(() => undefined);
      if (answered?.ok) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  const release = at("opt/himawari/releases/2026-12-22-abc1234");
  executable(path.join(release, "bin/himawari"), fakeHimawari(root));
  put(
    at("unit.service"),
    `[Service]\nEnvironment=PATH=/usr/bin:/bin\nExecStart=node --prefix ${release}\n`,
  );
  const config = {
    stateRoot,
    ownerId: "owner:a",
    agentId: "agent:a",
    publicOrigin: "https://himawari.example",
    http: { listenHost: "127.0.0.1", listenPort: port },
    runPolicy: { coding: { grantId: "directory:workspace", hostId: "host:a" } },
    secretReferences: [
      { ref: "model-key", version: "v1", purpose: "model-provider" },
      { ref: "payload-key", version: "v1", purpose: "payload-encryption" },
      { ref: "search-key", version: "v1", purpose: "thread-search" },
      { ref: "backup-key", version: "v1", purpose: "backup-encryption" },
    ],
  };
  put(at("etc/config.json"), JSON.stringify(config));
  const old = "11".repeat(32);
  put(path.join(stateRoot, "secrets/model-key.v1"), "server-credential");
  for (const name of ["payload-key", "search-key", "backup-key"])
    put(path.join(stateRoot, `secrets/${name}.v1`), old);
  chmodSync(path.join(stateRoot, "secrets"), 0o700);
  put(path.join(stateRoot, "models/jina/model.onnx"), "public weights");
  await retireMailAddresses(stateRoot, ["before@siyi.example"]);
  put(path.join(stateRoot, "data/device-uploads/a.bin"), SECRET_WORD);
  put(path.join(stateRoot, "evals/rounds.jsonl"), SECRET_WORD);
  put(path.join(stateRoot, "data/pre-migration-1/product.sqlite"), SECRET_WORD);
  put(path.join(stateRoot, "something-added-later/note.txt"), SECRET_WORD);
  put(path.join(dataRoot, "workspace/files/note.txt"), SECRET_WORD);
  put(path.join(dataRoot, `workspace/${SECRET_WORD}/note.txt`), "named after it");
  put(path.join(dataRoot, "x-evidence/copy.sqlite"), SECRET_WORD);
  symlinkSync(at("outside"), path.join(dataRoot, "link-out"));
  put(at("outside/other-people.txt"), "not Himawari's");
  const database = new DatabaseSync(path.join(stateRoot, "data/product.sqlite"));
  database.exec(
    "CREATE TABLE product_state_records (key TEXT, owner_id TEXT, agent_id TEXT, value_json TEXT)",
  );
  database.exec("CREATE TABLE own_mail_addresses (address TEXT PRIMARY KEY)");
  for (const address of ["me@siyi.example", "shop-only@siyi.example"])
    database.prepare("INSERT INTO own_mail_addresses VALUES (?)").run(address);
  database.prepare("INSERT INTO product_state_records VALUES (?, ?, ?, ?)").run(
    "host-workspace:directory-grant:directory:workspace",
    "owner:a",
    "agent:a",
    JSON.stringify({
      displayPath: path.join(dataRoot, "workspace"),
      expiresAt: "2027-03-01T00:00:00.000Z",
      note: SECRET_WORD,
    }),
  );
  database.close();
  put(at("computers/computers/owner/home/diary.txt"), SECRET_WORD);
  put(at("leftover/state/data/product.sqlite"), SECRET_WORD);
  put(at("bucket/himawari/restic/data/00/pack"), SECRET_WORD);
  put(at("backup-work/replica/state/data/product.sqlite"), SECRET_WORD);
  put(path.join(stateRoot, "locked-backups.json"), '{"goneWithinDays": 30}');
  put(at("backup-password"), "first password");
  put(at("backup-rclone.conf"), "");
  put(at("containers"), "c1\nc2\n");
  put(
    at("systemctl.json"),
    JSON.stringify(["himawari-prod.service", "himawari-computers.service"]),
  );
  executable(at("bin/systemctl"), fakeSystemctl(at("systemctl.json")));
  executable(at("bin/docker"), fakeDocker(at("containers")));
  executable(at("bin/rclone"), fakeRclone(at("bucket")));
  put(
    at("backup-settings.json"),
    JSON.stringify({
      repository: "rclone:himawari-oci:himawari/restic",
      serviceAccount: os.userInfo().username,
      config: at("etc/config.json"),
      stateRoot,
      unitPath: at("unit.service"),
      releasesRoot: at("opt/himawari/releases"),
      workRoot: at("backup-work"),
      passwordFile: at("backup-password"),
      rcloneConfig: at("backup-rclone.conf"),
      rclonePath: at("bin/rclone"),
      retention: {},
      sources: [],
      notBackedUp: [],
    }),
  );
  const settings = {
    ...shipped,
    readySeconds: 2,
    serviceAccount: os.userInfo().username,
    unit: "himawari-prod.service",
    unitPath: at("unit.service"),
    config: at("etc/config.json"),
    stateRoot,
    releasesRoot: at("opt/himawari/releases"),
    workRoot: at("erase-work"),
    lockFile: at("deploy/deploy.lock"),
    systemctl: at("bin/systemctl"),
    backup: { tool: backupTool, settings: at("backup-settings.json"), waitSeconds: 0 },
    computers: {
      ...shipped.computers,
      stateDirectory: at("computers"),
      docker: at("bin/docker"),
    },
    leftovers: [at("leftover")],
  };
  put(at("settings.json"), JSON.stringify(settings));
  const ask = (value) =>
    put(
      path.join(stateRoot, "account-deletion.json"),
      JSON.stringify({ format: 1, closing: value, erasedAt: null }),
    );
  if (closing !== undefined) ask(closing);
  if (progress) put(at("erase-work/progress.json"), JSON.stringify(progress));
  const python = (tool, ...arguments_) => {
    const result = spawnSync("/usr/bin/python3", ["-I", tool, ...arguments_], { encoding: "utf8" });
    return { status: result.status, text: result.stdout + result.stderr };
  };
  return {
    root,
    at,
    dataRoot,
    stateRoot,
    ask,
    old,
    check: () => python(eraser, "--settings", at("settings.json"), "check"),
    backup: (...arguments_) =>
      python(backupTool, "--settings", at("backup-settings.json"), ...arguments_),
    progress: () => JSON.parse(readFileSync(at("erase-work/progress.json"), "utf8")),
    record: () => JSON.parse(readFileSync(path.join(stateRoot, "account-deletion.json"), "utf8")),
    units: () => JSON.parse(readFileSync(at("systemctl.json"), "utf8")).sort(),
    commands: () =>
      readFileSync(at("himawari.log"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

function overdue(days = 8) {
  const requestedAt = ago(days);
  return {
    closing: {
      requestedAt,
      eraseAt: ago(days - 7),
      erasingSince: ago(days - 7),
      appsDisconnectedAt: ago(days - 7),
    },
    progress: { requestedAt, firstSeenAt: requestedAt },
  };
}

function expectNothingLeft(host) {
  expect(filesWithTheSecretWord(host.root)).toEqual([]);
  expect(existsSync(host.at("bucket/himawari/restic"))).toBe(false);
  expect(readdirSync(host.at("computers"))).toEqual([]);
  expect(existsSync(host.at("containers"))).toBe(false);
  expect(readdirSync(host.at("erase-work"))).toEqual([]);
  expect(host.record()).toEqual({ format: 1, closing: null, erasedAt: expect.any(String) });
}

describe("到期后清空整个账号", () => {
  it("到期就把库、文件、电脑、备份全删掉，只留服务器自己的东西，钥匙换新，服务重新可用", async () => {
    const host = await machine(overdue());
    expect(filesWithTheSecretWord(host.root).length).toBeGreaterThan(9);

    const result = host.check();

    expect(result.text).toContain("ACCOUNT_ERASE_DONE");
    expect(result.status).toBe(0);
    expectNothingLeft(host);
    expect(readdirSync(host.dataRoot).sort()).toEqual(["state", "workspace"]);
    expect(readdirSync(path.join(host.dataRoot, "workspace")).sort()).toEqual(["files", "repos"]);
    expect(readdirSync(host.stateRoot).sort()).toEqual([
      "account-deletion.json",
      "authority.json",
      "data",
      "locked-backups.json",
      "models",
      "retired-mail-addresses.json",
      "secrets",
    ]);
    const secret = (name) => readFileSync(path.join(host.stateRoot, "secrets", name), "utf8");
    expect(secret("model-key.v1")).toBe("server-credential");
    const keys = ["payload-key.v1", "search-key.v1", "backup-key.v1"].map(secret);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set([host.old, ...keys]).size).toBe(4);
    expect(statSync(path.join(host.stateRoot, "secrets/payload-key.v1")).mode & 0o777).toBe(0o600);
    expect(statSync(path.join(host.stateRoot, "models/jina/model.onnx")).nlink).toBe(1);
    expect(readFileSync(host.at("backup-password"), "utf8")).not.toBe("first password");
    expect(readFileSync(host.at("outside/other-people.txt"), "utf8")).toBe("not Himawari's");
    expect(host.units()).toEqual(["himawari-computers.service", "himawari-prod.service"]);
    const workspace = path.join(host.dataRoot, "workspace");
    expect(host.commands()).toEqual([
      ["init", "--config", host.at("etc/config.json")],
      [
        ...["workspace", "grant", "--config", host.at("etc/config.json")],
        ...["--directory", workspace, "--host-id", "host:a", "--id", "directory:workspace"],
        ...["--expires-at", "2027-03-01T00:00:00.000Z", "--confirm", workspace],
      ],
    ]);
    expect(host.check().text).toContain("ACCOUNT_ERASE_NOTHING_ASKED");
    expect(host.commands()).toHaveLength(2);
  });

  it("[ADR 0447] 现用哪一版看指向时，用那一版的程序和它自己的配置重新装库", async () => {
    const host = await machine(overdue());
    const release = host.at("opt/himawari/releases/2026-12-22-abc1234");
    renameSync(host.at("etc/config.json"), path.join(release, "config.json"));
    symlinkSync(path.join(release, "config.json"), host.at("etc/config.json"));
    symlinkSync(release, host.at("opt/himawari/current"));
    put(
      host.at("unit.service"),
      `[Service]\nEnvironment=PATH=/usr/bin:/bin\nExecStart=node --prefix ${host.at("opt/himawari/current")}\n`,
    );

    const result = host.check();

    expect(result.text).toContain("ACCOUNT_ERASE_DONE");
    expectNothingLeft(host);
    for (const command of host.commands())
      expect(command[command.indexOf("--config") + 1]).toBe(path.join(release, "config.json"));
  });

  it("Himawari 用过的邮箱地址清空后都不再发出去，文件里只有哈希；中途断了再来也不丢", async () => {
    const host = await machine(overdue());
    writeFileSync(host.at("init-refuses"), "");
    expect(host.check().status).toBe(1);
    expect(host.check().text).toContain("ACCOUNT_ERASE_DONE");
    const retired = await retiredMailAddresses(host.stateRoot);
    for (const address of ["before@siyi.example", "me@siyi.example", "Shop-Only@siyi.example"])
      expect(retired(address), address).toBe(true);
    expect(retired("someone-new@siyi.example")).toBe(false);
    const file = path.join(host.stateRoot, RETIRED_MAIL_ADDRESSES_FILE);
    expect(readFileSync(file, "utf8")).not.toContain("siyi.example");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("没到期不动；文件上写着已到期、但这台机器自己还没等满七天，也不动", async () => {
    const { closing } = overdue();
    const host = await machine({ closing });
    const before = everyFile(host.dataRoot).sort();
    const askedAt = Math.floor(Date.now() / 1000) * 1000;

    expect(host.check().text).toContain("ACCOUNT_ERASE_WAITING ");
    const { firstSeenAt } = host.progress();
    expect(Date.parse(firstSeenAt)).toBeGreaterThanOrEqual(askedAt);
    expect(host.check().status).toBe(0);

    expect(host.progress().firstSeenAt).toBe(firstSeenAt);
    expect(everyFile(host.dataRoot).sort()).toEqual(before);
    expect(existsSync(host.at("bucket/himawari/restic/data/00/pack"))).toBe(true);
    expect(existsSync(host.at("systemctl.json.log"))).toBe(false);
  });

  it("七天里登录过就作废；以后再删，重新等七天", async () => {
    const host = await machine({ ...overdue(3) });
    host.ask(null);
    expect(host.check().text).toContain("ACCOUNT_ERASE_NOTHING_ASKED");
    expect(existsSync(host.at("erase-work/progress.json"))).toBe(false);

    host.ask(overdue().closing);
    expect(host.check().text).toContain("ACCOUNT_ERASE_WAITING ");
    expect(existsSync(path.join(host.stateRoot, "evals/rounds.jsonl"))).toBe(true);
  });

  it("应用授权还没撤完就再等；等过两天仍没确认，停掉服务照样删", async () => {
    const early = overdue(8);
    const waiting = await machine({
      ...early,
      closing: { ...early.closing, appsDisconnectedAt: null },
    });
    expect(waiting.check().text).toContain("ACCOUNT_ERASE_WAITING_FOR_APPS");
    expect(waiting.units()).toHaveLength(2);

    const late = overdue(10);
    const host = await machine({ ...late, closing: { ...late.closing, appsDisconnectedAt: null } });
    const result = host.check();
    expect(result.text).toContain("ACCOUNT_ERASE_APPS_NOT_CONFIRMED");
    expect(result.status).toBe(0);
    expectNothingLeft(host);
  });

  it("备份删不掉就不报成功：聊天服务照常开着，备份停下不再写新的，下一次接着删", async () => {
    const host = await machine(overdue());
    put(host.at("bucket.unreachable"), "");

    const failed = host.check();

    expect(failed.status).toBe(1);
    expect(failed.text).toContain("ACCOUNT_ERASE_WILL_RETRY backups");
    expect(failed.text).not.toContain("ACCOUNT_ERASE_DONE");
    expect(host.progress().lastError.step).toBe("backups");
    expect(host.record().erasedAt).toBeNull();
    expect(host.units()).toContain("himawari-prod.service");
    expect(host.backup("run", "--reason", "pre-deploy")).toMatchObject({
      status: 75,
      text: expect.stringContaining("BACKUP_ACCOUNT_ERASING"),
    });

    rmSync(host.at("bucket.unreachable"));
    expect(host.check().status).toBe(0);
    expectNothingLeft(host);
    expect(existsSync(host.at("backup-work/account-erasing"))).toBe(false);
  });

  it("删电脑、重新装库中途失败，都从那一步接着做，服务器的凭据不丢", async () => {
    const host = await machine(overdue());
    put(host.at("containers.refuses"), "");
    expect(host.check().text).toContain("ACCOUNT_ERASE_WILL_RETRY computers");

    rmSync(host.at("containers.refuses"));
    put(host.at("init-refuses"), "");
    expect(host.check().text).toContain("ACCOUNT_ERASE_WILL_RETRY data");
    expect(host.units()).toEqual([]);

    const result = host.check();
    expect(result.status).toBe(0);
    expect(result.text).not.toContain('"backups"');
    expectNothingLeft(host);
    expect(readFileSync(path.join(host.stateRoot, "secrets/model-key.v1"), "utf8")).toBe(
      "server-credential",
    );
  });

  it("服务没有重新可用就不算完", async () => {
    const host = await machine({ ...overdue(), ready: false });
    const result = host.check();
    expect(result.status).toBe(1);
    expect(result.text).toContain("ACCOUNT_ERASE_WILL_RETRY started");
    expect(result.text).not.toContain("ACCOUNT_ERASE_DONE");
  });

  it("正在上线或做运维时先让开", async () => {
    const host = await machine(overdue());
    mkdirSync(host.at("deploy"), { recursive: true });
    const holder = spawn(
      "bash",
      ["-c", 'exec 9> "$1"; flock 9; echo held; exec sleep 60', "-", host.at("deploy/deploy.lock")],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    servers.push(holder);
    await once(holder.stdout, "data");
    const busy = host.check();
    expect(busy.text).toContain("ACCOUNT_ERASE_BUSY");
    expect(host.units()).toHaveLength(2);
    expect(filesWithTheSecretWord(host.root).length).toBeGreaterThan(9);
  });
});

describe("清空程序的安装和设置", () => {
  it("装成定时器加监视，设置从这台机器的实例文件来", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "account-erase-install-"));
    directories.push(root);
    executable(path.join(root, "systemctl"), `#!/bin/sh\necho "$@" >> ${root}/systemctl.log\n`);
    const result = spawnSync("bash", [installer, "install"], {
      encoding: "utf8",
      env: {
        ...process.env,
        ACCOUNT_ERASE_ROOT: root,
        ACCOUNT_ERASE_SYSTEMCTL: path.join(root, "systemctl"),
      },
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const { fixedByTemplate } = JSON.parse(
      readFileSync(
        path.join(repository, "scripts/delivery-mode/instances/andy-production.json"),
        "utf8",
      ),
    );
    const settings = JSON.parse(
      readFileSync(path.join(root, "etc/himawari-account-erase/settings.json"), "utf8"),
    );
    expect(settings).toMatchObject({
      stateRoot: fixedByTemplate.stateRoot,
      unit: fixedByTemplate.unit,
      restoreDays: shipped.restoreDays,
      computers: { stateDirectory: "/var/lib/himawari-computers", docker: "/usr/bin/docker" },
    });
    const units = path.join(root, "etc/systemd/system");
    expect(readFileSync(path.join(units, "himawari-account-erase.path"), "utf8")).toContain(
      `PathChanged=${fixedByTemplate.stateRoot}/account-deletion.json`,
    );
    expect(readFileSync(path.join(root, "systemctl.log"), "utf8")).toContain(
      "enable --now himawari-account-erase.timer himawari-account-erase.path",
    );
  });

  it("天数、文件名、容器标签和工作目录跟程序里的一致", () => {
    const source = (file) => readFileSync(path.join(repository, file), "utf8");
    const account = source("packages/platform-node/src/account-deletion.ts");
    expect(account).toContain(`ACCOUNT_RESTORE_DAYS = ${shipped.restoreDays};`);
    expect(account).toContain('ACCOUNT_DELETION_FILE = "account-deletion.json"');
    expect(source("packages/runtime-sandbox/src/user-computer/manager.ts")).toContain(
      `const LABEL = "${shipped.computers.label}";`,
    );
    expect(
      source("scripts/delivery-mode/packet-template/inputs/workspace-grant-binding.py"),
    ).toContain(
      `'subdirectories': [${shipped.workspaceSubdirectories.map((name) => `'${name}'`).join(", ")}]`,
    );
    expect(source("scripts/install/deploy-entry/himawari-deploy-entry")).toContain(
      `:-${path.dirname(shipped.lockFile)}}`,
    );
  });
});
