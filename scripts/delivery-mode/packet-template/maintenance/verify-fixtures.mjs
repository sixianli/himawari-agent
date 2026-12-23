import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, symlinkSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { readDirectoryGrants, historyDigests, historyRow, readS0State, unresolvedQuery, readExistingWorkspace, historyTables } from "../s0-db/read-s0-db.mjs";
import { oldPrefix, newPrefix, spaceSamplingWarnings, cli as maintenanceCli, verifyHistoryUnchanged, configurationStage, requireAppliedConfigurationStage, staticRootConfiguration, staticRootConfigurationBytes, approvedEmbeddingDescriptor, approvedSpeech, approvedVoiceCall, approvedRunPolicyAdditions, approvedSecretReferences, approvedHttpSocket, approvedRuntimeDirectory, oldStaticRoot, newStaticRoot, verifyStartupAuthority, sameHolderSinceFreeze, verifyAuthorizationUsable, definitionsForLedger, historyIgnoredColumns, historyIgnoredColumnsFor, migrationExpectedLedger } from "./maintenance-common.mjs";
import { validateWorkspacePlan, verifyExistingGrant, verifyWorkspaceIdentity } from "./workspace-grant.mjs";

const require = createRequire(path.join(process.cwd(), "package.json"));
const BetterSqlite3 = require("better-sqlite3");
const sha = (value) => createHash("sha256").update(value).digest("hex");
const throwsCode = (operation, code, name) => assert.throws(operation, (error) => error instanceof Error && error.message.split("\n")[0] === code, name);
const counts = {};
const count = (group) => { counts[group] = (counts[group] ?? 0) + 1; };
const rejectAll = (group, base, cases, check) => {
  for (const [name, code, mutate] of cases) {
    const value = structuredClone(base);
    mutate(value);
    throwsCode(() => check(value), code, name);
    count(group);
  }
};
assert(typeof process.env.HIMAWARI_TEST_TEMP_ROOT === "string", "FIXTURE_OWNED_TEMP_ROOT_REQUIRED");
const originRelease = historyIgnoredColumnsFor([{ sequence: 97, name: "other" }, { sequence: 98, name: "thread_origin", phase: "expand" }]);
assert.deepEqual(originRelease, { threads: ["origin"] }, "HISTORY_ORIGIN_IGNORED_WHEN_THE_PACKET_LEDGER_HAS_THREAD_ORIGIN");
assert.deepEqual(historyIgnoredColumnsFor([{ sequence: 97, name: "other" }]), {}, "HISTORY_ORIGIN_COMPARED_WHEN_THE_PACKET_LEDGER_LACKS_THREAD_ORIGIN");
const packetIgnores = {};
if (migrationExpectedLedger.some((row) => row.name === "thread_origin")) packetIgnores.threads = ["origin"];
if (migrationExpectedLedger.some((row) => row.name === "run_answer_visible")) packetIgnores.runs = ["answer_visible"];
if (migrationExpectedLedger.some((row) => row.name === "run_handover_pause")) packetIgnores.run_coordination_checkpoints = ["handover_pause_json"];
assert.deepEqual(historyIgnoredColumns, packetIgnores, "HISTORY_IGNORED_COLUMNS_FOLLOW_THE_PACKET_LEDGER");
assert.deepEqual(historyIgnoredColumnsFor([{ sequence: 160, name: "run_answer_visible", phase: "expand" }]), { runs: ["answer_visible"] }, "HISTORY_ANSWER_VISIBLE_IGNORED_WHEN_THE_PACKET_LEDGER_HAS_RUN_ANSWER_VISIBLE");
assert.deepEqual(historyIgnoredColumnsFor([{ sequence: 97, name: "thread_origin" }, { sequence: 98, name: "thread_origin" }]), { threads: ["origin"] }, "HISTORY_IGNORED_COLUMNS_MERGED_WITHOUT_DUPLICATES");
assert.deepEqual(historyRow("threads", { __rowid: 1, id: "thread:1", origin: "think" }, originRelease), { __rowid: 1, id: "thread:1" }, "HISTORY_ROW_THREAD_ORIGIN_IGNORED");
assert.deepEqual(historyRow("threads", { __rowid: 1, id: "thread:1", origin: "think" }), { __rowid: 1, id: "thread:1", origin: "think" }, "HISTORY_ROW_KEEPS_ORIGIN_BY_DEFAULT");
assert.deepEqual(historyRow("messages", { __rowid: 1, origin: "x" }, originRelease), { __rowid: 1, origin: "x" }, "HISTORY_ROW_OTHER_TABLES_KEEP_EVERY_COLUMN");

const releaseWithoutMigrationIds = [{ sequence: 1, name: "a" }, { sequence: 78, name: "b" }];
const releaseWithMigrationIds = [{ sequence: 1, id: "0001", name: "a" }, { sequence: 78, id: "0078", name: "b" }, { sequence: 96, id: "20261114120000", name: "c" }];
assert.deepEqual(definitionsForLedger(releaseWithoutMigrationIds, [{ sequence: 1 }, { sequence: 78 }]).map((definition) => definition?.name), ["a", "b"], "MIGRATION_DEFINITIONS_OLD_RELEASE_NO_ID_COLUMN");
assert.deepEqual(definitionsForLedger(releaseWithMigrationIds, [{ sequence: 1 }, { sequence: 78 }]).map((definition) => definition?.name), ["a", "b"], "MIGRATION_DEFINITIONS_NEW_RELEASE_NO_ID_COLUMN");
assert.deepEqual(definitionsForLedger(releaseWithMigrationIds, [{ sequence: 1, id: "0001" }, { sequence: 96, id: "20261114120000" }]).map((definition) => definition?.name), ["a", "c"], "MIGRATION_DEFINITIONS_ID_COLUMN");
assert.equal(definitionsForLedger(releaseWithoutMigrationIds, [{ sequence: 2 }])[0], undefined, "MIGRATION_DEFINITIONS_UNKNOWN_SEQUENCE");

