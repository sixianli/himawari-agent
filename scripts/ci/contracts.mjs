import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv from "ajv";

export {
  artifactPlatformKey,
  buildPlatformKey,
  hostArch,
  hostOs,
  hostPlatform,
  supportedPlatforms,
} from "./platforms.mjs";

export const linuxRunnerLabel = "ubuntu-24.04";
export const gateRunnerLabel = "ubuntu-24.04";
export const armRunnerLabel = "ubuntu-24.04-arm";
export const macRunnerLabel = "macos-26";
export const hostedRunnerLabels = Object.freeze([linuxRunnerLabel, armRunnerLabel, macRunnerLabel]);
export const legacyRunnerLabels = Object.freeze({
  linux: "ci-vps",
  gate: "ci-vps-gate",
  arm: "ci-arm",
});
export const armChecks = Object.freeze(["policy", "tooling", "security"]);
export const legacyArmChecks = Object.freeze(["policy", "static", "tooling", "security"]);
export const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
export const identityFields = [
  "repository",
  "event",
  "runId",
  "attempt",
  "testedSha",
  "headSha",
  "baseSha",
  "policySha256",
  "toolchainSha256",
  "initialization",
];
export const identityDiffers = (recorded, current, field) =>
  field === "attempt"
    ? !(
        Number.isSafeInteger(recorded?.attempt) &&
        recorded.attempt >= 1 &&
        recorded.attempt <= current.attempt
      )
    : recorded?.[field] !== current[field];
export const contextDiffers = (recorded, current) =>
  Object.keys(current).find((field) => identityDiffers(recorded, current, field));
export const readJson = (filename) => JSON.parse(readFileSync(filename, "utf8"));
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const fileSha256 = (filename) => sha256(readFileSync(filename));
export const memberId = (checkId, matrixKey) => `${checkId}/${matrixKey}`;
const ajv = new Ajv({ allErrors: true, strict: true });
const policySchema = readJson(path.join(repositoryRoot, "ci/policy.schema.json"));
const resultSchema = readJson(path.join(repositoryRoot, "ci/result.schema.json"));
const validators = {
  CheckPolicy: ajv.compile(policySchema),
  ...Object.fromEntries(
    Object.entries(resultSchema.definitions).map(([name, schema]) => [name, ajv.compile(schema)]),
  ),
};

export function validateRecord(name, value) {
  if (name === "CoveragePolicy" && !validators.CoveragePolicy) {
    validators.CoveragePolicy = ajv.compile(
      readJson(path.join(repositoryRoot, "ci/coverage.schema.json")),
    );
  }
  const validate = validators[name];
  if (!validate) throw new Error(`Unknown record schema: ${name}`);
  if (!validate(value))
    throw new Error(`${name}: ${ajv.errorsText(validate.errors, { separator: "; " })}`);
  return value;
}

export function contextIdentity(context) {
  return Object.fromEntries(identityFields.map((key) => [key, context[key]]));
}

export function activeMembers(check) {
  return check.members.filter((member) => member.paused !== true);
}

export function membersForEvent(check, event) {
  return activeMembers(check).filter(
    (member) => member.events === undefined || member.events.includes(event),
  );
}

function reportingMembers(policy, select) {
  validateRecord("CheckPolicy", policy);
  return policy.checks
    .filter((check) => check.id !== "required")
    .flatMap((check) =>
      select(check).map((member) => ({
        check,
        member,
        id: memberId(check.id, member.key),
      })),
    );
}

export function expectedMembers(policy, event) {
  if (!policy?.events?.includes(event)) throw new Error(`CI_EVENT_UNSUPPORTED ${event}`);
  return reportingMembers(policy, (check) => membersForEvent(check, event));
}

export function deferredMembers(policy, event) {
  if (!policy?.events?.includes(event)) throw new Error(`CI_EVENT_UNSUPPORTED ${event}`);
  return reportingMembers(policy, (check) =>
    activeMembers(check).filter(
      (member) => member.events !== undefined && !member.events.includes(event),
    ),
  );
}

export function safeRelativePath(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !path.isAbsolute(value) &&
    !value.includes("\\") &&
    !value.includes("\0") &&
    value.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

export function existingInside(root, relativePath) {
  if (!safeRelativePath(relativePath)) throw new Error(`Unsafe evidence path: ${relativePath}`);
  const realRoot = realpathSync(root);
  const target = realpathSync(path.join(realRoot, relativePath));
  if (!target.startsWith(`${realRoot}${path.sep}`))
    throw new Error(`Evidence escapes root: ${relativePath}`);
  return target;
}

export function parseArguments(argv, allowed) {
  const output = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (
      !allowed.includes(key) ||
      Object.hasOwn(output, key) ||
      argv[i + 1] === undefined ||
      argv[i + 1].startsWith("--")
    ) {
      throw new Error(`Invalid or duplicate argument: ${key}`);
    }
    output[key] = argv[i + 1];
  }
  return output;
}

export const githubExpression = (expression) => `\${{ ${expression} }}`;
