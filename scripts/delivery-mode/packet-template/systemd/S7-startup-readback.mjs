import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, lstatSync, realpathSync, readdirSync, readlinkSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const operations = "/opt/himawari/operations/__PKT_LABEL__-__PKT_DATE_COMPACT__";
const runtime = "/opt/himawari/releases/__PKT_DATE__-__PKT_LABEL__/lib/himawari-agent";
const stateRoot = "/var/lib/himawari/state";
const evidenceRoot = "/var/lib/himawari/__PKT_LABEL__-__PKT_DATE_COMPACT__-evidence";
const configurationPath = "/etc/himawari/config.json";
const node = "/opt/himawari/node/bin/node";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function file(filename, uid, mode) {
  const info = lstatSync(filename);
  assert(info.isFile() && !info.isSymbolicLink() && info.uid === uid && info.nlink === 1 && !(info.mode & 0o022), "__PKT_LABEL_UPPER___STARTUP_FILE_UNSAFE");
  assert.equal(realpathSync(filename), filename, "__PKT_LABEL_UPPER___STARTUP_FILE_NOT_CANONICAL");
  if (mode !== undefined) assert.equal(info.mode & 0o7777, mode, "__PKT_LABEL_UPPER___STARTUP_FILE_MODE_CHANGED");
  return readFileSync(filename);
}