const plan = { decisionRef: "G90", routeKey: "coding", grantId: "directory:himawari-prod-workspace-20261015", canonicalPath: "/var/lib/himawari/workspace", subdirectories: ["files", "repos"] };
const fourthPlan = { decisionRef: "G90", routeKey: "coding", oldGrantId: "directory:himawari-prod-workspace-20261012", oldCanonicalPath: "/var/lib/himawari/qualification-workspace", newGrantId: plan.grantId, canonicalPath: plan.canonicalPath, subdirectories: ["files", "repos"], durationDays: 90 };
const expectedWebRoute = (capabilityRef, maximumBytes) => ({ scopeSource: "private_temp", hostId: "host:one", workerInstanceId: "worker:one", capabilityRef, capabilityVersion: "1.0.0", maximumBytes, providers: ["exa-public", "deepseek"], providerSecrets: { deepseek: "deepseek-web" } });
const original = { ownerId: "owner:one", agentId: "agent:one", deploymentId: "deployment:one", stateRoot: "/fixture/state", http: { host: "127.0.0.1", port: 8787, staticRoot: oldStaticRoot }, runPolicy: { maxWallTimeMs: 1500, coding: { hostId: "host:one", workerInstanceId: "worker:one", grantId: plan.grantId, capabilityRef: "himawari.pi-coding", capabilityVersion: "1.0.0", maximumBytes: 49152, enabledTools: ["read", "write", "edit", "bash", "find", "grep", "ls"], approval: "workspace_auto" }, publicSearch: expectedWebRoute("himawari.public-search", 4096), publicFetch: expectedWebRoute("himawari.public-fetch", __PKT_ORIGINAL_PUBLIC_FETCH_BYTES__) }, secretReferences: [{ ref: "vercel-gateway", version: "v1", purpose: "model-gateway", scope: "deployment:one" }, { ref: "deepseek-web", version: "v1", purpose: "web-provider", scope: "himawari-prod-deployment" }], modelDescriptors: [{ ref: "__PKT_MODEL_REF__", role: "primary", contextWindow: __PKT_ORIGINAL_CONTEXT_WINDOW__, maxTokens: __PKT_ORIGINAL_MAX_TOKENS__, cost: { input: 0.45, output: 1.8 } }, { ref: "qwen-embedding", role: "embedding", dimensions: 4096 }], memory: { dimensions: 4096 }, capabilityDeployment: { snapshotPath: "/fixture/snapshot", sha256: `sha256:${"1".repeat(64)}` } };
const originalBefore = JSON.stringify(original);
const staticConfiguration = staticRootConfiguration(original);
const { staticRoot: retiredStaticRoot, ...httpWithoutStaticRoot } = structuredClone(original.http);
const { capabilityDeployment: retiredCapabilityDeployment, ...originalWithoutCapabilityDeployment } = structuredClone(original);
const expectedStaticConfiguration = { ...originalWithoutCapabilityDeployment, http: httpWithoutStaticRoot };
Object.assign(expectedStaticConfiguration.modelDescriptors[0], { contextWindow: __PKT_TARGET_CONTEXT_WINDOW__, maxTokens: __PKT_TARGET_MAX_TOKENS__ });
expectedStaticConfiguration.runPolicy.publicFetch.maximumBytes = __PKT_TARGET_PUBLIC_FETCH_BYTES__;
if (approvedEmbeddingDescriptor !== null) {
  expectedStaticConfiguration.modelDescriptors[1] = structuredClone(approvedEmbeddingDescriptor);
  expectedStaticConfiguration.memory.dimensions = approvedEmbeddingDescriptor.dimensions;
}
if (approvedSpeech !== null) expectedStaticConfiguration.speech = structuredClone(approvedSpeech);
if (approvedVoiceCall !== null) expectedStaticConfiguration.voiceCall = structuredClone(approvedVoiceCall);
for (const [key, value] of Object.entries(approvedRunPolicyAdditions)) expectedStaticConfiguration.runPolicy[key] = structuredClone(value);
if (approvedHttpSocket !== null) {
  const { listenHost: _host, listenPort: _port, ...http } = expectedStaticConfiguration.http;
  expectedStaticConfiguration.http = { ...http, listenSocketPath: approvedHttpSocket };
}
if (approvedRuntimeDirectory !== null) expectedStaticConfiguration.runtimeDirectory = approvedRuntimeDirectory;
for (const secret of approvedSecretReferences) expectedStaticConfiguration.secretReferences = [...expectedStaticConfiguration.secretReferences.filter((entry) => entry.ref !== secret.ref), structuredClone(secret)];
assert.deepEqual(staticConfiguration, expectedStaticConfiguration, "STATIC_ROOT_CONFIGURATION_SHAPE_CHANGED");
assert.deepEqual(Object.keys(staticConfiguration), Object.keys(expectedStaticConfiguration), "STATIC_ROOT_CONFIGURATION_KEY_ORDER_CHANGED");
assert.deepEqual(Object.keys(staticConfiguration.modelDescriptors[0]), Object.keys(original.modelDescriptors[0]), "STATIC_ROOT_CONFIGURATION_MODEL_KEY_ORDER_CHANGED");
assert.equal(staticRootConfigurationBytes(original).toString("utf8"), JSON.stringify(staticConfiguration, null, 2) + "\n", "STATIC_ROOT_CONFIGURATION_BYTES_CHANGED");
assert.equal(retiredStaticRoot, oldStaticRoot, "STATIC_ROOT_FIXTURE_ORIGINAL_CHANGED");
assert(retiredCapabilityDeployment && !Object.hasOwn(staticConfiguration, "capabilityDeployment"), "CAPABILITY_MANIFEST_NOT_RETIRED");
assert.deepEqual(staticRootConfiguration(originalWithoutCapabilityDeployment), expectedStaticConfiguration, "CONFIGURATION_WITHOUT_MANIFEST_NOT_ACCEPTED");
assert.deepEqual(staticRootConfiguration({ ...structuredClone(original), http: structuredClone(httpWithoutStaticRoot) }), expectedStaticConfiguration, "STATIC_ROOT_ALREADY_REMOVED_NOT_ACCEPTED");
assert.equal(configurationStage(original, structuredClone(original)), "original");
assert.equal(configurationStage(original, structuredClone(staticConfiguration)), "static-root");
assert.equal(requireAppliedConfigurationStage(original, staticRootConfiguration(original), structuredClone(staticConfiguration)), "static-root", "CHANGED_CONFIGURATION_EXPECTS_STATIC_ROOT");
const unchangedSinceLastDeploy = structuredClone(staticConfiguration);
assert.equal(requireAppliedConfigurationStage(unchangedSinceLastDeploy, structuredClone(unchangedSinceLastDeploy), structuredClone(unchangedSinceLastDeploy)), "original", "UNCHANGED_CONFIGURATION_REFUSED_AFTER_APPLY");
assert.throws(() => requireAppliedConfigurationStage(original, staticRootConfiguration(original), structuredClone(original)), /MAINTENANCE_CONFIG_STAGE_CHANGED/, "UNWRITTEN_CHANGE_ACCEPTED_AFTER_APPLY");
assert.equal(JSON.stringify(original), originalBefore, "CONFIGURATION_CHECK_MUTATED_ORIGINAL");
count("configurationAccepted");
rejectAll("configurationRejections", staticConfiguration, [
  ["capability manifest kept", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.capabilityDeployment = structuredClone(retiredCapabilityDeployment); }],
  ["grant switched", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.runPolicy.coding.grantId = "directory:other"; }],
  ["tool added", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.runPolicy.coding.enabledTools.push("delete"); }],
  ["approval loosened", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.runPolicy.coding.approval = "never_ask"; }],
  ["maximum bytes raised", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.runPolicy.coding.maximumBytes = 49153; }],
  ["wall time changed", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.runPolicy.maxWallTimeMs = 1600; }],
  ["state root changed", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.stateRoot = "/other"; }],
  ["owner changed", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.ownerId = "owner:other"; }],
  ["additional field", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.additionalSetting = true; }],
  ["additional route", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.runPolicy.other = structuredClone(value.runPolicy.coding); }],
  ["configuration change carried", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.configurationChange = { coding: {} }; }],
  ["coding route removed", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { delete value.runPolicy.coding; }],
  ["fetch maximum bytes raised", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.runPolicy.publicFetch.maximumBytes = __PKT_TARGET_PUBLIC_FETCH_BYTES__ + 1; }],
  ["search provider dropped", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.runPolicy.publicSearch.providers = ["exa-public"]; }],
  ["fetch secret renamed", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.runPolicy.publicFetch.providerSecrets.deepseek = "other-secret"; }],
  ["fetch route removed", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { delete value.runPolicy.publicFetch; }],
  ["extra secret reference", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.secretReferences.push({ ref: "other", version: "v1", purpose: "web-provider", scope: "himawari-prod-deployment" }); }],
  ["DeepSeek secret reference missing", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.secretReferences.pop(); }],
  ["static root on other release", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.http.staticRoot = "/opt/himawari/releases/other/share/control-center"; }],
  ["static root kept old", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.http.staticRoot = oldStaticRoot; }],
  ["http port changed", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.http.port = 8788; }],
  ["http field added", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.http.cors = "*"; }],
  ["context window kept old", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.modelDescriptors[0].contextWindow = __PKT_TARGET_CONTEXT_WINDOW__ + 1; }],
  ["output limit other value", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.modelDescriptors[0].maxTokens = __PKT_TARGET_MAX_TOKENS__ + 1; }],
  ["embedding model changed", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.modelDescriptors[1].dimensions = 777; }],
  ["embedding model renamed", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.modelDescriptors[1].model = "other-embedding"; }],
  ["memory dimensions changed", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.memory.dimensions = 777; }],
  ["model cost changed", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.modelDescriptors[0].cost.output = 0; }],
  ["fetch limit kept old", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.runPolicy.publicFetch.maximumBytes = __PKT_TARGET_PUBLIC_FETCH_BYTES__ - 1; }],
  ["budgets added", "__PKT_LABEL_UPPER___MAINTENANCE_UNAPPROVED_CONFIG_FIELD_CHANGED", (value) => { value.budgets = {}; }],
], (value) => configurationStage(original, value));
rejectAll("configurationOriginalRejections", original, [
  ["original static root already new", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_STATIC_ROOT_CHANGED", (value) => { value.http.staticRoot = newStaticRoot; }],
  ["original static root elsewhere", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_STATIC_ROOT_CHANGED", (value) => { value.http.staticRoot = "/opt/himawari/releases/2026-10-18-sixth/share/control-center"; }],
  ["original without http", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_STATIC_ROOT_CHANGED", (value) => { delete value.http; }],
  ["original without primary model", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_MODEL_DESCRIPTOR_CHANGED", (value) => { value.modelDescriptors[0].ref = "other-primary"; }],
  ["original primary model twice", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_MODEL_DESCRIPTOR_CHANGED", (value) => { value.modelDescriptors.push(structuredClone(value.modelDescriptors[0])); }],
  ["original window not a number", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_MODEL_DESCRIPTOR_CHANGED", (value) => { delete value.modelDescriptors[0].contextWindow; }],
  ["original with budgets", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_BUDGETS_PRESENT", (value) => { value.budgets = {}; }],
  ["original context window old", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_MODEL_DESCRIPTOR_CHANGED", (value) => { value.modelDescriptors[0].contextWindow = __PKT_ORIGINAL_CONTEXT_WINDOW__ - 1; }],
  ["original output limit old", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_MODEL_DESCRIPTOR_CHANGED", (value) => { value.modelDescriptors[0].maxTokens = __PKT_ORIGINAL_MAX_TOKENS__ - 1; }],
  ["original fetch limit old", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_PUBLIC_FETCH_CHANGED", (value) => { value.runPolicy.publicFetch.maximumBytes = __PKT_ORIGINAL_PUBLIC_FETCH_BYTES__ - 1; }],
  ["original without fetch route", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_PUBLIC_FETCH_CHANGED", (value) => { delete value.runPolicy.publicFetch; }],
], (value) => configurationStage(value, staticConfiguration));
if (approvedEmbeddingDescriptor !== null) rejectAll("configurationEmbeddingOriginalRejections", original, [
  ["original embedding missing", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_EMBEDDING_DESCRIPTOR_CHANGED", (value) => { value.modelDescriptors.pop(); }],
  ["original memory missing", "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_EMBEDDING_DESCRIPTOR_CHANGED", (value) => { delete value.memory; }],
], (value) => configurationStage(value, staticConfiguration));

const startupBinding = { identity: { deploymentId: "deployment:one", ownerId: "owner:one", agentId: "agent:one" }, authority: { authorityEpoch: 3, fencingToken: 7 } };
const liveAuthority = { deploymentId: "deployment:one", ownerId: "owner:one", agentId: "agent:one", authorityEpoch: 3, fencingToken: 8, status: "active" };
const bootBinding = { ...liveAuthority, workerInstanceId: "worker:one", workerBootId: "boot:one" };
const startupReport = { schemaVersion: "himawari.__PKT_LABEL__-change-startup-verification.v1", passed: true, authority: liveAuthority, currentEpoch: 3, currentFencingToken: 8, agentBinding: { ...bootBinding }, workerBinding: { ...bootBinding } };
verifyStartupAuthority(liveAuthority, startupBinding, startupReport);
for (const [name, code, mutate] of [
  ["fence not advanced", "__PKT_LABEL_UPPER___MAINTENANCE_LIVE_FENCING_NOT_ADVANCED", (value) => { value.authority.fencingToken = 7; value.currentFencingToken = 7; value.agentBinding.fencingToken = 7; value.workerBinding.fencingToken = 7; value.live.fencingToken = 7; }],
  ["epoch changed", "__PKT_LABEL_UPPER___MAINTENANCE_LIVE_EPOCH_CHANGED", (value) => { value.authority.authorityEpoch = 4; }],
  ["deployment changed", "__PKT_LABEL_UPPER___MAINTENANCE_LIVE_AUTHORITY_CHANGED", (value) => { value.authority.deploymentId = "deployment:other"; }],
  ["report current fence differs", "__PKT_LABEL_UPPER___MAINTENANCE_STARTUP_CURRENT_FENCING_CHANGED", (value) => { value.currentFencingToken = 9; }],
  ["agent boot fence differs", "__PKT_LABEL_UPPER___MAINTENANCE_STARTUP_BOOT_AUTHORITY_CHANGED", (value) => { value.agentBinding.fencingToken = 9; }],
  ["worker boot ID differs", "__PKT_LABEL_UPPER___MAINTENANCE_STARTUP_BOOT_ID_CHANGED", (value) => { value.workerBinding.workerBootId = "boot:other"; }],
  ["report not passed", "__PKT_LABEL_UPPER___MAINTENANCE_STARTUP_NOT_VERIFIED", (value) => { value.passed = false; }],
  ["live fence moved after report", "__PKT_LABEL_UPPER___MAINTENANCE_LIVE_FENCING_CHANGED", (value) => { value.live.fencingToken = 9; }],
]) {
  const value = { ...structuredClone(startupReport), live: structuredClone(liveAuthority) };
  mutate(value);
  const { live, ...report } = value;
  throwsCode(() => verifyStartupAuthority(live, startupBinding, report), code, name);
  count("startupRejections");
}

const frozenAuthority = { deploymentId: "deployment:one", ownerId: "owner:one", agentId: "agent:one", status: "active", authorityEpoch: 3, fencingToken: 7 };
assert.deepEqual(sameHolderSinceFreeze({ ...frozenAuthority }, frozenAuthority), frozenAuthority, "unchanged authority since freeze");
assert.deepEqual(sameHolderSinceFreeze({ ...frozenAuthority, fencingToken: 8 }, frozenAuthority), { ...frozenAuthority, fencingToken: 8 }, "same holder restarted since freeze");
count("authoritySinceFreezeAccepted");
for (const [name, mutate] of [
  ["epoch changed since freeze", (value) => { value.authorityEpoch = 4; }],
  ["fence went back since freeze", (value) => { value.fencingToken = 6; }],
  ["deployment changed since freeze", (value) => { value.deploymentId = "deployment:other"; }],
  ["holder no longer active since freeze", (value) => { value.status = "transferring"; }],
  ["fence not a number since freeze", (value) => { value.fencingToken = "8"; }],
]) {
  const value = { ...frozenAuthority, fencingToken: 8 };
  mutate(value);
  throwsCode(() => sameHolderSinceFreeze(value, frozenAuthority), "__PKT_LABEL_UPPER___MAINTENANCE_DB_AUTHORITY_CHANGED", name);
  count("authoritySinceFreezeRejections");
}

const db = new BetterSqlite3(":memory:");
db.exec(`CREATE TABLE sandbox_execution_records(job_id TEXT,plan_json TEXT,preparation_state TEXT,started_at TEXT,reservation_stopped_at TEXT);
CREATE TABLE sandbox_reservation_release_receipts(job_id TEXT,verification_json TEXT);
CREATE TABLE sandbox_release_receipts(job_id TEXT,verification_json TEXT);`);
const add = db.prepare("INSERT INTO sandbox_execution_records VALUES(?,?, 'reserved', NULL,?)");
for (const id of ["unresolved", "admin", "automatic", "ordinary", "bad-stop"]) add.run(id, '{"backendRef":"srt"}', "2026-10-08T00:00:00.000Z");
for (const id of ["admin", "automatic"]) db.prepare("INSERT INTO sandbox_reservation_release_receipts VALUES(?,?)").run(id, JSON.stringify({ identity: { jobId: id }, stopRequestedAt: "2026-10-08T00:00:00.000Z", validUntil: "2026-10-08T00:00:01.000Z" }));
db.prepare("INSERT INTO sandbox_reservation_release_receipts VALUES(?,?)").run("bad-stop", JSON.stringify({ identity: { jobId: "bad-stop" }, stopRequestedAt: "2026-10-09T00:00:00.000Z" }));
db.prepare("INSERT INTO sandbox_release_receipts VALUES(?,?)").run("ordinary", '{"identity":{"jobId":"ordinary"}}');
assert.equal(db.prepare(unresolvedQuery).get().count, 2);
db.exec("DROP TABLE sandbox_reservation_release_receipts");
assert.throws(() => db.prepare(unresolvedQuery).get());
db.close();

const expectedIdentity = { deploymentId: "deployment:one", ownerId: "owner:one", agentId: "agent:one", hostId: "host:one" };
const binding = { identity: expectedIdentity };
const full = new BetterSqlite3(":memory:");
full.exec(`CREATE TABLE schema_metadata(key TEXT,value TEXT);
CREATE TABLE schema_migration_ledger(sequence INTEGER,name TEXT,phase TEXT,digest TEXT,applied_at TEXT);
CREATE TABLE deployments(id TEXT,owner_id TEXT,agent_id TEXT,status TEXT,authority_epoch INTEGER,fencing_token INTEGER);
CREATE TABLE sandbox_reservation_release_receipts(job_id TEXT,verification_json TEXT);
CREATE TABLE fixture_user_messages(body TEXT);
INSERT INTO fixture_user_messages VALUES('SECRET_MESSAGE_CANARY_NOT_ALLOWED_IN_OUTPUT');
INSERT INTO schema_metadata VALUES('current_sequence','__PKT_CURRENT_SCHEMA__'),('minimum_writer_sequence','__PKT_CURRENT_SCHEMA__');
INSERT INTO deployments VALUES('deployment:one','owner:one','agent:one','active',3,7);`);
for (const table of historyTables) {
  if (table === "sandbox_execution_records") full.exec("CREATE TABLE sandbox_execution_records(job_id TEXT,plan_json TEXT,preparation_state TEXT,started_at TEXT,reservation_stopped_at TEXT)");
  else if (table === "sandbox_release_receipts") full.exec("CREATE TABLE sandbox_release_receipts(job_id TEXT,verification_json TEXT)");
  else if (table === "runs") full.exec("CREATE TABLE runs(id TEXT,status TEXT,body TEXT)");
  else if (table !== "sandbox_reservation_release_receipts") full.exec(`CREATE TABLE "${table}"(id TEXT,body TEXT)`);
}
for (let index = 1; index <= __PKT_CURRENT_SCHEMA__; index += 1) full.prepare("INSERT INTO schema_migration_ledger VALUES(?,?,?,?,?)").run(index, `migration-${index}`, "expand", "sha256:fixture", "2026-10-08T00:00:00.000Z");
full.prepare("INSERT INTO runs(id,status,body) VALUES(?,?,?)").run("run:one", "completed", "SECRET_RUN_CANARY_NOT_ALLOWED_IN_OUTPUT");
const withWrites = (operation) => { full.pragma("query_only=OFF"); try { operation(); } finally { full.pragma("query_only=ON"); } };
full.pragma("query_only=ON");
const clear = readS0State(full, expectedIdentity);
assert.deepEqual(clear.identity, expectedIdentity);
assert.deepEqual(clear.authority, { deploymentId: "deployment:one", ownerId: "owner:one", agentId: "agent:one", status: "active", authorityEpoch: 3, fencingToken: 7 });
assert.deepEqual(clear.schema, { current: __PKT_CURRENT_SCHEMA__, minimumWriter: __PKT_CURRENT_SCHEMA__, ledgerCount: __PKT_CURRENT_SCHEMA__, ledgerMax: __PKT_CURRENT_SCHEMA__ });
assert.deepEqual(clear.gate, { oldReservedCount: 0, unresolvedReservedCount: 0, nonTerminalRunCount: 0 });
assert.deepEqual(Object.keys(clear.history), [...historyTables]);
assert.equal(clear.history.runs.rows, 1);
assert(!JSON.stringify(clear).includes("CANARY"), "S0_READ_LEAKED_ROW_CONTENT");
count("s0Accepted");
withWrites(() => full.prepare("INSERT INTO sandbox_execution_records VALUES(?,?, 'reserved', NULL,?)").run("job:stopped", '{"backendRef":"srt"}', "2026-10-08T00:00:00.000Z"));
const reserved = readS0State(full, expectedIdentity);
assert.deepEqual(reserved.gate, { oldReservedCount: 1, unresolvedReservedCount: 1, nonTerminalRunCount: 0 });
assert.throws(() => verifyHistoryUnchanged(clear, reserved), /__PKT_LABEL_UPPER___MAINTENANCE_HISTORY_CHANGED/);
withWrites(() => full.exec("DELETE FROM sandbox_execution_records"));
verifyHistoryUnchanged(clear, readS0State(full, expectedIdentity));
withWrites(() => full.exec("UPDATE runs SET body='changed'"));
const changedRun = readS0State(full, expectedIdentity);
assert.equal(changedRun.history.runs.rows, 1);
assert.notEqual(changedRun.history.runs.sha256, clear.history.runs.sha256);
assert.throws(() => verifyHistoryUnchanged(clear, changedRun), /__PKT_LABEL_UPPER___MAINTENANCE_HISTORY_CHANGED/);
withWrites(() => full.exec("UPDATE runs SET body='SECRET_RUN_CANARY_NOT_ALLOWED_IN_OUTPUT'"));
verifyHistoryUnchanged(clear, readS0State(full, expectedIdentity));
for (const status of ["accepted", "building_context", "running", "awaiting_approval", "reconciling_external_result"]) {
  withWrites(() => full.prepare("UPDATE runs SET status=?").run(status));
  assert.equal(readS0State(full, expectedIdentity).gate.nonTerminalRunCount, 1, status);
}
for (const status of ["failed", "cancelled", "completed"]) {
  withWrites(() => full.prepare("UPDATE runs SET status=?").run(status));
  assert.equal(readS0State(full, expectedIdentity).gate.nonTerminalRunCount, 0, status);
}
count("nonTerminalRunsCounted");
throwsCode(() => readS0State(full, { ...expectedIdentity, deploymentId: "deployment:other" }), "__PKT_LABEL_UPPER___DB_EXPECTED_ONE_ROW", "unknown deployment");
for (const [name, code, statement, undo] of [
  ["schema __PKT_PREVIOUS_SCHEMA__", "__PKT_LABEL_UPPER___DB_SCHEMA_UNSUPPORTED", "UPDATE schema_metadata SET value='__PKT_PREVIOUS_SCHEMA__' WHERE key='current_sequence'", "UPDATE schema_metadata SET value='__PKT_CURRENT_SCHEMA__' WHERE key='current_sequence'"],
  ["writer floor above the schema", "__PKT_LABEL_UPPER___DB_SCHEMA_UNSUPPORTED", "UPDATE schema_metadata SET value='1000000' WHERE key='minimum_writer_sequence'", "UPDATE schema_metadata SET value='__PKT_CURRENT_SCHEMA__' WHERE key='minimum_writer_sequence'"],
  ["ledger gap", "__PKT_LABEL_UPPER___DB_LEDGER_INVALID", "UPDATE schema_migration_ledger SET sequence=1000000 WHERE sequence=10", "UPDATE schema_migration_ledger SET sequence=10 WHERE sequence=1000000"],
  ["deployment retired", "__PKT_LABEL_UPPER___DB_DEPLOYMENT_NOT_ACTIVE", "UPDATE deployments SET status='retired'", "UPDATE deployments SET status='active'"],
  ["fencing token zero", "__PKT_LABEL_UPPER___DB_AUTHORITY_INVALID", "UPDATE deployments SET fencing_token=0", "UPDATE deployments SET fencing_token=7"],
  ["history table missing", "__PKT_LABEL_UPPER___DB_HISTORY_TABLE_MISSING", "ALTER TABLE threads RENAME TO threads_hidden", "ALTER TABLE threads_hidden RENAME TO threads"],
]) {
  withWrites(() => full.exec(statement));
  throwsCode(() => readS0State(full, expectedIdentity), code, name);
  withWrites(() => full.exec(undo));
  count("s0Rejections");
}
withWrites(() => full.exec("UPDATE schema_metadata SET value='__PKT_PREVIOUS_SCHEMA__' WHERE key='minimum_writer_sequence'"));
assert.equal(readS0State(full, expectedIdentity).schema.minimumWriter, __PKT_PREVIOUS_SCHEMA__);
withWrites(() => full.exec("UPDATE schema_metadata SET value='__PKT_CURRENT_SCHEMA__' WHERE key='minimum_writer_sequence'"));
count("olderWriterFloorAccepted");
verifyHistoryUnchanged(clear, readS0State(full, expectedIdentity));

withWrites(() => {
  full.exec("ALTER TABLE sandbox_execution_records ADD COLUMN recovery_json TEXT");
  full.prepare("INSERT INTO sandbox_execution_records VALUES(?,?,?,?,?,?)").run("job:recovered", '{"backendRef":"srt"}', "terminal", "2026-10-08T00:00:00.000Z", null, '{"status":"resolved","revision":2}');
  full.prepare("INSERT INTO threads(id,body) VALUES(?,?)").run("thread:one", "SECRET_THREAD_CANARY_NOT_ALLOWED_IN_OUTPUT");
});
const historyReference = new BetterSqlite3(full.serialize());
withWrites(() => {
  full.prepare("INSERT INTO runs(id,status,body) VALUES(?,?,?)").run("run:two", "completed", "new");
  full.prepare("INSERT INTO threads(id,body) VALUES(?,?)").run("thread:two", "new");
});
withWrites(() => full.exec("ALTER TABLE threads ADD COLUMN origin TEXT NOT NULL DEFAULT 'owner'; UPDATE threads SET origin='think' WHERE id='thread:two'"));
const referenceHistory = historyDigests(historyReference, originRelease).threads;
const originHistory = historyDigests(full, originRelease).threads;
assert.equal(originHistory.rows, referenceHistory.rows + 1);
assert.notDeepEqual(historyDigests(full).threads, originHistory, "HISTORY_ORIGIN_DIGEST_COUNTS_ORIGIN_BY_DEFAULT");
count("historyDigestsAccepted");
withWrites(() => full.exec("UPDATE threads SET body='changed' WHERE id='thread:one'"));
assert.notDeepEqual(historyDigests(full, originRelease).threads.sha256, referenceHistory.sha256, "HISTORY_DIGEST_SEES_AN_OLD_THREAD_CHANGE_BESIDE_ORIGIN");
count("historyDigestsRejections");
withWrites(() => full.exec("UPDATE threads SET body='SECRET_THREAD_CANARY_NOT_ALLOWED_IN_OUTPUT' WHERE id='thread:one'; ALTER TABLE threads DROP COLUMN origin"));
historyReference.close();

const grantKey = `host-workspace:directory-grant:${plan.grantId}`;
const grantValue = { id: plan.grantId, revision: 1, hostId: "host:one", canonicalRootId: "1:9", displayPath: plan.canonicalPath, operations: ["read", "create", "update"], dataClassification: "private", disclosure: "model", pathPolicy: "same_filesystem_no_links", mountPolicy: "fixed_device", authorizationRef: `owner-cli:${plan.grantId}`, expiresAt: "2099-01-01T00:00:00.000Z", revokedAt: null };
const writeGrant = (revision, value) => full.prepare("UPDATE product_state_records SET revision=?,value_json=? WHERE key=?").run(revision, JSON.stringify(value), grantKey);
withWrites(() => {
  full.exec("CREATE TABLE product_state_records(key TEXT,owner_id TEXT,agent_id TEXT,revision INTEGER,value_json TEXT)");
  full.prepare("INSERT INTO product_state_records VALUES(?,?,?,?,?)").run(grantKey, "owner:one", "agent:one", 2, JSON.stringify(grantValue));
});
const workspaceObserved = { path: plan.canonicalPath, device: "1", inode: "9" };
const directoryGrants = readDirectoryGrants(full, original, workspaceObserved);
const previousStrict = { directoryGrants };
verifyAuthorizationUsable(previousStrict);
assert.deepEqual(readDirectoryGrants(full, structuredClone(staticConfiguration), workspaceObserved), directoryGrants, "STATIC_ROOT_CHANGED_GRANT_READBACK");
count("staticRootIgnoredByGrantReadback");
assert.equal(directoryGrants.length, 1);
const grant = directoryGrants[0];
assert.deepEqual([grant.routeKey, grant.grantId, grant.displayPath, grant.stateRevision, grant.readAllowed, grant.hostMatchesRoute, grant.rootMatchesSnapshot, grant.currentlyUsable], ["coding", plan.grantId, plan.canonicalPath, 2, true, true, true, true]);
rejectAll("authorizationUsableRejections", previousStrict, [
  ["no grants", "__PKT_LABEL_UPPER___MAINTENANCE_AUTHORIZATION_MISSING", (value) => { value.directoryGrants = []; }],
  ["grant revoked", "__PKT_LABEL_UPPER___MAINTENANCE_GRANT_REVOKED", (value) => { value.directoryGrants[0].revokedAt = "2026-10-16T00:00:00.000Z"; }],
  ["grant expired", "__PKT_LABEL_UPPER___MAINTENANCE_GRANT_EXPIRED", (value) => { value.directoryGrants[0].expiresAt = "2026-01-01T00:00:00.000Z"; }],
  ["grant unreadable", "__PKT_LABEL_UPPER___MAINTENANCE_GRANT_UNUSABLE", (value) => { value.directoryGrants[0].readAllowed = false; }],
], verifyAuthorizationUsable);

const frozenWorkspace = { path: plan.canonicalPath, device: "1", inode: "9", uid: __PKT_SERVICE_UID__, gid: __PKT_SERVICE_GID__, mode: "0700", subdirectories: [{ name: "files", device: "1", inode: "10", uid: __PKT_SERVICE_UID__, gid: __PKT_SERVICE_GID__, mode: "0700" }, { name: "repos", device: "1", inode: "11", uid: __PKT_SERVICE_UID__, gid: __PKT_SERVICE_GID__, mode: "0700" }] };
const frozen = { authorization: previousStrict, workspace: frozenWorkspace };

assert.deepEqual(validateWorkspacePlan(structuredClone(plan)), plan);
count("workspacePlanAccepted");
rejectAll("workspacePlanRejections", plan, [
  ["other decision", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_PLAN_CHANGED", (value) => { value.decisionRef = "G76"; }],
  ["other route", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_PLAN_CHANGED", (value) => { value.routeKey = "other"; }],
  ["other grant", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_PLAN_CHANGED", (value) => { value.grantId = "directory:himawari-prod-workspace-20261012"; }],
  ["directory moved", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_PLAN_CHANGED", (value) => { value.canonicalPath = "/var/lib/himawari/qualification-workspace"; }],
  ["subdirectory missing", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_PLAN_CHANGED", (value) => { value.subdirectories = ["files"]; }],
  ["subdirectories reordered", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_PLAN_CHANGED", (value) => { value.subdirectories.reverse(); }],
  ["renewal requested", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_PLAN_CHANGED", (value) => { value.durationDays = 90; }],
  ["grant ID missing", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_PLAN_CHANGED", (value) => { delete value.grantId; }],
], validateWorkspacePlan);
throwsCode(() => validateWorkspacePlan(structuredClone(fourthPlan)), "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_PLAN_CHANGED", "fourth grant-creation plan");
throwsCode(() => validateWorkspacePlan(undefined), "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_PLAN_CHANGED", "plan missing");
count("workspacePlanRejections");
count("workspacePlanRejections");

assert.deepEqual(verifyExistingGrant(structuredClone(previousStrict.directoryGrants), structuredClone(frozen.authorization.directoryGrants), plan), grant);
count("existingGrantAccepted");
const bothGrants = (mutate) => (value) => { mutate(value.live[0]); mutate(value.frozen[0]); };
rejectAll("existingGrantRejections", { live: structuredClone(previousStrict.directoryGrants), frozen: structuredClone(frozen.authorization.directoryGrants) }, [
  ["live grants missing", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_REQUIRED", (value) => { value.live = undefined; }],
  ["second frozen grant", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_SET_CHANGED", (value) => { value.frozen.push({ ...value.frozen[0], grantId: "directory:other" }); value.live = structuredClone(value.frozen); }],
  ["frozen other grant", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_CHANGED", bothGrants((entry) => { entry.grantId = "directory:other"; })],
  ["frozen other route", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_CHANGED", bothGrants((entry) => { entry.routeKey = "other"; })],
  ["frozen other directory", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_CHANGED", bothGrants((entry) => { entry.displayPath = "/var/lib/himawari/qualification-workspace"; })],
  ["live metadata changed", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_CHANGED", (value) => { value.live[0].metadataSha256 = "a".repeat(64); }],
  ["live grant extended", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_CHANGED", (value) => { value.live[0].expiresAt = "2100-01-01T00:00:00.000Z"; }],
  ["live second grant", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_CHANGED", (value) => { value.live.push(structuredClone(value.live[0])); }],
  ["grant revoked", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_UNUSABLE", bothGrants((entry) => { entry.revokedAt = "2026-10-16T00:00:00.000Z"; })],
  ["grant expired", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_UNUSABLE", bothGrants((entry) => { entry.expiresAt = "2026-01-01T00:00:00.000Z"; })],
  ["grant unreadable", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_UNUSABLE", bothGrants((entry) => { entry.readAllowed = false; })],
  ["grant on other host", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_UNUSABLE", bothGrants((entry) => { entry.hostMatchesRoute = false; })],
  ["grant root not in snapshot", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_UNUSABLE", bothGrants((entry) => { entry.rootMatchesSnapshot = false; })],
  ["grant not usable", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_UNUSABLE", bothGrants((entry) => { entry.currentlyUsable = false; })],
], (value) => verifyExistingGrant(value.live, value.frozen, plan));
withWrites(() => writeGrant(3, { ...grantValue, expiresAt: "2100-01-01T00:00:00.000Z" }));
throwsCode(() => verifyExistingGrant(readDirectoryGrants(full, original, workspaceObserved), frozen.authorization.directoryGrants, plan), "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_GRANT_CHANGED", "grant renewed in database");
withWrites(() => writeGrant(2, grantValue));
assert.deepEqual(readDirectoryGrants(full, original, workspaceObserved), directoryGrants, "GRANT_RESTORE_FAILED");
count("existingGrantRejections");

assert.deepEqual(verifyWorkspaceIdentity(structuredClone(frozenWorkspace), structuredClone(frozenWorkspace), plan), frozenWorkspace);
count("workspaceIdentityAccepted");
rejectAll("workspaceIdentityRejections", { live: structuredClone(frozenWorkspace), frozen: structuredClone(frozenWorkspace) }, [
  ["frozen identity missing", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_IDENTITY_REQUIRED", (value) => { value.frozen = null; }],
  ["frozen on other path", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_IDENTITY_REQUIRED", (value) => { value.frozen.path = "/var/lib/himawari/qualification-workspace"; }],
  ["frozen subdirectory missing", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_SUBDIRECTORIES_CHANGED", (value) => { value.frozen.subdirectories.pop(); }],
  ["frozen subdirectories reordered", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_SUBDIRECTORIES_CHANGED", (value) => { value.frozen.subdirectories.reverse(); }],
  ["frozen root owner", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_OWNER_OR_MODE_CHANGED", (value) => { value.frozen.uid = 0; }],
  ["frozen other group", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_OWNER_OR_MODE_CHANGED", (value) => { value.frozen.gid = 0; }],
  ["frozen group-readable", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_OWNER_OR_MODE_CHANGED", (value) => { value.frozen.mode = "0750"; }],
  ["live directory replaced", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_IDENTITY_CHANGED", (value) => { value.live.inode = "12"; }],
  ["live root mode widened", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_IDENTITY_CHANGED", (value) => { value.live.mode = "0750"; }],
  ["live subdirectory replaced", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_IDENTITY_CHANGED", (value) => { value.live.subdirectories[1].inode = "13"; }],
  ["live subdirectory mode widened", "__PKT_LABEL_UPPER___MAINTENANCE_WORKSPACE_IDENTITY_CHANGED", (value) => { value.live.subdirectories[0].mode = "0755"; }],
], (value) => verifyWorkspaceIdentity(value.live, value.frozen, plan));
const workspaceRoot = mkdtempSync(path.join(process.env.HIMAWARI_TEST_TEMP_ROOT, "maintenance-workspace-"));
try {
  for (const name of ["files", "repos"]) mkdirSync(path.join(workspaceRoot, name), { mode: 0o700 });
  const observed = readExistingWorkspace(workspaceRoot);
  assert.deepEqual(Object.keys(observed), ["path", "device", "inode", "uid", "gid", "mode", "subdirectories"]);
  assert.deepEqual(observed.subdirectories.map((child) => child.name), ["files", "repos"]);
  assert(observed.path === workspaceRoot && observed.mode === "0700" && /^\d+$/.test(observed.device) && /^\d+$/.test(observed.inode), "WORKSPACE_IDENTITY_SHAPE_CHANGED");
  assert.deepEqual(readExistingWorkspace(workspaceRoot), observed);
  renameSync(path.join(workspaceRoot, "repos"), path.join(workspaceRoot, "repos-replaced"));
  mkdirSync(path.join(workspaceRoot, "repos"), { mode: 0o700 });
  assert.notEqual(readExistingWorkspace(workspaceRoot).subdirectories[1].inode, observed.subdirectories[1].inode, "REPLACED_DIRECTORY_NOT_DETECTED");
  rmSync(path.join(workspaceRoot, "repos-replaced"), { recursive: true });
  rmSync(path.join(workspaceRoot, "repos"), { recursive: true });
  symlinkSync(path.join(workspaceRoot, "files"), path.join(workspaceRoot, "repos"));
  throwsCode(() => readExistingWorkspace(workspaceRoot), "__PKT_LABEL_UPPER___DB_WORKSPACE_UNSAFE", "symlinked subdirectory");
  count("workspaceDirectoryRead");
} finally {
  rmSync(workspaceRoot, { recursive: true });
}

full.close();

const grantDb = new BetterSqlite3(":memory:");
grantDb.exec("CREATE TABLE product_state_records(key TEXT,owner_id TEXT,agent_id TEXT,revision INTEGER,value_json TEXT)");
grantDb.prepare("INSERT INTO product_state_records VALUES(?,?,?,?,?)").run(grantKey, "owner:one", "agent:one", 2, JSON.stringify(grantValue));
assert.deepEqual(readDirectoryGrants(grantDb, structuredClone(staticConfiguration), workspaceObserved), directoryGrants, "GRANT_READ_CHANGED_WITHOUT_MANIFEST");
count("grantReadWithoutManifest");
grantDb.prepare("UPDATE product_state_records SET value_json=? WHERE key=?").run(JSON.stringify({ ...grantValue, id: "directory:other" }), grantKey);
throwsCode(() => readDirectoryGrants(grantDb, original, workspaceObserved), "__PKT_LABEL_UPPER___DB_GRANT_ID_MISMATCH", "grant id changed in database");
grantDb.prepare("UPDATE product_state_records SET value_json=? WHERE key=?").run(JSON.stringify({ ...grantValue, canonicalRootId: "1:8" }), grantKey);
throwsCode(() => readDirectoryGrants(grantDb, original, workspaceObserved), "__PKT_LABEL_UPPER___DB_GRANT_ROOT_NOT_BOUND", "grant bound to other directory");
count("grantReadRejections");
grantDb.close();

const samplerRoot = mkdtempSync(path.join(process.env.HIMAWARI_TEST_TEMP_ROOT, "maintenance-fixture-"));
let samplerReadback;
try {
  mkdirSync(path.join(samplerRoot, "data"), { mode: 0o700 });
  mkdirSync(path.join(samplerRoot, "recovery-points"), { mode: 0o700 });
  const temporary = path.join(samplerRoot, "recovery-points", ".fixture-backup.verify-owned");
  mkdirSync(temporary, { mode: 0o700 });
  writeFileSync(path.join(temporary, "product.sqlite.plaintext.tmp"), "FICTITIOUS_PLAINTEXT_FIXTURE".repeat(1000), { mode: 0o600 });
  const sampler = new Worker(new URL("./maintenance-space-sampler.mjs", import.meta.url), { workerData: { stateRoot: samplerRoot, backupId: "fixture-backup" }, execArgv: [] });
  await new Promise((resolve, reject) => {
    sampler.on("error", reject);
    sampler.on("message", (message) => {
      if (message.kind === "ready") sampler.postMessage({ kind: "stop" });
      if (message.kind === "result") samplerReadback = message.result;
    });
    sampler.on("exit", (code) => code === 0 ? resolve() : reject(new Error("FIXTURE_SAMPLER_EXIT_FAILED")));
  });
  assert.deepEqual(samplerReadback.errors, []);
  assert(samplerReadback.samples >= 2);
  assert.equal(samplerReadback.temporaryPeakBytes, "FICTITIOUS_PLAINTEXT_FIXTURE".length * 1000);
  assert(samplerReadback.temporaryPeakAllocatedBytes >= samplerReadback.temporaryPeakBytes);
  assert(samplerReadback.minimumRootAvailableBytes > 0);
  assert(samplerReadback.observedTemporaryPaths.includes(temporary));
} finally {
  rmSync(samplerRoot, { recursive: true });
}
assert.deepEqual(spaceSamplingWarnings(false, { errors: [] }), []);
assert.deepEqual(spaceSamplingWarnings(false, { errors: [{ code: "EACCES", stage: "temporary-tree" }] }), [{ code: "EACCES", stage: "temporary-tree" }]);
assert.deepEqual(spaceSamplingWarnings(true, undefined), [{ code: "SAMPLER_EXIT_FAILED", stage: "worker" }, { code: "SAMPLER_RESULT_MISSING", stage: "worker" }]);
assert(!/SPACE_SAMPLING_FAILED|SPACE_SAMPLER_NOT_READY/.test(maintenanceCli.toString()), "SPACE_SAMPLING_MUST_STAY_A_WARNING");
count("spaceSamplingWarningsNotFatal");
process.stdout.write(JSON.stringify({ passed: true, scope: "__PKT_LABEL__ configuration stages (original, static root and capability manifest removed), startup authority, real-sqlite S0 gate and stopped-service history digests, existing workspace grant and directory identity, space sampling warnings", fixtureSource: fileURLToPath(import.meta.url), counts, samplerReadback, doesNotProveProductionState: true }) + "\n");
