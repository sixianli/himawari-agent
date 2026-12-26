#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const COMMENTS = /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//gu;
const TRAILING_COMMAS = /("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/gu;
const WORKSPACE_FOLDER = /\$\{workspaceFolder\}/gu;
const LAUNCH_FILE = ".claude/launch.json";
const DEFAULT_PORT = 3000;
const LOOPBACK = "127.0.0.1";
const READY_WAIT_MS = 8_000;
const STOP_WAIT_MS = 5_000;
const POLL_MS = 100;
const LOG_TAIL_BYTES = 2_000;
const HEADER_BYTES = 16;
const PLACE = "open";
const MARK = "HIMAWARI_PROJECT_PI";
const CALL_MARK = "HIMAWARI_EXEC_ID";

const paused = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const words = (value) =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value : [];

function isLocal(host) {
  return host === "localhost" || host.endsWith(".localhost") || host === LOOPBACK;
}

function addressOf(entry) {
  const port = Number.isInteger(entry.port) ? entry.port : undefined;
  if (typeof entry.url === "string") {
    const url = URL.canParse(entry.url) ? new URL(entry.url) : undefined;
    if (!url || !["http:", "https:"].includes(url.protocol) || !isLocal(url.hostname)) return null;
    const urlPort = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
    return port === undefined || port === urlPort ? { port: urlPort, url: url.origin } : null;
  }
  const chosen = port ?? DEFAULT_PORT;
  if (chosen < 1 || chosen > 65_535) return null;
  return { port: chosen, url: `http://localhost:${chosen}` };
}

function parseWithComments(source) {
  const keepStrings = (_match, string) => string ?? "";
  try {
    return JSON.parse(source.replace(COMMENTS, keepStrings).replace(TRAILING_COMMAS, keepStrings));
  } catch {
    return null;
  }
}

export function readPrograms(source, folder) {
  const parsed = parseWithComments(source);
  if (!Array.isArray(parsed?.configurations)) return null;
  const programs = parsed.configurations.map((entry) => {
    if (!entry || typeof entry !== "object" || typeof entry.name !== "string") return null;
    const address = addressOf(entry);
    if (!address) return null;
    const command =
      typeof entry.program === "string"
        ? ["node", entry.program, ...words(entry.args)]
        : typeof entry.runtimeExecutable === "string"
          ? [entry.runtimeExecutable, ...words(entry.runtimeArgs)]
          : null;
    const at = typeof entry.cwd === "string" ? entry.cwd : ".";
    const environment = Object.fromEntries(
      Object.entries(entry.env ?? {}).filter(([, value]) => typeof value === "string"),
    );
    return {
      name: entry.name,
      ...address,
      command,
      cwd: path.resolve(
        folder,
        at.replace(WORKSPACE_FOLDER, () => folder),
      ),
      env: { PORT: String(address.port), ...environment },
    };
  });
  return programs.length > 0 && programs.every((program) => program !== null) ? programs : null;
}

function dial(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: LOOPBACK, port });
    socket.once("connect", () => {
      socket.removeAllListeners("error");
      socket.on("error", () => socket.destroy());
      resolve(socket);
    });
    socket.once("error", () => {
      socket.destroy();
      resolve(null);
    });
  });
}

