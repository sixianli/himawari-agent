import assert from "node:assert/strict";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { pathToFileURL } from "node:url";
import {
  approvedEmbeddingDescriptor, approvedModelLimits, approvedModelRef, approvedPictureMaker, approvedPublicFetchBytes, approvedSpeech, approvedVoiceCall, configurationStage,
  loadBinding, newPrefix, operations, readLiveUpgradeAuthorization, readOriginalConfiguration, requireAppliedConfigurationStage,
  retainedJson, sha, staticRootConfiguration, staticRootConfigurationBytes, staticRootConfigurationSha256,
} from "./maintenance-common.mjs";
import { fixed } from "../s0-db/read-s0-db.mjs";

const action = "S7_CONFIG_STAGE";

async function applyStaticRootConfiguration(binding) {
  const configPath = binding.paths.config;
  const nextPath = `${configPath}.next`;
  assert.equal(sha(readFileSync(configPath)), binding.service.oldConfigSha256, "__PKT_LABEL_UPPER___MAINTENANCE_ORIGINAL_CONFIG_REQUIRED");
  assert.throws(() => lstatSync(nextPath), { code: "ENOENT" }, "__PKT_LABEL_UPPER___MAINTENANCE_CONFIG_NEXT_PRESENT");
  const original = readOriginalConfiguration(binding);
  const bytes = staticRootConfigurationBytes(original);
  assert.equal(sha(bytes), staticRootConfigurationSha256(binding), "__PKT_LABEL_UPPER___MAINTENANCE_STATIC_ROOT_CONFIG_BYTES_CHANGED");
  const applied = staticRootConfiguration(original);
  if (configurationStage(original, applied) === "original") assert.equal(sha(bytes), binding.service.oldConfigSha256, "__PKT_LABEL_UPPER___MAINTENANCE_UNCHANGED_CONFIG_BYTES_DIFFER");
  writeFileSync(nextPath, bytes, { flag: "wx", mode: 0o600 });
  try {
    const nextInfo = lstatSync(nextPath);
    assert(nextInfo.isFile() && nextInfo.uid === process.getuid() && (nextInfo.mode & 0o777) === 0o600 && sha(readFileSync(nextPath)) === sha(bytes), "__PKT_LABEL_UPPER___MAINTENANCE_CONFIG_NEXT_READBACK_FAILED");
    const platform = await import(pathToFileURL(`${newPrefix}/lib/himawari-agent/node_modules/@himawari-agent/platform-node/dist/index.js`).href);
    const loaded = await new platform.JsonFileConfigurationPort(nextPath).load();
    assert(loaded.http !== undefined && !Object.hasOwn(loaded.http, "staticRoot"), "__PKT_LABEL_UPPER___MAINTENANCE_NEW_RUNTIME_KEPT_STATIC_ROOT");
    const model = loaded.modelDescriptors?.find((entry) => entry.ref === approvedModelRef);
    assert(model && model.contextWindow === approvedModelLimits.contextWindow && model.maxTokens === approvedModelLimits.maxTokens, "__PKT_LABEL_UPPER___MAINTENANCE_NEW_RUNTIME_REJECTED_MODEL_LIMITS");
    assert(!Object.hasOwn(loaded, "budgets") && loaded.runPolicy?.publicFetch?.maximumBytes === approvedPublicFetchBytes, "__PKT_LABEL_UPPER___MAINTENANCE_NEW_RUNTIME_REJECTED_PUBLIC_FETCH");
    if (approvedEmbeddingDescriptor !== null) {
      const embedding = loaded.modelDescriptors?.find((entry) => entry.role === "embedding");
      assert(embedding && embedding.provider === approvedEmbeddingDescriptor.provider && embedding.model === approvedEmbeddingDescriptor.model && embedding.dimensions === approvedEmbeddingDescriptor.dimensions && loaded.memory?.dimensions === approvedEmbeddingDescriptor.dimensions, "__PKT_LABEL_UPPER___MAINTENANCE_NEW_RUNTIME_REJECTED_EMBEDDING");
    }
    if (approvedSpeech !== null) assert.deepEqual({ ...loaded.speech }, { ...approvedSpeech }, "__PKT_LABEL_UPPER___MAINTENANCE_NEW_RUNTIME_REJECTED_SPEECH");
    if (approvedVoiceCall !== null) assert.deepEqual(JSON.parse(JSON.stringify(loaded.voiceCall)), { ...approvedVoiceCall }, "__PKT_LABEL_UPPER___MAINTENANCE_NEW_RUNTIME_REJECTED_VOICE_CALL");
    if (approvedPictureMaker !== null) assert.deepEqual({ ...loaded.pictureMaker }, { ...approvedPictureMaker }, "__PKT_LABEL_UPPER___MAINTENANCE_NEW_RUNTIME_REJECTED_PICTURE_MAKER");
  } catch (error) {
    rmSync(nextPath, { force: true });
    throw error;
  }
  renameSync(nextPath, configPath);
  const info = lstatSync(configPath);
  assert(info.isFile() && info.uid === process.getuid() && (info.mode & 0o777) === 0o600 && sha(readFileSync(configPath)) === sha(bytes), "__PKT_LABEL_UPPER___MAINTENANCE_CONFIG_READBACK_FAILED");
  requireAppliedConfigurationStage(original, applied, JSON.parse(readFileSync(fixed.configuration)));
  return { path: configPath, beforeSha256: binding.service.oldConfigSha256, afterSha256: sha(bytes), bytes: bytes.length };
}

