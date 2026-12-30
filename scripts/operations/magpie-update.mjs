#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { platformKey } from "../magpie/gateway.mjs";

const env = process.env;
const lockFile = process.argv[2];
const wanted = (process.argv[3] ?? "").trim();
const systemctl = env.HIMAWARI_OPS_SYSTEMCTL ?? "systemctl";
const runuser = env.HIMAWARI_OPS_RUNUSER ?? "runuser";
const curl = env.HIMAWARI_OPS_CURL ?? "curl";
const keep = env.HIMAWARI_OPS_MAGPIE_KEEP ?? "/var/lib/himawari-deploy/magpie";
const startSeconds = Number(env.HIMAWARI_OPS_START_WAIT ?? 60);
const UNIT = "magpie.service";

const say = (name, value) =>
  console.log(
    `OPS_MAGPIE_${name} ${Object.entries(value)
      .map(([key, shown]) => `${key}=${shown}`)
      .join(" ")}`,
  );

class Refusal extends Error {
  constructor(code, detail, status = 70) {
    super(detail);
    this.code = code;
    this.status = status;
  }
}

const command = (program, args, options = {}) => {
  const child = spawnSync(program, args, { encoding: "utf8", timeout: 600_000, ...options });
  if (child.status !== 0)
    throw new Refusal(
      options.code ?? "COMMAND_FAILED",
      `${options.shown ?? program} exit=${child.status ?? child.error?.code}`,
    );
  return child.stdout;
};

const sha256 = (path) => command("sha256sum", ["--", path]).slice(0, 64);
const property = (unit, name) =>
  command(systemctl, ["show", unit, "--no-pager", "-p", name]).trim().replace(`${name}=`, "");
const programOf = (unit) => /path=([^ ;]+)/u.exec(property(unit, "ExecStart"))?.[1];

function answersBeingWritten() {
  const database = new DatabaseSync(env.HIMAWARI_OPS_DATABASE, { readOnly: true });
  try {
    return database
      .prepare("SELECT count(*) AS count FROM runs WHERE status IN ('building_context', 'running')")
      .get().count;
  } finally {
    database.close();
  }
}

function readHost() {
  const binary = env.HIMAWARI_OPS_MAGPIE ?? programOf(UNIT);
  if (!binary || !existsSync(binary) || !lstatSync(binary).isFile())
    throw new Refusal("PROGRAM_MISSING", `${UNIT} names no regular program file`);
  const user = property(UNIT, "User") || "root";
  const home =
    env.HIMAWARI_OPS_MAGPIE_HOME ?? command("getent", ["passwd", user]).trim().split(":")[5];
  const units = [
    ...new Set([
      UNIT,
      ...command(systemctl, [
        "list-units",
        "--type=service",
        "--state=running",
        "--plain",
        "--no-legend",
      ])
        .split("\n")
        .map((line) => line.trim().split(/\s+/u)[0] ?? "")
        .filter((name) => name.startsWith("magpie") && name.endsWith(".service")),
    ]),
  ].filter((unit) => unit === UNIT || programOf(unit) === binary);
  const config = JSON.parse(readFileSync(env.HIMAWARI_OPS_CONFIG, "utf8"));
  const primary = config.modelDescriptors.find(
    ({ role, provider }) => role === "primary" && provider === "magpie",
  );
  if (!primary)
    throw new Refusal("NOT_IN_USE", "the service's configuration sends no model to Magpie");
  const secret = config.secretReferences.find(({ ref }) => ref === primary.secretRef);
  const key = readFileSync(
    join(env.HIMAWARI_OPS_STATE_ROOT, "state/secrets", `${secret.ref}.${secret.version}`),
    "utf8",
  ).trim();
  const database = new DatabaseSync(env.HIMAWARI_OPS_DATABASE, { readOnly: true });
  const chosen =
    database.prepare("SELECT model_ref FROM owner_preferences LIMIT 1").get()?.model_ref ?? "";
  database.close();
  const model = chosen.startsWith("magpie:") ? chosen.slice("magpie:".length) : primary.model;
  return {
    binary,
    user,
    home,
    units,
    key,
    base: primary.baseUrl.replace(/\/$/u, ""),
    model,
    needed: [...new Set([primary.model, model])],
    judges: [
      ...new Set(Object.values(config.runPolicy?.judgments ?? {}).map(({ modelRef }) => modelRef)),
    ].map((ref) => ref.replace(/^magpie:/u, "")),
  };
}

