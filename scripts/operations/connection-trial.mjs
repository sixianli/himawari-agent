import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const DIRECT = Object.freeze({
  provider: "go",
  gateway: "opencode-go",
  baseUrl: "https://opencode.ai/inference/go",
  model: "deepseek-v4.1-flash",
  version: "connection-trial",
});

function throughDirect(value, from) {
  if (typeof value === "string")
    return value.startsWith(`${from}:`) ? `${DIRECT.provider}:${value.split("/").at(-1)}` : value;
  if (Array.isArray(value)) return value.map((entry) => throughDirect(entry, from));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, throughDirect(entry, from)]),
  );
}

export function directConfiguration(configuration, secretRef, baseUrl = DIRECT.baseUrl) {
  const primary = configuration.modelDescriptors.find(
    ({ role, baseUrl: address }) => role === "primary" && address !== undefined,
  );
  if (primary === undefined) throw new Error("CONNECTION_TRIAL_NOTHING_CONNECTED");
  const key = configuration.secretReferences.find(({ ref }) => ref === primary.secretRef);
  const { speech: _spokenThroughMagpie, ...rest } = configuration;
  return {
    ...rest,
    runPolicy: throughDirect(configuration.runPolicy, primary.provider),
    modelDescriptors: [
      { ...primary, ...DIRECT, baseUrl, secretRef },
      ...configuration.modelDescriptors.filter(({ role }) => role !== "primary"),
    ],
    secretReferences: [
      ...configuration.secretReferences,
      { ...key, ref: secretRef, version: "v1" },
    ],
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [from, to, secretRef, baseUrl] = process.argv.slice(2);
  const configuration = JSON.parse(readFileSync(from, "utf8"));
  writeFileSync(to, JSON.stringify(directConfiguration(configuration, secretRef, baseUrl)), {
    mode: 0o600,
  });
}