async function main() {
  const binding = loadBinding();
  const report = { schemaVersion: "himawari.__PKT_LABEL__-change-maintenance.v1", action, startedAt: new Date().toISOString(), actor: { uid: process.getuid(), account: "himawari-prod", hostname: hostname() }, bindingSha256: sha(readFileSync(`${operations}/inputs/bindings.json`)), passed: false };
  retainedJson("s7_config_stage-started.json", report);
  try {
    const preupgrade = readLiveUpgradeAuthorization(binding);
    report.preupgradeAuthorization = retainedJson("s7-preupgrade-authorization.json", preupgrade);
    report.authorizationVerification = { passed: true, configurationSha256: preupgrade.configurationSha256, authorizationSha256: report.preupgradeAuthorization.sha256, checkedAt: preupgrade.checkedAt };
    report.configuration = retainedJson("s7-config-apply.json", await applyStaticRootConfiguration(binding));
    const authorization = readLiveUpgradeAuthorization(binding);
    assert.equal(authorization.configurationSha256, staticRootConfigurationSha256(binding), "__PKT_LABEL_UPPER___MAINTENANCE_STATIC_ROOT_CONFIG_BYTES_CHANGED");
    report.authorization = retainedJson("s7-static-root-authorization.json", authorization);
    report.passed = true;
    report.finishedAt = new Date().toISOString();
    const retained = retainedJson("s7_config_stage-result.json", report);
    process.stdout.write(JSON.stringify({ passed: true, action, evidence: retained, productionPaidChatVerified: false }) + "\n");
  } catch (error) {
    report.finishedAt = new Date().toISOString();
    report.failureCode = "__PKT_LABEL_UPPER___DEPLOY_MAINTENANCE_STOPPED";
    const firstLine = error instanceof Error ? error.message.split("\n")[0] : "";
    report.failedCondition = /^[A-Z0-9_]+(:[A-Za-z0-9._-]+)?$/.test(firstLine) ? firstLine : "__PKT_LABEL_UPPER___DEPLOY_MAINTENANCE_UNEXPECTED_FAILURE";
    report.failureDetail = unexpectedFailureDetail(error);
    const retained = retainedJson("s7_config_stage-failure.json", report);
    process.stdout.write(JSON.stringify({ passed: false, action, failureCode: report.failureCode, evidence: retained }) + "\n");
    process.exitCode = 1;
  }
}

export function unexpectedFailureDetail(error) {
  const detail = { code: precheckFailureCode(error) };
  if (typeof error?.details?.field === "string") detail.field = error.details.field.replace(/[^A-Za-z0-9._\[\]-]/g, "?").slice(0, 160);
  if (error instanceof Error) {
    detail.message = error.message.split("\n")[0].replace(/[^A-Za-z0-9 ._:/'"()\[\]{},=<>-]/g, "?").slice(0, 240);
    const frame = (error.stack ?? "").split("\n").find((line) => /^\s+at .*\.mjs:\d+:\d+\)?$/.test(line));
    if (frame) detail.frame = frame.trim().replace(/^at /, "").slice(0, 240);
  }
  return detail;
}

export function precheckFailureCode(error) {
  const firstLine = error instanceof Error ? error.message.split("\n")[0] : "";
  if (/^[A-Z0-9_]+(:[A-Za-z0-9._-]+)?$/.test(firstLine)) return firstLine;
  if (typeof error?.code === "string" && /^[A-Z0-9_]+$/.test(error.code)) return `${error.code}${typeof error.path === "string" ? ":" + error.path : ""}`;
  return error instanceof Error ? error.name : typeof error;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== action) {
    process.stderr.write("__PKT_LABEL_UPPER___MAINTENANCE_ARGUMENT_INVALID\n");
    process.exitCode = 1;
  } else {
    try {
      await main();
    } catch (error) {
      process.stderr.write(`__PKT_LABEL_UPPER___MAINTENANCE_PRECHECK_FAILED ${precheckFailureCode(error)}\n`);
      process.exitCode = 1;
    }
  }
}
