import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { phoneOf } from "./phone.mjs";

const ORIGIN = "https://browser-walk.invalid";
const WORKER_TOKEN = "worker-process-token";
const READY = /^(?=.*"component":"agent-service").*"event":"service\.ready".*\}$/mu;
const STOP_WITHIN_MS = 30_000;
const KEPT_POLICY = ["version", "memoryLimit", "userComputers", "browser", "freezeThreadPrompts"];

function judgmentsWith(judgments, model, primaryRef) {
  return Object.fromEntries(
    Object.entries(judgments).map(([kind, settings]) => [
      kind,
      settings.modelRef === `magpie:${model}` ? { ...settings, modelRef: primaryRef } : settings,
    ]),
  );
}

export function walkConfiguration(live, { directory, ownerId, model, relayUrl, socketPath }) {
  const stateRoot = path.join(directory, "state");
  const primary = live.modelDescriptors.find(({ role }) => role === "primary");
  const embedding = live.modelDescriptors.find(({ role }) => role === "embedding");
  const needed = new Set([primary.secretRef, embedding.secretRef]);
  const kept = Object.fromEntries(
    KEPT_POLICY.filter((name) => live.runPolicy[name] !== undefined).map((name) => [
      name,
      live.runPolicy[name],
    ]),
  );
  const { listenSocketPath: _, ...http } = live.http;
  const { judgments } = live.runPolicy;
  return {
    schemaVersion: live.schemaVersion,
    deploymentId: "browser-walk",
    ownerId,
    agentId: "browser-walk",
    stateRoot,
    runtimeDirectory: path.join(stateRoot, "runtime"),
    cacheDirectory: path.join(stateRoot, "cache"),
    publicOrigin: ORIGIN,
    publicMode: true,
    http: { ...http, listenHost: "127.0.0.1", listenPort: 0 },
    identity: live.identity,
    modelDescriptors: [{ ...primary, model, baseUrl: relayUrl }, embedding],
    memory: { ...live.memory, storagePath: path.join(stateRoot, "data", "memory") },
    repositoryAllowlistRefs: [],
    secretReferences: live.secretReferences.filter(
      ({ ref, purpose }) =>
        needed.has(ref) || ["payload-encryption", "thread-search", "worker-auth"].includes(purpose),
    ),
    concurrency: live.concurrency,
    deadlines: live.deadlines,
    runPolicy: {
      ...kept,
      userComputers: { ...kept.userComputers, socketPath },
      ...(judgments ? { judgments: judgmentsWith(judgments, model, primary.ref) } : {}),
    },
  };
}

export async function startSecondHimawari({
  live,
  prefix,
  directory,
  ownerId,
  model,
  relayUrl,
  relayToken,
  socketPath,
  modelsDirectory,
  readyWithinMs,
}) {
  const configuration = walkConfiguration(live, {
    directory,
    ownerId,
    model,
    relayUrl,
    socketPath,
  });
  const configPath = path.join(directory, "config.json");
  writeFileSync(configPath, JSON.stringify(configuration), { mode: 0o600 });
  const environment = {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: directory,
    LANG: "C.UTF-8",
    ...(process.env.NODE_EXTRA_CA_CERTS
      ? { NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS }
      : {}),
  };
  const himawari = (...arguments_) => {
    const result = spawnSync(
      path.join(prefix, "bin/himawari"),
      [...arguments_, "--config", configPath],
      { encoding: "utf8", env: environment, cwd: directory },
    );
    if (result.status !== 0)
      throw new Error(`himawari ${arguments_[0]}: ${(result.stderr || result.stdout).slice(-300)}`);
    return JSON.parse(result.stdout);
  };
  himawari("init");
  const { stateRoot } = configuration;
  const secrets = path.join(stateRoot, "secrets");
  mkdirSync(secrets, { recursive: true, mode: 0o700 });
  const modelSecret = configuration.modelDescriptors[0].secretRef;
  for (const { ref, version } of configuration.secretReferences)
    writeFileSync(
      path.join(secrets, `${ref}.${version}`),
      ref === modelSecret ? relayToken : randomBytes(32).toString("hex"),
      { mode: 0o600 },
    );
  if (modelsDirectory && existsSync(modelsDirectory))
    cpSync(modelsDirectory, path.join(stateRoot, "models"), { recursive: true });
  const tokenPath = path.join(configuration.runtimeDirectory, "worker-token.json");
  writeFileSync(
    tokenPath,
    JSON.stringify({ tokenRef: WORKER_TOKEN, tokenValue: randomBytes(16).toString("hex") }),
    { mode: 0o600 },
  );

  let log = "";
  const start = (entry) => {
    const child = spawn(
      path.join(prefix, "bin", entry),
      ["--config", configPath, "--worker-token-file", tokenPath, "--profile", "production"],
      { cwd: directory, env: environment, stdio: ["ignore", "pipe", "pipe"] },
    );
    const keep = (chunk) => {
      log += chunk;
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.gone = new Promise((resolve) => child.once("exit", resolve));
    return child;
  };
  const agent = start("himawari-agent-service");
  const worker = start("himawari-execution-worker");
  const stop = async () => {
    for (const child of [agent, worker]) {
      child.kill("SIGTERM");
      const forced = setTimeout(() => child.kill("SIGKILL"), STOP_WITHIN_MS);
      await child.gone;
      clearTimeout(forced);
    }
  };
  try {
    const port = await new Promise((resolve, reject) => {
      const fail = (why) => reject(new Error(`${why}: ${log.slice(-600)}`));
      const timer = setTimeout(() => fail("the second Himawari was not ready"), readyWithinMs);
      agent.once("exit", () => fail("the second Himawari exited"));
      worker.once("exit", () => fail("its worker exited"));
      agent.stdout.on("data", () => {
        const [line] = READY.exec(log) ?? [];
        if (!line) return;
        clearTimeout(timer);
        resolve(JSON.parse(line).listenPort);
      });
    });
    const { setupCode } = himawari("sign-in", "setup-code");
    const { WebSocket } = createRequire(
      path.join(prefix, "lib/himawari-agent/node_modules/@himawari-agent/platform-node/index.js"),
    )("ws");
    const phone = phoneOf({ origin: ORIGIN, port, WebSocket });
    await phone.signIn(setupCode);
    return { phone, stop, log: () => log };
  } catch (error) {
    await stop();
    throw error;
  }
}
