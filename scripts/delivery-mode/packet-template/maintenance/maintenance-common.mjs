import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, lstatSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { hostname } from "node:os";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { fixed, openReadonly, readDirectoryGrants, readExistingWorkspace, one, canonicalJson, historyDigests } from "../s0-db/read-s0-db.mjs";
import { validateWorkspacePlan, verifyExistingGrant, verifyWorkspaceIdentity } from "./workspace-grant.mjs";

export const operations = "/opt/himawari/operations/__PKT_LABEL__-__PKT_DATE_COMPACT__";
export const evidenceRoot = "/var/lib/himawari/__PKT_LABEL__-__PKT_DATE_COMPACT__-evidence";
export const oldPrefix = "__PKT_OLD_PREFIX__";
export const newPrefix = "/opt/himawari/releases/__PKT_DATE__-__PKT_LABEL__";
export const oldStaticRoot = `${oldPrefix}/share/control-center`;
const sqliteDriverRoot = `${newPrefix}/lib/himawari-agent`;
export const node = "/opt/himawari/node/bin/node";
export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function safeFile(filename, owners = [0, fixed.uid]) {
  const info = lstatSync(filename);
  assert(info.isFile() && !info.isSymbolicLink() && owners.includes(info.uid) && !(info.mode & 0o022) && realpathSync(filename) === filename, "__PKT_LABEL_UPPER___MAINTENANCE_FILE_UNSAFE");
  return info;
}

function jsonFile(filename) {
  safeFile(filename);
  return JSON.parse(readFileSync(filename, "utf8"));
}

export function sqliteDriver() {
  const require = createRequire(`${sqliteDriverRoot}/package.json`);
  return require(`${sqliteDriverRoot}/node_modules/better-sqlite3`);
}

export function readFrozenS0() {
  const filename = `${operations}/inputs/s0-db-readback.json`;
  const bytes = readFileSync(filename);
  safeFile(filename);
  return { s0: JSON.parse(bytes), sha256: sha(bytes) };
}

function readAuthorizationState(binding) {
  const plan = validateWorkspacePlan(binding.workspace);
  const { s0: frozen, sha256: s0Sha256 } = readFrozenS0();
  assert.equal(safeFile(fixed.configuration, [fixed.uid]).mode & 0o777, 0o600, "__PKT_LABEL_UPPER___MAINTENANCE_CONFIG_MODE_INVALID");
  const configurationBytes = readFileSync(fixed.configuration);
  const configuration = JSON.parse(configurationBytes);
  const stage = configurationStage(readOriginalConfiguration(binding), configuration);
  assert(stage === "original" ? sha(configurationBytes) === binding.service.oldConfigSha256 : sha(configurationBytes) === staticRootConfigurationSha256(binding), "__PKT_LABEL_UPPER___MAINTENANCE_CONFIG_BYTES_CHANGED");
  assert.equal(configuration.runPolicy?.coding?.grantId, plan.grantId, "__PKT_LABEL_UPPER___MAINTENANCE_CONFIG_GRANT_CHANGED");
  const database = openReadonly(sqliteDriverRoot, fixed.database);
  try {
    database.exec("BEGIN");
    const authorization = { directoryGrants: readDirectoryGrants(database, configuration, readExistingWorkspace(plan.canonicalPath)) };
    verifyExistingGrant(authorization.directoryGrants, frozen.authorization.directoryGrants, plan);
    const authorityRow = one(database, "SELECT id,status,authority_epoch,fencing_token FROM deployments WHERE id=? AND owner_id=? AND agent_id=?", [binding.identity.deploymentId, binding.identity.ownerId, binding.identity.agentId]);
    const authority = { deploymentId: authorityRow.id, ownerId: binding.identity.ownerId, agentId: binding.identity.agentId, status: authorityRow.status, authorityEpoch: authorityRow.authority_epoch, fencingToken: authorityRow.fencing_token };
    assert.deepEqual({ ...authority, fencingToken: binding.authority.fencingToken }, binding.authority, "__PKT_LABEL_UPPER___MAINTENANCE_AUTHORITY_CHANGED");
    assert(Number.isSafeInteger(authority.fencingToken) && authority.fencingToken >= binding.authority.fencingToken, "__PKT_LABEL_UPPER___MAINTENANCE_AUTHORITY_CHANGED");
    database.exec("COMMIT");
    const workspace = verifyWorkspaceIdentity(readExistingWorkspace(plan.canonicalPath), frozen.workspace, plan);
    return { frozen, s0Sha256, authority, authorization, workspace, configurationSha256: sha(configurationBytes) };
  } finally {
    database.close();
  }
}