const versionOf = (host, binary) =>
  /(\d+\.\d+\.\d+)/u.exec(
    command(
      runuser,
      [
        "-u",
        host.user,
        "--",
        "env",
        "-i",
        `HOME=${host.home}`,
        "MAGPIE_NO_STATS=1",
        binary,
        "version",
      ],
      { cwd: "/tmp", shown: "magpie version" },
    ),
  )?.[1] ?? "unknown";

async function listed(host, base) {
  const response = await fetch(`${base}/models`, {
    headers: { authorization: `Bearer ${host.key}` },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`HTTP_${response.status}`);
  return (await response.json()).data.map(({ id }) => id);
}

async function waitForList(host, base) {
  const deadline = Date.now() + startSeconds * 1_000;
  let last = "not asked";
  while (Date.now() < deadline) {
    try {
      const models = await listed(host, base);
      const missing = host.needed.filter((id) => !models.includes(id));
      if (missing.length === 0) return models;
      last = `lists no ${missing.join(" ")}`;
    } catch (error) {
      last = error.message;
    }
    await sleep(250);
  }
  throw new Refusal("NOT_SERVING", `after ${startSeconds} seconds: ${last}`);
}

async function asked(host, model, path, body, spoken) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const started = Date.now();
    let status;
    let answered = false;
    try {
      const response = await fetch(`${host.base}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${host.key}`,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({ model, ...body }),
        signal: AbortSignal.timeout(30_000),
      });
      status = response.status;
      const text = await response.text();
      answered = response.ok && Boolean(spoken(JSON.parse(text)));
    } catch (error) {
      status ??= error.name;
    }
    say("ASKED", { model, status, answered, ms: Date.now() - started });
    if (answered) return true;
  }
  return false;
}

const SMALL_TALK = [{ role: "user", content: "1+1=?" }];
const JUDGED = {
  state: { weather: "clear day" },
  questions: {
    probe: {
      type: "choice",
      instructions: "Is the sky blue on a clear day?",
      criteria: { yes: "", no: "" },
    },
  },
};