async function listening(port) {
  const socket = await dial(port);
  socket?.destroy();
  return socket !== null;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function fingerprint(folder) {
  const scratch = await mkdtemp(path.join(tmpdir(), "project-program-"));
  try {
    const { stdout: found } = await run("git", ["-C", folder, "rev-parse", "--git-path", "index"]);
    const index = path.join(scratch, "index");
    await copyFile(path.resolve(folder, found.trim()), index).catch(() => undefined);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    await run("git", ["-C", folder, "add", "--all"], { env });
    return (await run("git", ["-C", folder, "write-tree"], { env })).stdout.trim();
  } catch {
    return "";
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

const live = () => process.env["HIMAWARI_PI_LIVE"] ?? "/run/himawari";
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const keyOf = (program) => digest(program.name).slice(0, 12);
const recordFile = (program) => path.join(live(), PLACE, `${keyOf(program)}.json`);
const logFile = (program) =>
  path.join(process.env["HOME"] ?? tmpdir(), ".himawari", PLACE, `${keyOf(program)}.log`);

async function recordOf(program) {
  try {
    return JSON.parse(await readFile(recordFile(program), "utf8"));
  } catch {
    return null;
  }
}

async function logTail(program) {
  try {
    const handle = await open(logFile(program));
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, LOG_TAIL_BYTES);
      const { buffer } = await handle.read(Buffer.alloc(length), 0, length, size - length);
      return buffer.toString("utf8").trim();
    } finally {
      await handle.close();
    }
  } catch {
    return "";
  }
}

async function look(program) {
  const shown = { name: program.name, url: program.url };
  if (await listening(program.port)) return { ...shown, state: "ready" };
  const record = await recordOf(program);
  if (!record) return { ...shown, state: "stopped" };
  if (alive(record.pid)) return { ...shown, state: "starting" };
  return { ...shown, state: "failed", log: await logTail(program) };
}

async function stopGroup(pid) {
  const send = (signal) => {
    try {
      process.kill(-pid, signal);
      return true;
    } catch {
      return false;
    }
  };
  send("SIGTERM");
  const until = Date.now() + STOP_WAIT_MS;
  while (send(0) && Date.now() < until) await paused(POLL_MS);
  send("SIGKILL");
}

async function stopLeftBehind() {
  const root = `${live()}/`;
  const mine = `${root}${PLACE}`;
  for (const pid of (await readdir("/proc")).filter((name) => /^[0-9]+$/u.test(name))) {
    const environment = await readFile(`/proc/${pid}/environ`, "utf8").catch(() => "");
    const mark = environment
      .split("\0")
      .find((entry) => entry.startsWith(`${MARK}=${root}`))
      ?.slice(MARK.length + 1);
    if (mark === undefined || mark === mine) continue;
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {}
  }
}

async function launch(program, wanted) {
  await mkdir(path.dirname(recordFile(program)), { recursive: true });
  await mkdir(path.dirname(logFile(program)), { recursive: true });
  const log = await open(logFile(program), "w");
  try {
    const { [CALL_MARK]: _call, ...inherited } = process.env;
    const [executable, ...args] = program.command;
    const child = spawn(executable, args, {
      cwd: program.cwd,
      detached: true,
      env: { ...inherited, ...program.env, [MARK]: `${live()}/${PLACE}` },
      stdio: ["ignore", log.fd, log.fd],
    });
    const failed = await new Promise((resolve) => {
      child.once("spawn", () => resolve(null));
      child.once("error", resolve);
    });
    if (failed) await writeFile(logFile(program), `${failed.message}\n`);
    child.on("error", () => undefined);
    child.unref();
    await writeFile(recordFile(program), JSON.stringify({ pid: child.pid ?? null, ...wanted }));
  } finally {
    await log.close();
  }
}

async function stopOthers(programs) {
  const kept = new Set(programs.map((program) => path.basename(recordFile(program))));
  const folder = path.join(live(), PLACE);
  for (const name of await readdir(folder).catch(() => [])) {
    if (!name.endsWith(".json") || kept.has(name)) continue;
    const record = JSON.parse(await readFile(path.join(folder, name), "utf8"));
    if (record.pid && alive(record.pid)) await stopGroup(record.pid);
    await rm(path.join(folder, name), { force: true });
  }
}

async function start(program, folderNow, alone) {
  const wanted = { command: digest(program), folder: folderNow };
  const record = await recordOf(program);
  const mine = record !== null && alive(record.pid);
  if (mine && record.command === wanted.command && record.folder === wanted.folder) return;
  if (program.command === null) return;
  if (mine) await stopGroup(record.pid);
  if (await listening(program.port)) {
    if (!alone) return;
    await stopLeftBehind();
    const until = Date.now() + STOP_WAIT_MS;
    while (await listening(program.port)) {
      if (Date.now() > until) return;
      await paused(POLL_MS);
    }
  }
  await launch(program, wanted);
}

async function openDoor(port) {
  if (await listening(port)) return;
  const { [CALL_MARK]: _call, ...environment } = process.env;
  spawn(process.execPath, [fileURLToPath(import.meta.url), "serve", String(port)], {
    detached: true,
    env: environment,
    stdio: "ignore",
  }).unref();
  const until = Date.now() + STOP_WAIT_MS;
  while (!(await listening(port))) {
    if (Date.now() > until) throw new Error("PROJECT_DOOR_DID_NOT_OPEN");
    await paused(POLL_MS);
  }
}

export function serveDoor(port, host = "0.0.0.0") {
  const server = createServer((client) => {
    let header = Buffer.alloc(0);
    client.on("error", () => client.destroy());
    const onData = async (chunk) => {
      header = Buffer.concat([header, chunk]);
      const end = header.indexOf(0x0a);
      if (end < 0 && header.length <= HEADER_BYTES) return;
      client.off("data", onData);
      client.pause();
      const wanted = header.subarray(0, Math.max(end, 0)).toString("utf8");
      const target = /^[1-9][0-9]{0,4}$/u.test(wanted) ? Number(wanted) : 0;
      const program =
        target > 0 && target < 65_536 && target !== server.address()?.port
          ? await dial(target)
          : null;
      if (!program || client.destroyed) {
        program?.destroy();
        client.end("-\n");
        return;
      }
      client.write("+\n");
      const rest = header.subarray(end + 1);
      if (rest.length > 0) program.write(rest);
      program.pipe(client);
      client.pipe(program);
      client.on("close", () => program.destroy());
      program.on("close", () => client.end());
    };
    client.on("data", onData);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}

async function programsIn(folder) {
  const file = path.join(folder, LAUNCH_FILE);
  const found = await stat(file).catch(() => null);
  return found ? readPrograms(await readFile(file, "utf8"), folder) : undefined;
}

async function main([command, ...rest]) {
  if (command === "serve") {
    await serveDoor(Number(rest[0]));
    return;
  }
  const [folder, door, alone] = rest;
  const programs = await programsIn(folder);
  if (!programs) {
    console.log(JSON.stringify({ state: programs === undefined ? "none" : "unreadable" }));
    return;
  }
  if (command === "start") {
    await openDoor(Number(door));
    const folderNow = await fingerprint(folder);
    await stopOthers(programs);
    for (const program of programs) await start(program, folderNow, alone === "alone");
    const until = Date.now() + READY_WAIT_MS;
    while (Date.now() < until) {
      const states = await Promise.all(programs.map(look));
      if (states.every(({ state }) => state !== "starting")) break;
      await paused(POLL_MS);
    }
  }
  console.log(JSON.stringify({ state: "known", programs: await Promise.all(programs.map(look)) }));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).then(
    () => {
      if (process.argv[2] !== "serve") process.exit(0);
    },
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