function upgradeAuthorization(current) {
  assert.deepEqual(current.authorization, current.frozen.authorization, "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_AUTHORIZATION_CHANGED");
  return { schemaVersion: "himawari.__PKT_LABEL__-change-preupgrade-authorization.v1", passed: true, checkedAt: new Date().toISOString(), configurationSha256: current.configurationSha256, s0ReadbackSha256: current.s0Sha256, authorization: current.authorization, workspace: current.workspace };
}

export function readLiveUpgradeAuthorization(binding) {
  return upgradeAuthorization(readAuthorizationState(binding));
}

export function readPostSwitchAuthorization(binding) {
  const current = readAuthorizationState(binding);
  assert.equal(current.configurationSha256, staticRootConfigurationSha256(binding), "__PKT_LABEL_UPPER___MAINTENANCE_POST_SWITCH_CONFIG_CHANGED");
  return { schemaVersion: "himawari.__PKT_LABEL__-change-post-switch-authorization.v1", passed: true, checkedAt: new Date().toISOString(), configurationSha256: current.configurationSha256, s0ReadbackSha256: current.s0Sha256, authority: current.authority, authorization: current.authorization, workspace: current.workspace };
}

export const approvedModelRef = "__PKT_MODEL_REF__";
const originalModelLimits = Object.freeze({ contextWindow: __PKT_ORIGINAL_CONTEXT_WINDOW__, maxTokens: __PKT_ORIGINAL_MAX_TOKENS__ });
export const approvedModelLimits = Object.freeze({ contextWindow: __PKT_TARGET_CONTEXT_WINDOW__, maxTokens: __PKT_TARGET_MAX_TOKENS__ });
const originalPublicFetchBytes = __PKT_ORIGINAL_PUBLIC_FETCH_BYTES__;
export const approvedPublicFetchBytes = __PKT_TARGET_PUBLIC_FETCH_BYTES__;
export const approvedEmbeddingDescriptor = Object.freeze(__PKT_TARGET_EMBEDDING_JSON__);
export const approvedSpeech = Object.freeze(__PKT_TARGET_SPEECH_JSON__);
export const approvedVoiceCall = Object.freeze(__PKT_TARGET_VOICE_CALL_JSON__);
export const approvedRunPolicyAdditions = Object.freeze(__PKT_TARGET_RUN_POLICY_JSON__);
export const approvedSecretReferences = Object.freeze(__PKT_TARGET_SECRET_REFERENCES_JSON__);
export const approvedHttpSocket = __PKT_TARGET_HTTP_SOCKET_JSON__;
export const approvedRuntimeDirectory = __PKT_TARGET_RUNTIME_DIRECTORY_JSON__;