async function answers(host) {
  const chat = host.model.startsWith("group/")
    ? await asked(
        host,
        host.model,
        "/chat/completions",
        { max_tokens: 256, messages: SMALL_TALK },
        ({ choices }) => choices?.[0]?.message?.content,
      )
    : await asked(
        host,
        host.model,
        "/messages",
        { max_tokens: 64, thinking: { type: "disabled" }, messages: SMALL_TALK },
        ({ content }) => content?.some(({ type, text }) => type === "text" && text),
      );
  if (!chat) return false;
  for (const judge of host.judges)
    if (!(await asked(host, judge, "/systemone", JUDGED, (said) => said.answers?.probe?.choice)))
      return false;
  return true;
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

async function rehearse(host, program) {
  const root = mkdtempSync(join(tmpdir(), "magpie-trial-"));
  let child;
  try {
    cpSync(join(host.home, ".config/magpie"), join(root, ".config/magpie"), { recursive: true });
    if (existsSync(join(host.home, ".cache/magpie/models")))
      cpSync(join(host.home, ".cache/magpie/models"), join(root, ".cache/magpie/models"), {
        recursive: true,
      });
    const binary = join(root, "magpie");
    cpSync(program, binary);
    chmodSync(binary, 0o755);
    command(env.HIMAWARI_OPS_CHOWN ?? "chown", ["-R", `${host.user}:`, root]);
    const port = await freePort();
    child = spawn(
      runuser,
      [
        "-u",
        host.user,
        "--",
        "env",
        "-i",
        `HOME=${root}`,
        "PATH=/usr/bin:/bin",
        "DO_NOT_TRACK=1",
        "MAGPIE_NO_STATS=1",
        "MAGPIE_NO_ACCOUNTS=1",
        `MAGPIE_ADDR=127.0.0.1:${port}`,
        binary,
        "serve",
      ],
      { cwd: "/tmp", stdio: "ignore", detached: true },
    );
    child.on("error", () => {});
    const models = await waitForList(host, `http://127.0.0.1:${port}/v1`);
    say("REHEARSED", { models: models.length });
  } finally {
    if (child?.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
        await sleep(500);
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const refuseWhileAnswering = () => {
  const running = answersBeingWritten();
  if (running > 0)
    throw new Refusal("BUSY", `${running} answers are being written; not cutting them off`, 75);
};

function putInPlace(host, source) {
  const next = `${host.binary}.next`;
  rmSync(next, { force: true });
  cpSync(source, next);
  chmodSync(next, 0o755);
  renameSync(next, host.binary);
  command(systemctl, ["restart", ...host.units], { code: "RESTART_FAILED", shown: "restart" });
}

function lockedAsset() {
  const { magpie } = JSON.parse(readFileSync(lockFile, "utf8"));
  return { version: magpie.version, ...magpie.assets[platformKey()] };
}

function fetchLocked({ url, sha256: expected, version }) {
  mkdirSync(keep, { recursive: true, mode: 0o755 });
  const target = join(keep, `magpie-${version}`);
  if (existsSync(target) && sha256(target) === expected) return target;
  const partial = `${target}.download`;
  rmSync(partial, { force: true });
  command(curl, ["-fsSL", "--retry", "3", "--max-time", "300", "-o", partial, url], {
    code: "DOWNLOAD_FAILED",
    shown: "curl",
  });
  const got = sha256(partial);
  if (got !== expected) {
    rmSync(partial, { force: true });
    throw new Refusal("INTEGRITY_MISMATCH", `expected ${expected}, got ${got}`);
  }
  chmodSync(partial, 0o755);
  renameSync(partial, target);
  return target;
}

const previousFile = join(keep, "previous.json");
const readPrevious = () =>
  existsSync(previousFile) ? JSON.parse(readFileSync(previousFile, "utf8")) : undefined;

async function change(host, { program, version }) {
  refuseWhileAnswering();
  const now = { version: versionOf(host, host.binary), sha256: sha256(host.binary) };
  if (sha256(program) === now.sha256) {
    say("UNCHANGED", { version: now.version });
    return;
  }
  if (!(await answers(host)))
    throw new Refusal(
      "ALREADY_SILENT",
      "a model in use does not answer before the change, so the change could not be judged",
    );
  await rehearse(host, program);
  mkdirSync(keep, { recursive: true, mode: 0o755 });
  const saved = join(keep, `magpie-${now.version}`);
  if (!existsSync(saved) || sha256(saved) !== now.sha256) {
    cpSync(host.binary, `${saved}.copy`);
    renameSync(`${saved}.copy`, saved);
  }
  const settings = join(keep, `settings-before-${version}.tar`);
  command("tar", [
    "-C",
    host.home,
    "--exclude=.config/magpie/runtimes",
    "-cf",
    settings,
    ".config/magpie",
  ]);
  chmodSync(settings, 0o600);
  refuseWhileAnswering();
  let broken;
  try {
    putInPlace(host, program);
    await waitForList(host, host.base);
    if (!(await answers(host)))
      throw new Refusal("SILENT", "a model in use stopped answering after the change");
  } catch (error) {
    broken = error;
  }
  if (broken) {
    putInPlace(host, saved);
    await waitForList(host, host.base);
    say("RESTORED", { version: versionOf(host, host.binary), answered: await answers(host) });
    throw new Refusal(broken.code ?? "CHANGE_FAILED", broken.message);
  }
  writeFileSync(previousFile, JSON.stringify({ ...now, program: saved }));
  say("CHANGED", { from: now.version, to: versionOf(host, host.binary) });
}

function look(host, asset) {
  const running = host.units
    .map((unit) => {
      const pid = property(unit, "MainPID");
      const program = `/proc/${pid}/exe`;
      return `${unit}:${existsSync(program) ? sha256(program).slice(0, 12) : "unknown"}`;
    })
    .join(",");
  say("NOW", {
    version: versionOf(host, host.binary),
    sha256: sha256(host.binary),
    running,
    main_asks_for: asset.version,
    can_go_back_to: readPrevious()?.version ?? "nothing",
    model: host.model,
  });
}

try {
  const host = readHost();
  const asset = lockedAsset();
  if (wanted === "") look(host, asset);
  else if (wanted === "back") {
    const previous = readPrevious();
    if (!previous || !existsSync(previous.program) || sha256(previous.program) !== previous.sha256)
      throw new Refusal("NOTHING_TO_GO_BACK_TO", "no earlier program is kept, or it was changed");
    await change(host, previous);
    look(host, asset);
  } else if (wanted === asset.version) {
    await change(host, { program: fetchLocked(asset), version: asset.version });
    look(host, asset);
  } else
    throw new Refusal(
      "INPUT_INVALID",
      `give nothing to look, back to go back, or ${asset.version}, the version main asks for`,
      64,
    );
} catch (error) {
  if (!(error instanceof Refusal)) throw error;
  console.error(
    error.status === 75
      ? `OPS_REFUSED BUSY: ${error.message}`
      : `OPS_REFUSED MAGPIE_${error.code}: ${error.message}`,
  );
  process.exitCode = error.status;
}