function processRecord(pid, name) {
  assert(Number.isSafeInteger(pid) && pid > 1, "__PKT_LABEL_UPPER___STARTUP_PID_INVALID");
  const location = `/proc/${pid}`;
  const info = lstatSync(location);
  assert.equal(info.uid, __PKT_SERVICE_UID__, "__PKT_LABEL_UPPER___STARTUP_PROCESS_UID_CHANGED");
  const stat = readFileSync(location + "/stat", "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
  assert(!["Z", "X"].includes(fields[0]), "__PKT_LABEL_UPPER___STARTUP_PROCESS_NOT_LIVE");
  const status = Object.fromEntries(readFileSync(location + "/status", "utf8").split("\n").filter((line) => line.includes(":")).map((line) => { const i = line.indexOf(":"); return [line.slice(0, i), line.slice(i + 1).trim()]; }));
  assert(status.Uid.split(/\s+/).every((value) => value === "__PKT_SERVICE_UID__"), "__PKT_LABEL_UPPER___STARTUP_PROCESS_UID_CHANGED");
  assert(status.Gid.split(/\s+/).every((value) => value === "__PKT_SERVICE_GID__"), "__PKT_LABEL_UPPER___STARTUP_PROCESS_GID_CHANGED");
  assert.equal(status.NoNewPrivs, "1", "__PKT_LABEL_UPPER___STARTUP_NO_NEW_PRIVILEGES_CHANGED");
  assert.equal(status.CapEff, "0000000000000000", "__PKT_LABEL_UPPER___STARTUP_EFFECTIVE_CAPABILITIES_CHANGED");
  assert.equal(status.CapBnd, "0000000000000000", "__PKT_LABEL_UPPER___STARTUP_CAPABILITY_BOUND_CHANGED");
  assert.equal(realpathSync(location + "/exe"), realpathSync(node), "__PKT_LABEL_UPPER___STARTUP_EXECUTABLE_CHANGED");
  const args = readFileSync(location + "/cmdline", "utf8").split("\0").filter(Boolean);
  assert.equal(args[args.indexOf("--profile") + 1], "production", "__PKT_LABEL_UPPER___STARTUP_PROFILE_CHANGED");
  assert.equal(args[args.indexOf("--config") + 1], configurationPath, "__PKT_LABEL_UPPER___STARTUP_CONFIG_ARGUMENT_CHANGED");
  assert(args.some((arg) => arg.startsWith(runtime + "/")), "__PKT_LABEL_UPPER___STARTUP_RUNTIME_ARGUMENT_CHANGED");
  return { name, pid, uid: __PKT_SERVICE_UID__, gid: __PKT_SERVICE_GID__, parentPid: Number(fields[1]), startTime: fields[19], executable: realpathSync(location + "/exe") };
}

async function loadCatalogReader() {
  for (const relative of ["maintenance/maintenance-common.mjs", "maintenance/workspace-grant.mjs", "maintenance/raw-copy-recovery.mjs", "s0-db/read-s0-db.mjs"]) file(operations + "/" + relative, 0);
  return import(pathToFileURL(operations + "/maintenance/maintenance-common.mjs").href);
}

const startupReadyBudgetMs = __PKT_STARTUP_READY_BUDGET_MS__;

function startupFailureEvents(records) {
  const nonFatal = new Set(["memory.embedding_catch_up_failed", "magpie-models.discovery_failed"]);
  return records.filter((item) => !nonFatal.has(item.event) && /(?:failed|failure|error|timeout|lost|quarantined|child_exit|child_error|retryable)/i.test(String(item.event))).map((item) => String(item.event));
}

function startupReadiness(journal, budgetMs) {
  const timed = journal.map((entry) => { let message = null; try { message = JSON.parse(entry.MESSAGE); } catch {} return message && typeof message === "object" ? { message, at: Number(entry.__REALTIME_TIMESTAMP) / 1000 } : null; }).filter(Boolean);
  const spawned = timed.filter(({ message }) => message.event === "pair.child_spawned");
  const ready = ["agent-service", "execution-worker"].map((component) => timed.filter(({ message }) => message.component === component && message.event === "service.ready"));
  assert(spawned.length === 2 && ready.every((items) => items.length === 1) && [...spawned, ...ready.flat()].every(({ at }) => Number.isFinite(at) && at > 0), "__PKT_LABEL_UPPER___STARTUP_READY_TIMES_MISSING");
  const startedAt = Math.min(...spawned.map(({ at }) => at));
  const readyMs = Math.round(Math.max(...ready.map(([item]) => item.at)) - startedAt);
  assert(readyMs >= 0 && readyMs <= budgetMs, "__PKT_LABEL_UPPER___STARTUP_READY_TOO_SLOW:" + readyMs);
  return { startupReadyMs: readyMs, startupReadyBudgetMs: budgetMs };
}

async function inspect(mode, invocationId, generation) {
  const handover = mode === "--handover";
  assert.equal(process.platform, "linux", "__PKT_LABEL_UPPER___STARTUP_LINUX_REQUIRED");
  assert.equal(hostname(), "__PKT_HOSTNAME__", "__PKT_LABEL_UPPER___STARTUP_HOST_CHANGED");
  assert.equal(process.getuid(), __PKT_SERVICE_UID__, "__PKT_LABEL_UPPER___STARTUP_UID_CHANGED");
  assert.equal(process.getgid(), __PKT_SERVICE_GID__, "__PKT_LABEL_UPPER___STARTUP_GID_CHANGED");
  assert.equal(process.umask(), 0o022, "__PKT_LABEL_UPPER___STARTUP_UMASK_CHANGED");
  assert.equal(process.env.HOME, stateRoot, "__PKT_LABEL_UPPER___STARTUP_HOME_CHANGED");
  assert.equal(process.env.PATH, "/opt/himawari/node/bin:/usr/bin:/bin", "__PKT_LABEL_UPPER___STARTUP_PATH_CHANGED");
  assert(!Object.hasOwn(process.env, "HIMAWARI_RUNTIME_PROTECTION_FILE"), "__PKT_LABEL_UPPER___STARTUP_PROTECTION_ENV_PRESENT");
  assert(!Object.hasOwn(process.env, "TMPDIR"), "__PKT_LABEL_UPPER___STARTUP_TMPDIR_PRESENT");
  assert.equal(realpathSync(process.execPath), node, "__PKT_LABEL_UPPER___STARTUP_NODE_CHANGED");
  assert.equal(hash(file(node, 0)), "__PKT_NODE_SHA256__", "__PKT_LABEL_UPPER___STARTUP_NODE_BYTES_CHANGED");
  const bindingBytes = file(operations + "/inputs/bindings.json", 0);
  const binding = JSON.parse(bindingBytes);
  assert.equal(binding.schemaVersion, "himawari.__PKT_LABEL__-change-bindings.v1", "__PKT_LABEL_UPPER___STARTUP_BINDING_SCHEMA_CHANGED");
  assert.equal(binding.status, "frozen-approved", "__PKT_LABEL_UPPER___STARTUP_FROZEN_APPROVAL_REQUIRED");
  assert(binding.approvals.packageRef, "__PKT_LABEL_UPPER___STARTUP_APPROVAL_BINDING_REQUIRED");
  assert.deepEqual(Object.keys(binding.authority).sort(), ["deploymentId", "ownerId", "agentId", "status", "authorityEpoch", "fencingToken"].sort(), "__PKT_LABEL_UPPER___STARTUP_S0_AUTHORITY_SHAPE_CHANGED");
  for (const key of ["deploymentId", "ownerId", "agentId"]) assert.equal(binding.authority[key], binding.identity[key], "__PKT_LABEL_UPPER___STARTUP_S0_AUTHORITY_IDENTITY_CHANGED");
  assert.equal(binding.authority.status, "active", "__PKT_LABEL_UPPER___STARTUP_S0_AUTHORITY_NOT_ACTIVE");
  for (const key of ["authorityEpoch", "fencingToken"]) assert(Number.isSafeInteger(binding.authority[key]) && binding.authority[key] > 0, "__PKT_LABEL_UPPER___STARTUP_S0_AUTHORITY_NUMBER_INVALID");
  assert.equal(binding.paths.newPrefix, path.dirname(path.dirname(runtime)), "__PKT_LABEL_UPPER___STARTUP_PREFIX_CHANGED");
  assert.equal(binding.paths.stateRoot, stateRoot, "__PKT_LABEL_UPPER___STARTUP_STATE_ROOT_CHANGED");
  assert.equal(binding.paths.config, configurationPath, "__PKT_LABEL_UPPER___STARTUP_CONFIG_PATH_CHANGED");
  assert.equal(binding.service.pairSupervisor, "__PKT_OLD_OPERATIONS__/pair-supervisor.mjs", "__PKT_LABEL_UPPER___STARTUP_PAIR_PATH_CHANGED");
  const originalBytes = file(evidenceRoot + "/original-config.json", __PKT_SERVICE_UID__, 0o600);
  assert.equal(hash(originalBytes), binding.service.oldConfigSha256, "__PKT_LABEL_UPPER___STARTUP_ORIGINAL_CONFIG_CHANGED");
  const configurationBytes = file(configurationPath, __PKT_SERVICE_UID__, 0o600);
  const original = JSON.parse(originalBytes);
  const current = JSON.parse(configurationBytes);
  assert(!Object.hasOwn(binding, "configurationChange"), "__PKT_LABEL_UPPER___STARTUP_CONFIGURATION_CHANGE_NOT_ALLOWED");
  const catalogReader = await loadCatalogReader();
  const authorityAtStop = handover ? binding.authority : catalogReader.withAuthorityAtStop(binding).authority;
  catalogReader.requireAppliedConfigurationStage(original, catalogReader.staticRootConfiguration(original), current);
  assert(!Object.hasOwn(current, "capabilityDeployment"), "__PKT_LABEL_UPPER___STARTUP_CAPABILITY_MANIFEST_PRESENT");
  const staticRootAuthorization = JSON.parse(file(evidenceRoot + "/s7-static-root-authorization.json", __PKT_SERVICE_UID__, 0o600));
  assert(staticRootAuthorization.passed === true && staticRootAuthorization.configurationSha256 === catalogReader.staticRootConfigurationSha256(binding), "__PKT_LABEL_UPPER___STARTUP_STATIC_ROOT_CONFIGURATION_NOT_VERIFIED");
  assert.equal(original.runPolicy.coding.grantId, binding.workspace.grantId, "__PKT_LABEL_UPPER___STARTUP_ORIGINAL_GRANT_ID_CHANGED");
  const frozen = catalogReader.readFrozenS0();
  const preupgrade = JSON.parse(file(evidenceRoot + "/s7-preupgrade-authorization.json", __PKT_SERVICE_UID__, 0o600));
  assert.equal(preupgrade.schemaVersion, "himawari.__PKT_LABEL__-change-preupgrade-authorization.v1", "__PKT_LABEL_UPPER___STARTUP_PREUPGRADE_AUTHORIZATION_SCHEMA_CHANGED");
  assert.equal(preupgrade.passed, true, "__PKT_LABEL_UPPER___STARTUP_PREUPGRADE_AUTHORIZATION_FAILED");
  assert.equal(preupgrade.configurationSha256, hash(originalBytes), "__PKT_LABEL_UPPER___STARTUP_PREUPGRADE_CONFIGURATION_CHANGED");
  assert.equal(preupgrade.s0ReadbackSha256, frozen.sha256, "__PKT_LABEL_UPPER___STARTUP_PREUPGRADE_S0_CHANGED");
  assert.deepEqual(preupgrade.authorization, frozen.s0.authorization, "__PKT_LABEL_UPPER___STARTUP_PREUPGRADE_AUTHORIZATION_CHANGED");
  const platform = await import(pathToFileURL(runtime + "/node_modules/@himawari-agent/platform-node/dist/index.js").href);
  const catalog = catalogReader.readPostSwitchAuthorization(binding);
  assert.equal(catalog.configurationSha256, hash(configurationBytes), "__PKT_LABEL_UPPER___STARTUP_CATALOG_CONFIG_CHANGED");
  assert.deepEqual(catalog.authorization.directoryGrants, frozen.s0.authorization.directoryGrants, "__PKT_LABEL_UPPER___STARTUP_DIRECTORY_GRANTS_CHANGED");
  const preflight = { schemaVersion: "himawari.__PKT_LABEL__-change-startup-preflight.v1", passed: true, checkedAt: new Date().toISOString(), configurationSha256: hash(configurationBytes), catalog };
  if (mode === "--preflight") {
    assert.deepEqual(catalog.authority, authorityAtStop, "__PKT_LABEL_UPPER___STARTUP_PRESWITCH_DB_AUTHORITY_CHANGED");
    return preflight;
  }
  assert(/^[a-f0-9]{32}$/.test(invocationId), "__PKT_LABEL_UPPER___STARTUP_INVOCATION_INVALID");
  const journal = readFileSync(0, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  assert(journal.every((item) => item._SYSTEMD_INVOCATION_ID === invocationId), "__PKT_LABEL_UPPER___STARTUP_JOURNAL_INVOCATION_CHANGED");
  const readiness = handover ? { generation } : startupReadiness(journal, startupReadyBudgetMs);
  const records = journal.map((item) => { try { return JSON.parse(item.MESSAGE); } catch { return null; } }).filter((item) => item && typeof item === "object");
  assert.deepEqual(startupFailureEvents(records), [], "__PKT_LABEL_UPPER___STARTUP_FAILURE_EVENT_OBSERVED");
  const configuration = await new platform.JsonFileConfigurationPort(configurationPath).load();
  assert.equal(configuration.stateRoot, stateRoot, "__PKT_LABEL_UPPER___STARTUP_LOADED_STATE_ROOT_CHANGED");
  const layout = { root: stateRoot, data: stateRoot + "/data", runtime: configuration.runtimeDirectory, cache: stateRoot + "/cache", payloadCiphertext: stateRoot + "/data/payload-ciphertext", authorityFile: stateRoot + "/authority.json", agentServiceBootBindingFile: configuration.runtimeDirectory + "/agent-service.boot.json" };
  const [authority, agent, worker] = await Promise.all([platform.readAuthorityFile(layout), platform.readAgentServiceBootBinding(layout), platform.readWorkerServiceBootBinding(layout)]);
  assert.equal(authority.status, "active", "__PKT_LABEL_UPPER___STARTUP_AUTHORITY_NOT_ACTIVE");
  assert.equal(authority.authorityEpoch, authorityAtStop.authorityEpoch, "__PKT_LABEL_UPPER___STARTUP_AUTHORITY_EPOCH_CHANGED");
  assert(Number.isSafeInteger(authority.fencingToken) && authority.fencingToken > authorityAtStop.fencingToken, "__PKT_LABEL_UPPER___STARTUP_NEW_LEASE_FENCE_REQUIRED");
  assert.deepEqual(catalog.authority, { deploymentId: authority.id, ownerId: authority.ownerId, agentId: authority.agentId, status: authority.status, authorityEpoch: authority.authorityEpoch, fencingToken: authority.fencingToken }, "__PKT_LABEL_UPPER___STARTUP_LIVE_DB_AUTHORITY_CHANGED");
  for (const value of [authority, agent, worker]) {
    assert.equal(value.deploymentId ?? value.id, binding.identity.deploymentId, "__PKT_LABEL_UPPER___STARTUP_DEPLOYMENT_CHANGED");
    assert.equal(value.ownerId, binding.identity.ownerId, "__PKT_LABEL_UPPER___STARTUP_OWNER_CHANGED");
    assert.equal(value.agentId, binding.identity.agentId, "__PKT_LABEL_UPPER___STARTUP_AGENT_CHANGED");
    assert.equal(value.authorityEpoch, authority.authorityEpoch, "__PKT_LABEL_UPPER___STARTUP_BOOT_EPOCH_MISMATCH");
    assert.equal(value.fencingToken, authority.fencingToken, "__PKT_LABEL_UPPER___STARTUP_BOOT_FENCE_MISMATCH");
  }
  assert.equal(agent.workerInstanceId, worker.workerInstanceId, "__PKT_LABEL_UPPER___STARTUP_WORKER_INSTANCE_MISMATCH");
  assert.equal(agent.workerBootId, worker.workerBootId, "__PKT_LABEL_UPPER___STARTUP_WORKER_BOOT_MISMATCH");
  assert.equal(agent.agentServiceInstanceId, "agent-service:" + configuration.deploymentId, "__PKT_LABEL_UPPER___STARTUP_AGENT_INSTANCE_CHANGED");
  assert.equal(worker.workerInstanceId, "execution-worker:" + configuration.deploymentId, "__PKT_LABEL_UPPER___STARTUP_WORKER_INSTANCE_CHANGED");
  const agentReady = records.filter((item) => item.component === "agent-service" && item.event === "service.ready");
  const workerReady = records.filter((item) => item.component === "execution-worker" && item.event === "service.ready");
  assert.equal(agentReady.length, 1, "__PKT_LABEL_UPPER___STARTUP_AGENT_READY_MISSING_OR_REPEATED");
  assert.equal(workerReady.length, 1, "__PKT_LABEL_UPPER___STARTUP_WORKER_READY_MISSING_OR_REPEATED");
  for (const value of [agentReady[0], workerReady[0]]) {
    assert.equal(value.deploymentId, configuration.deploymentId, "__PKT_LABEL_UPPER___STARTUP_READY_DEPLOYMENT_CHANGED");
    assert.equal(value.authorityEpoch, authority.authorityEpoch, "__PKT_LABEL_UPPER___STARTUP_READY_EPOCH_CHANGED");
    assert.equal(value.fencingToken, authority.fencingToken, "__PKT_LABEL_UPPER___STARTUP_READY_FENCE_CHANGED");
  }
  assert.equal(agentReady[0].workerSchemaVersion, "execution.v2", "__PKT_LABEL_UPPER___STARTUP_HANDSHAKE_SCHEMA_CHANGED");
  assert.equal(workerReady[0].schemaVersion, "execution.v2", "__PKT_LABEL_UPPER___STARTUP_WORKER_SCHEMA_CHANGED");
  assert.equal(workerReady[0].adapterRegistry, "tools-disabled", "__PKT_LABEL_UPPER___STARTUP_WORKER_REGISTRY_CHANGED");
  assert.equal(agentReady[0].publicMode, configuration.publicMode, "__PKT_LABEL_UPPER___STARTUP_PUBLIC_MODE_CHANGED");
  assert.equal(agentReady[0].modelPath, "pi-production", "__PKT_LABEL_UPPER___STARTUP_MODEL_PATH_CHANGED");
  assert.equal(agentReady[0].memoryPath, "memory-engine-production", "__PKT_LABEL_UPPER___STARTUP_MEMORY_PATH_CHANGED");
  const spawned = records.filter((item) => item.event === "pair.child_spawned");
  assert.deepEqual(spawned.map((item) => item.name), ["worker", "agent"], "__PKT_LABEL_UPPER___STARTUP_PAIR_CHILDREN_CHANGED");
  assert.equal(spawned[0].pairRunId, spawned[1].pairRunId, "__PKT_LABEL_UPPER___STARTUP_PAIR_RUN_MISMATCH");
  const processes = spawned.map((item) => processRecord(item.pid, item.name));
  const mainPid = Number(execFileSync("/usr/bin/systemctl", ["show", "himawari-prod.service", "--property=MainPID", "--value"], { encoding: "utf8", timeout: 5000 }).trim());
  assert(mainPid > 1 && processes.every((item) => item.parentPid === mainPid), "__PKT_LABEL_UPPER___STARTUP_PAIR_PARENT_MISMATCH");
  const mainArgs = readFileSync(`/proc/${mainPid}/cmdline`, "utf8").split("\0").filter(Boolean);
  if (handover) {
    assert(mainArgs.includes("--handover-file") && spawned.every((item) => item.generation === generation && item.prefix === binding.paths.newPrefix), "__PKT_LABEL_UPPER___STARTUP_HANDOVER_GENERATION_CHANGED");
  } else {
    assert(mainArgs.includes(operations + "/pair-supervisor.mjs"), "__PKT_LABEL_UPPER___STARTUP_SUPERVISOR_PATH_CHANGED");
    assert.equal(mainArgs[mainArgs.indexOf("--prefix") + 1], binding.paths.newPrefix, "__PKT_LABEL_UPPER___STARTUP_SUPERVISOR_PREFIX_CHANGED");
  }
  assert.equal(realpathSync(`/proc/${mainPid}/exe`), realpathSync(node), "__PKT_LABEL_UPPER___STARTUP_SUPERVISOR_EXECUTABLE_CHANGED");
  const agentPid = processes.find((item) => item.name === "agent").pid;
  const socketInodes = new Set(readdirSync(`/proc/${agentPid}/fd`).map((entry) => { try { return /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${agentPid}/fd/${entry}`))?.[1]; } catch { return undefined; } }).filter(Boolean));
  const listeners = [];
  if (configuration.http.listenSocketPath !== undefined) {
    const door = lstatSync(configuration.http.listenSocketPath);
    assert(door.isSocket() && door.uid === __PKT_SERVICE_UID__ && (door.mode & 0o7777) === 0o600, "__PKT_LABEL_UPPER___STARTUP_HTTP_SOCKET_CHANGED");
    for (const line of readFileSync("/proc/net/unix", "utf8").trim().split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields[3] === "00010000" && fields[7] === configuration.http.listenSocketPath)
        listeners.push({ source: "/proc/net/unix", path: fields[7], uid: door.uid, inode: fields[6] });
    }
    assert(listeners.length > 0 && listeners.every((item) => socketInodes.has(item.inode)), "__PKT_LABEL_UPPER___STARTUP_LISTENER_NOT_OWNED_SOCKET");
  } else {
    assert(["127.0.0.1", "::1"].includes(configuration.http.listenHost), "__PKT_LABEL_UPPER___STARTUP_HTTP_NOT_LOOPBACK");
    for (const source of ["/proc/net/tcp", "/proc/net/tcp6"])
      for (const line of readFileSync(source, "utf8").trim().split("\n").slice(1)) {
        const fields = line.trim().split(/\s+/);
        const [address, port] = fields[1].split(":");
        if (fields[3] === "0A" && parseInt(port, 16) === configuration.http.listenPort)
          listeners.push({ source, address, port: configuration.http.listenPort, uid: Number(fields[7]), inode: fields[9] });
      }
    assert(listeners.length > 0 && listeners.every((item) => ["0100007F", "00000000000000000000000001000000"].includes(item.address) && item.uid === __PKT_SERVICE_UID__ && socketInodes.has(item.inode)), "__PKT_LABEL_UPPER___STARTUP_LISTENER_NOT_OWNED_LOOPBACK");
  }
  const socket = lstatSync(configuration.runtimeDirectory + "/execution.sock");
  assert(socket.isSocket() && socket.uid === __PKT_SERVICE_UID__ && socket.gid === __PKT_SERVICE_GID__ && (socket.mode & 0o7777) === 0o600, "__PKT_LABEL_UPPER___STARTUP_EXECUTION_SOCKET_CHANGED");
  return { schemaVersion: "himawari.__PKT_LABEL__-change-startup-verification.v1", passed: true, checkedAt: new Date().toISOString(), scope: "startup-readback-only-no-paid-request", configurationSha256: hash(configurationBytes), invocationId, pairRunId: spawned[0].pairRunId, mainPid, processes, authority: { ...authority, deploymentId: authority.id }, currentEpoch: authority.authorityEpoch, currentFencingToken: authority.fencingToken, agentBinding: agent, workerBinding: worker, agentReady: agentReady[0], workerReady: workerReady[0], ...readiness, listeners, catalog, actualSystemdCrashRestartVerified: false };
}

try {
  assert(["--preflight", "--startup", "--handover"].includes(process.argv[2]), "__PKT_LABEL_UPPER___STARTUP_MODE_REQUIRED");
  assert.equal(process.argv.length, { "--preflight": 3, "--startup": 4, "--handover": 5 }[process.argv[2]], "__PKT_LABEL_UPPER___STARTUP_ARGUMENTS_CHANGED");
  if (process.argv[2] === "--handover") assert(/^[0-9a-f-]{36}$/.test(process.argv[4]), "__PKT_LABEL_UPPER___STARTUP_GENERATION_INVALID");
  process.stdout.write(JSON.stringify(await inspect(process.argv[2], process.argv[3], process.argv[4])) + "\n");
} catch (error) {
  const first = typeof error?.message === "string" ? error.message.split("\n")[0] : "__PKT_LABEL_UPPER___STARTUP_INSPECTION_FAILED";
  const named = /^__PKT_LABEL_UPPER___[A-Z0-9_]+(?::[A-Za-z0-9._-]+)?$/.test(first);
  const code = named ? first : "__PKT_LABEL_UPPER___STARTUP_INSPECTION_FAILED";
  const frames = typeof error?.stack === "string" ? error.stack.split("\n").filter((line) => line.trimStart().startsWith("at ")).slice(0, 3).map((line) => line.trim().slice(0, 200)) : [];
  const detail = named ? {} : { errorName: String(error?.name ?? typeof error).slice(0, 80), errorCode: typeof error?.code === "string" ? error.code.slice(0, 80) : undefined, errorMessage: first.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>").replace(/[A-Za-z0-9_+\/=-]{24,}/g, (token) => (token.startsWith("/") ? token : "<redacted>")).slice(0, 300), frames };
  process.stderr.write(JSON.stringify({ passed: false, code, ...detail }) + "\n");
  process.exitCode = 1;
}
