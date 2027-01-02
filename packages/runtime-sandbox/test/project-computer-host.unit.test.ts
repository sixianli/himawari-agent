import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { computerOwnerKey, projectLineKey, UserComputerClient } from "../src/index.ts";
import {
  decodeProjectLine,
  PROJECT_LINE_HEADER,
  PROJECT_RELAY_HOST,
} from "../src/user-computer/project-line.ts";
import { ownPort } from "./own-port.ts";

const MIB = 1024 * 1024;
const LINE = { ownerId: "owner-1", project: "shop", line: "one" };
const NEVER_OPENED = { ...LINE, line: "two" };
const TOKEN = "c".repeat(64);
const HOST_MAIN = fileURLToPath(new URL("../src/user-computer/host-main.ts", import.meta.url));
const TYPE_STRIPPING = new URL("../../../scripts/ci/ts-load-register.mjs", import.meta.url).href;
const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function program(file: string, script: string) {
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
}

const quietDisk = { "mkfs.ext4": "exit 0", mount: "exit 0", fsfreeze: "exit 0" };

async function restartedHost(
  extra: Readonly<Record<string, string>> = {},
  changes: Readonly<Record<string, unknown>> = {},
) {
  const state = await mkdtemp(path.join(tmpdir(), "project-host-"));
  cleanups.push(() => rm(state, { recursive: true, force: true }));
  const key = projectLineKey(computerOwnerKey(LINE.ownerId), LINE.project, LINE.line);
  const proxyPort = await ownPort();
  const relaySocket = path.join(state, "models.sock");
  const socketPath = path.join(state, "socket", "computers.sock");
  const image = { reference: null, digest: `sha256:${"b".repeat(64)}` };
  const programs = path.join(state, "bin");
  await mkdir(programs);
  const container = JSON.stringify({
    Id: "computer-1",
    State: { Running: true },
    Config: { Labels: { "io.himawari.computer": key } },
  });
  const network = JSON.stringify({
    Internal: true,
    IPAM: { Config: [{ Gateway: "127.0.0.1", Subnet: "127.0.0.0/8" }] },
  });
  await program(
    path.join(programs, "docker"),
    `case "$1 $2" in\n"container ls") echo computer-1 ;;\n"container inspect") echo '${container}' ;;\n"network inspect") echo '${network}' ;;\nesac`,
  );
  await program(path.join(programs, "iptables"), "exit 0");
  for (const [name, script] of Object.entries(extra))
    await program(path.join(programs, name), script);
  await mkdir(path.join(state, "computers", key), { recursive: true });
  await writeFile(
    path.join(state, "computers", key, "state.json"),
    JSON.stringify({ ownerKey: key, project: { line: LINE, image, egressToken: TOKEN } }),
  );
  const config = path.join(state, "config.json");
  await writeFile(
    config,
    JSON.stringify({
      schemaVersion: "user-computers.v1",
      docker: { executable: path.join(programs, "docker"), host: null },
      runtime: "runsc",
      image,
      stateDirectory: state,
      socket: { path: socketPath, groupId: null },
      disk: { mode: "loop", sizeBytes: 64 * MIB, draftSizeBytes: 64 * MIB },
      resources: { memoryBytes: 256 * MIB, cpus: 1, maxProcesses: 64 },
      admission: { startBytes: MIB, reserveBytes: MIB, waitMs: 100, pollMs: 50 },
      idle: {
        stopAfterMs: 900_000,
        browserStopAfterMs: 259_200_000,
        checkIntervalMs: 60_000,
        staleAfterMs: 2_592_000_000,
        draftAbandonAfterMs: 86_400_000,
      },
      commandTimeoutMs: 5000,
      stopGraceSeconds: 1,
      beforeStop: null,
      hostPaths: { runtimeRoots: [], seedRoots: [] },
      projects: {
        image,
        resources: {
          memoryBytes: 1024 * MIB,
          maxProcesses: 512,
          cpuShares: 128,
          oomScoreAdjust: 500,
          runBytes: MIB,
          sharedMemoryBytes: MIB,
        },
        disk: {
          sizeBytes: 1024 * MIB,
          startBytes: 256 * MIB,
          reserveBytes: Number.MAX_SAFE_INTEGER,
        },
        network: { pool: "10.231.0.0/16", proxyPort, reviewWaitMs: 1000 },
        relaySocket,
        keepAfterUseMs: 1000,
      },
      ...changes,
    }),
  );
  const host = spawn(
    process.execPath,
    ["--import", TYPE_STRIPPING, HOST_MAIN, "--config", config],
    {
      env: { PATH: `${programs}:${process.env["PATH"]}` },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const ended = new Promise((resolve) => host.once("close", resolve));
  cleanups.push(async () => {
    host.kill("SIGTERM");
    await ended;
  });
  let said = "";
  host.stderr.on("data", (data) => {
    said += data;
  });
  await new Promise<void>((resolve, reject) => {
    host.stdout.on("data", (data) => {
      if (String(data).includes("USER_COMPUTER_HOST_READY")) resolve();
    });
    void ended.then(() => reject(new Error(`HOST_ENDED ${said}`)));
  });
  return { computers: new UserComputerClient(socketPath), proxyPort, relaySocket, state };
}

describe("[ADR-0366] 电脑管理重新启动以后的项目电脑", { timeout: 30_000 }, () => {
  it("开着的那台用原来的出口位置和口令接着能问模型；没开过的线照实说没有；磁盘不够时说清是等磁盘", async () => {
    const { computers, proxyPort, relaySocket } = await restartedHost();
    const seen: IncomingHttpHeaders[] = [];
    const models = createServer((incoming, response) => {
      seen.push(incoming.headers);
      incoming.resume().once("end", () => response.end("answered"));
    });
    await new Promise<void>((resolve) => models.listen(relaySocket, resolve));
    cleanups.push(() => new Promise((resolve) => models.close(resolve)));
    const answered = await new Promise((resolve, reject) => {
      const sent = request(
        {
          host: "127.0.0.1",
          port: proxyPort,
          method: "POST",
          path: `http://${PROJECT_RELAY_HOST}/v1/messages`,
          headers: {
            "Proxy-Authorization": `Basic ${Buffer.from(`srt:${TOKEN}`).toString("base64")}`,
          },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      sent.on("error", reject);
      sent.end("{}");
    });
    expect(answered).toBe(200);
    expect(seen.map((headers) => decodeProjectLine(headers[PROJECT_LINE_HEADER]))).toEqual([LINE]);

    expect(await computers.keepProjectLine(NEVER_OPENED)).toEqual({ kept: false });
    expect(await computers.closeProjectLine(NEVER_OPENED)).toEqual({ closed: false });
    expect(await computers.closeProject({ ownerId: LINE.ownerId, project: "blog" })).toEqual({
      closed: 0,
    });

    await expect(
      computers.exec({
        ownerId: LINE.ownerId,
        argv: ["true"],
        allowedDomains: ["*"],
        deadlineAt: new Date(Date.now() + 20_000).toISOString(),
        maxOutputBytes: 1024,
        project: { project: NEVER_OPENED.project, line: NEVER_OPENED.line },
      }),
    ).rejects.toMatchObject({ code: "COMPUTER_WAITING_FOR_DISK" });
  });

  it("[ADR-0376] 隔着接口限定网站、读连过哪些网站；反向：想放开成更多网站不行", async () => {
    const { computers } = await restartedHost();
    expect(await computers.readProjectTraffic(LINE)).toEqual({
      sites: [],
      blocked: [],
      more: false,
    });
    const sites = ["data.example.com:443"];
    expect(await computers.limitProjectLine({ ...LINE, sites })).toEqual({ sites });
    await expect(
      computers.limitProjectLine({ ...LINE, sites: [...sites, "evil.example:443"] }),
    ).rejects.toMatchObject({ code: "COMPUTER_REQUEST_INVALID" });
  });

  it("[I-261225-8szz] 留作起点时，复制磁盘比等内存的时限久也照样复制完；复制被停掉时说清原因，不留半份", async () => {
    const copies = (state: string) =>
      readdir(path.join(state, "projects"), { recursive: true }).then((names) =>
        names.filter((name) => name.includes("disk.img")).map((name) => path.basename(name)),
      );
    const slow = await restartedHost({ ...quietDisk, cp: 'sleep 1; exec /bin/cp "$@"' });
    expect(await slow.computers.keepProjectLine(LINE)).toEqual({ kept: true });
    expect(await copies(slow.state)).toEqual(["disk.img"]);

    const stopped = await restartedHost({
      ...quietDisk,
      cp: 'for last; do :; done; echo half > "$last"; kill -KILL $$',
    });
    await expect(stopped.computers.keepProjectLine(LINE)).rejects.toMatchObject({
      detail: expect.stringContaining("SIGKILL"),
    });
    expect(await copies(stopped.state)).toEqual([]);
  });

  it("[I-261225-8szz] 留作起点时，冻结磁盘卡住了按普通命令的时限报错，不会一直等下去", async () => {
    const stuck = await restartedHost({ ...quietDisk, fsfreeze: "exec sleep 60" });
    await expect(stuck.computers.keepProjectLine(LINE)).rejects.toMatchObject({
      detail: expect.stringContaining("fsfreeze --freeze"),
    });
  }, 15_000);

  it("[I-261224-hvke] 在旁边另起的一份启动时只清自己记号的防火墙规则，放行也用自己的记号；平常启动的照旧", async () => {
    const serving = "himawari-computers-egress";
    const beside = "himawari-computers-beside";
    const listed = [serving, beside]
      .map((comment) => `-A INPUT -p tcp -m comment --comment ${comment} -j ACCEPT`)
      .join("\n");
    const iptables = `echo "$*" >> "$(dirname "$0")/../rules.log"\ncase "$*" in *"-S INPUT"*) printf '%s\\n' '${listed}' ;; esac`;
    const marks = async (changes: Readonly<Record<string, unknown>>) => {
      const { state } = await restartedHost({ iptables }, changes);
      const asked = (await readFile(path.join(state, "rules.log"), "utf8")).split("\n");
      const marked = (verb: string) =>
        asked
          .filter((line) => line.includes(` ${verb} `))
          .map((line) => line.split("--comment ")[1]?.split(" ")[0]);
      return { removed: marked("-D"), allowed: marked("-I") };
    };
    expect(await marks({ firewallComment: beside })).toEqual({
      removed: [beside],
      allowed: [beside],
    });
    expect(await marks({})).toEqual({ removed: [serving], allowed: [serving] });
  });
});