function applyApprovedEmbedding(configuration) {
  if (approvedEmbeddingDescriptor === null) return;
  const positions = Array.isArray(configuration.modelDescriptors) ? configuration.modelDescriptors.flatMap((entry, index) => (entry?.role === "embedding" ? [index] : [])) : [];
  assert(positions.length === 1 && configuration.memory && typeof configuration.memory === "object", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_EMBEDDING_DESCRIPTOR_CHANGED");
  configuration.modelDescriptors[positions[0]] = structuredClone(approvedEmbeddingDescriptor);
  configuration.memory.dimensions = approvedEmbeddingDescriptor.dimensions;
  delete configuration.memory.minimumSimilarity;
}

export function withoutRetiredConfiguration(configuration) {
  const retired = __PKT_RETIRED_CONFIGURATION_JSON__;
  const removed = [];
  for (const [path, keys] of Object.entries(retired)) {
    const section = path.split(".").reduce((value, key) => (value && typeof value === "object" ? value[key] : undefined), configuration);
    if (!section || typeof section !== "object") continue;
    for (const key of keys) {
      if (!Object.hasOwn(section, key)) continue;
      delete section[key];
      removed.push(`${path}.${key}`);
    }
  }
  return removed;
}

function builtInIdentityConfiguration(configuration) {
  const identity = configuration.identity;
  if (identity === undefined) return;
  assert(identity && typeof identity === "object" && identity.recentAuthentication && typeof identity.recentAuthentication === "object", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_IDENTITY_CHANGED");
  const csrfRef = identity.csrf?.keySecretRef;
  const bootstrapRef = identity.bootstrap?.tokenSecretRef;
  configuration.identity = { kind: "built-in", recentAuthentication: structuredClone(identity.recentAuthentication) };
  configuration.secretReferences = (configuration.secretReferences ?? []).flatMap((entry) => {
    if (entry?.purpose === "identity-bootstrap" && entry.ref === bootstrapRef) return [];
    if (entry?.purpose === "identity-csrf" && entry.ref === csrfRef) return [{ ...entry, purpose: "thread-search" }];
    return [entry];
  });
}

function withoutUnusedModelSecrets(configuration) {
  if (!Array.isArray(configuration.secretReferences)) return;
  const used = new Set();
  const collect = (value) => {
    if (typeof value === "string") used.add(value);
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  const { secretReferences, ...rest } = configuration;
  collect(rest);
  configuration.secretReferences = secretReferences.filter((entry) => entry?.purpose !== "model-provider" || used.has(entry.ref));
}

export function staticRootConfiguration(original) {
  assert(original.http && typeof original.http === "object" && (original.http.staticRoot ?? oldStaticRoot) === oldStaticRoot, "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_STATIC_ROOT_CHANGED");
  const models = Array.isArray(original.modelDescriptors) ? original.modelDescriptors.filter((entry) => entry?.ref === approvedModelRef) : [];
  assert(models.length === 1 && Object.entries(originalModelLimits).every(([key, value]) => models[0][key] === value), "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_MODEL_DESCRIPTOR_CHANGED");
  assert(!Object.hasOwn(original, "budgets"), "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_BUDGETS_PRESENT");
  assert.equal(original.runPolicy?.publicFetch?.maximumBytes, originalPublicFetchBytes, "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_PUBLIC_FETCH_CHANGED");
  const configuration = structuredClone(original);
  withoutRetiredConfiguration(configuration);
  builtInIdentityConfiguration(configuration);
  delete configuration.capabilityDeployment;
  delete configuration.http.staticRoot;
  Object.assign(configuration.modelDescriptors.find((entry) => entry?.ref === approvedModelRef), approvedModelLimits);
  configuration.runPolicy.publicFetch.maximumBytes = approvedPublicFetchBytes;
  applyApprovedEmbedding(configuration);
  if (approvedSpeech !== null) configuration.speech = structuredClone(approvedSpeech);
  if (approvedVoiceCall !== null) configuration.voiceCall = structuredClone(approvedVoiceCall);
  for (const [key, value] of Object.entries(approvedRunPolicyAdditions)) configuration.runPolicy[key] = structuredClone(value);
  if (approvedHttpSocket !== null) {
    delete configuration.http.listenHost;
    delete configuration.http.listenPort;
    configuration.http.listenSocketPath = approvedHttpSocket;
  }
  if (approvedRuntimeDirectory !== null) configuration.runtimeDirectory = approvedRuntimeDirectory;
  for (const secret of approvedSecretReferences) configuration.secretReferences = [...(configuration.secretReferences ?? []).filter((entry) => entry?.ref !== secret.ref), structuredClone(secret)];
  withoutUnusedModelSecrets(configuration);
  return configuration;
}

export function requireAppliedConfigurationStage(original, applied, current) {
  const expected = canonicalJson(applied) === canonicalJson(original) ? "original" : "static-root";
  assert.equal(configurationStage(original, current), expected, "__PKT_LABEL_UPPER___MAINTENANCE_CONFIG_STAGE_CHANGED");
  return expected;
}

export function staticRootConfigurationBytes(original) {
  return Buffer.from(JSON.stringify(staticRootConfiguration(original), null, 2) + "\n");
}

export function configurationStage(original, current) {
  if (canonicalJson(current) === canonicalJson(original)) return "original";
  assert.deepEqual(current, staticRootConfiguration(original), "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED");
  return "static-root";
}

export function readOriginalConfiguration(binding) {
  const originalPath = `${evidenceRoot}/original-config.json`;
  safeFile(originalPath, [fixed.uid]);
  const bytes = readFileSync(originalPath);
  assert.equal(sha(bytes), binding.service.oldConfigSha256, "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_CONFIG_CHANGED");
  return JSON.parse(bytes);
}

export function staticRootConfigurationSha256(binding) {
  return sha(staticRootConfigurationBytes(readOriginalConfiguration(binding)));
}

export function loadBinding() {
  assert.equal(process.getuid(), fixed.uid, "__PKT_LABEL_UPPER___MAINTENANCE_ACTOR_INVALID");
  assert.equal(process.getgid(), fixed.gid, "__PKT_LABEL_UPPER___MAINTENANCE_ACTOR_INVALID");
  assert.equal(hostname(), "__PKT_HOSTNAME__", "__PKT_LABEL_UPPER___MAINTENANCE_HOST_INVALID");
  assert.equal(realpathSync(process.execPath), node, "__PKT_LABEL_UPPER___MAINTENANCE_NODE_INVALID");
  assert.equal(sha(readFileSync(node)), "__PKT_NODE_SHA256__", "__PKT_LABEL_UPPER___MAINTENANCE_NODE_CHANGED");
  assert.equal(process.env.HOME, fixed.stateRoot, "__PKT_LABEL_UPPER___MAINTENANCE_HOME_INVALID");
  assert.equal(process.env.PATH, "/opt/himawari/node/bin:/usr/bin:/bin", "__PKT_LABEL_UPPER___MAINTENANCE_PATH_INVALID");
  assert.equal(process.umask(), 0o022, "__PKT_LABEL_UPPER___MAINTENANCE_UMASK_INVALID");
  assert(!Object.hasOwn(process.env, "TMPDIR"), "__PKT_LABEL_UPPER___MAINTENANCE_TMPDIR_UNEXPECTED");
  const binding = jsonFile(`${operations}/inputs/bindings.json`);
  assert.equal(binding.status, "frozen-approved", "__PKT_LABEL_UPPER___MAINTENANCE_PACKAGE_NOT_FROZEN");
  assert(typeof binding.approvals.packageRef === "string" && binding.approvals.packageRef.length > 0 && !binding.approvals.packageRef.startsWith("S0_DB:"), "__PKT_LABEL_UPPER___MAINTENANCE_APPROVAL_REQUIRED");
  assert(!Object.hasOwn(binding, "configurationChange"), "__PKT_LABEL_UPPER___MAINTENANCE_CONFIG_CHANGE_NOT_ALLOWED");
  assert(!/"(PENDING:|S0_DB:|EXECUTION_OUTPUT:)/.test(JSON.stringify({ identity: binding.identity, workspace: binding.workspace, authority: binding.authority, service: binding.service })), "__PKT_LABEL_UPPER___MAINTENANCE_S0_BINDING_REQUIRED");
  assert.deepEqual(binding.identity, { deploymentId: fixed.deploymentId, ownerId: fixed.ownerId, agentId: fixed.agentId, hostId: fixed.hostId }, "__PKT_LABEL_UPPER___MAINTENANCE_IDENTITY_CHANGED");
  for (const key of ["authorityEpoch", "fencingToken"]) assert(Number.isSafeInteger(binding.authority[key]) && binding.authority[key] > 0, "__PKT_LABEL_UPPER___MAINTENANCE_S0_AUTHORITY_REQUIRED");
  validateWorkspacePlan(binding.workspace);
  assert.match(binding.service.oldConfigSha256, /^[a-f0-9]{64}$/, "__PKT_LABEL_UPPER___MAINTENANCE_S0_CONFIG_REQUIRED");
  for (const [key, value] of Object.entries({ oldPrefix, newPrefix, stateRoot: fixed.stateRoot, database: fixed.database, config: fixed.configuration, evidenceRoot, secretDirectory: "/var/lib/himawari/state/secrets" })) assert.equal(binding.paths[key], value, "__PKT_LABEL_UPPER___MAINTENANCE_PATH_BINDING_CHANGED");
  const rootInfo = lstatSync(evidenceRoot);
  assert(rootInfo.isDirectory() && rootInfo.uid === fixed.uid && rootInfo.gid === fixed.gid && (rootInfo.mode & 0o777) === 0o700 && realpathSync(evidenceRoot) === evidenceRoot, "__PKT_LABEL_UPPER___MAINTENANCE_EVIDENCE_UNSAFE");
  assert.equal(safeFile(fixed.configuration, [fixed.uid]).mode & 0o777, 0o600, "__PKT_LABEL_UPPER___MAINTENANCE_CONFIG_MODE_INVALID");
  const configurationBytes = readFileSync(fixed.configuration);
  const configuration = JSON.parse(configurationBytes);
  const stage = configurationStage(readOriginalConfiguration(binding), configuration);
  if (stage === "original") assert.equal(sha(configurationBytes), binding.service.oldConfigSha256, "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_CONFIG_CHANGED");
  if (stage === "static-root") assert.equal(sha(configurationBytes), staticRootConfigurationSha256(binding), "__PKT_LABEL_UPPER___MAINTENANCE_STATIC_ROOT_CONFIG_BYTES_CHANGED");
  for (const key of ["ownerId", "agentId", "deploymentId"]) assert.equal(configuration[key], binding.identity[key], "__PKT_LABEL_UPPER___MAINTENANCE_CONFIG_IDENTITY_CHANGED");
  assert.equal(configuration.stateRoot, fixed.stateRoot, "__PKT_LABEL_UPPER___MAINTENANCE_CONFIG_STATE_CHANGED");
  return binding;
}

export function retainedJson(name, value) {
  assert(/^[a-z0-9][a-z0-9._-]*\.json$/.test(name), "__PKT_LABEL_UPPER___MAINTENANCE_REPORT_NAME_INVALID");
  const filename = path.join(evidenceRoot, name);
  writeFileSync(filename, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  safeFile(filename, [fixed.uid]);
  return { path: filename, sha256: sha(readFileSync(filename)), bytes: lstatSync(filename).size };
}

export async function persistence(prefix) {
  return import(pathToFileURL(`${prefix}/lib/himawari-agent/node_modules/@himawari-agent/persistence-sqlite/dist/index.js`));
}

function failTransition(code, maintenanceDetail) {
  const error = new Error(code);
  error.maintenanceDetail = maintenanceDetail;
  throw error;
}

function collectTidyState(database) {
  return {
    schema: { current: Number(one(database, "SELECT value FROM schema_metadata WHERE key='current_sequence'").value), minimumWriter: Number(one(database, "SELECT value FROM schema_metadata WHERE key='minimum_writer_sequence'").value) },
    ledger: rows(database, "SELECT sequence,name,phase,digest,applied_at FROM schema_migration_ledger ORDER BY sequence", []),
    history: historyDigests(database, historyIgnoredColumns),
    capabilities: rows(database, "SELECT id,version,status,revision,integrity,record_json FROM capability_declarations ORDER BY id", []).map(({ record_json: recordJson, ...row }) => ({ ...row, recordSha256: sha(recordJson) })),
    authorization: rows(database, "SELECT key,revision,value_json FROM product_state_records WHERE key LIKE 'host-workspace:directory-grant:%' ORDER BY key", []).map(({ value_json: valueJson, ...row }) => ({ ...row, valueSha256: sha(valueJson) })),
    integrity: rows(database, "PRAGMA integrity_check", []).map((row) => row.integrity_check).join(","),
    foreignKeys: rows(database, "PRAGMA foreign_key_check", []).length,
  };
}

export const currentSchema = __PKT_CURRENT_SCHEMA__;
export const targetSchema = __PKT_TARGET_SCHEMA__;
export const migrationExpectedLedger = Object.freeze(__PKT_MIGRATION_LEDGER__.map((row) => Object.freeze(row)));
export const addedColumnBackfills = Object.freeze({ thread_origin: Object.freeze({ threads: Object.freeze(["origin"]) }), run_answer_visible: Object.freeze({ runs: Object.freeze(["answer_visible"]) }), run_handover_pause: Object.freeze({ run_coordination_checkpoints: Object.freeze(["handover_pause_json"]) }) });
export function historyIgnoredColumnsFor(ledger) {
  const merged = {};
  for (const row of ledger) for (const [table, columns] of Object.entries(addedColumnBackfills[row.name] ?? {})) merged[table] = [...new Set([...(merged[table] ?? []), ...columns])];
  return Object.freeze(Object.fromEntries(Object.entries(merged).map(([table, columns]) => [table, Object.freeze(columns)])));
}
export const historyIgnoredColumns = historyIgnoredColumnsFor(migrationExpectedLedger);
const migrationComparedSections = Object.freeze(["history", "capabilities", "authorization", "releaseReceipts", "integrity", "foreignKeys"]);

function migrationContentState(database) {
  return { ...collectTidyState(database), releaseReceipts: rows(database, "SELECT environment_id AS environmentId,basis,stop_fence AS stopFence,accepted_at AS acceptedAt,proof_json AS proofJson,authority_json AS authorityJson FROM execution_environment_release_receipts ORDER BY environment_id", []) };
}

export function readMigrationContent(filename) {
  safeFile(filename, [fixed.uid]);
  const opened = openReadonly(sqliteDriverRoot, filename);
  try {
    opened.exec("BEGIN");
    const state = migrationContentState(opened);
    opened.exec("COMMIT");
    return state;
  } finally {
    opened.close();
  }
}

export function verifyMigrationTransition(before, after) {
  const changed = (detail) => failTransition("__PKT_LABEL_UPPER___MAINTENANCE_MIGRATION_CONTENT_CHANGED", detail);
  if (after.schema.current !== targetSchema || !(after.schema.minimumWriter >= before.schema.minimumWriter && after.schema.minimumWriter <= targetSchema)) changed({ section: "schema", before: before.schema, after: after.schema });
  if (after.ledger.length !== before.ledger.length + migrationExpectedLedger.length) changed({ section: "ledgerLength", beforeLength: before.ledger.length, afterLength: after.ledger.length });
  for (let index = 0; index < before.ledger.length; index += 1) if (canonicalJson(after.ledger[index]) !== canonicalJson(before.ledger[index])) changed({ section: "ledgerRow", sequence: index + 1, before: before.ledger[index], after: after.ledger[index] });
  const applied = after.ledger.slice(before.ledger.length);
  applied.forEach((row, index) => {
    const expected = migrationExpectedLedger[index];
    if (!expected || row.sequence !== expected.sequence || row.name !== expected.name || row.phase !== expected.phase) changed({ section: "ledgerApplied", applied: row, expected });
  });
  for (const section of migrationComparedSections) if (canonicalJson(after[section]) !== canonicalJson(before[section])) changed({ section, before: before[section], after: after[section] });
  return { schema: after.schema, ledgerApplied: applied, comparedSections: [...migrationComparedSections] };
}

function rows(database, sql, values) {
  return database.prepare(sql).all(...values);
}
