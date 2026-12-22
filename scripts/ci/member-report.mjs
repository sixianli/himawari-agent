import { appendFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { parseArguments, readJson, validateRecord } from "./contracts.mjs";

export const PACKED_LIMIT = 8 * 1024;
const UNPACKED_LIMIT = 4 * 1024 * 1024;
const OUTPUT_KEY = /^[a-z][a-z0-9-]*$/u;
const PACKED = /^[A-Za-z0-9+/]+={0,2}$/u;

export function packResult(result) {
  const packed = gzipSync(JSON.stringify(validateRecord("CheckResult", result)), {
    level: 9,
  }).toString("base64");
  if (packed.length > PACKED_LIMIT)
    throw new Error(`CI_REPORT_TOO_LARGE bytes=${packed.length} limit=${PACKED_LIMIT}`);
  return packed;
}

export function unpackResult(packed) {
  if (!PACKED.test(packed)) throw new Error("CI_REPORT_UNREADABLE");
  try {
    return JSON.parse(
      gunzipSync(Buffer.from(packed, "base64"), { maxOutputLength: UNPACKED_LIMIT }),
    );
  } catch {
    throw new Error("CI_REPORT_UNREADABLE");
  }
}

export function reportsFromNeeds(needs, policy) {
  const reports = [];
  for (const check of policy.checks)
    for (const { key } of check.members) {
      const packed = needs?.[check.id]?.outputs?.[key];
      if (packed) reports.push({ source: `${check.id}/${key}`, result: unpackResult(packed) });
    }
  return reports;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArguments(argv, ["--from", "--output-key"]);
  if (!args["--from"] || !OUTPUT_KEY.test(args["--output-key"] ?? ""))
    throw new Error("CI_REPORT_INPUT_REQUIRED");
  if (!env.GITHUB_OUTPUT) throw new Error("GITHUB_OUTPUT_REQUIRED");
  const packed = packResult(readJson(path.join(args["--from"], "result.json")));
  appendFileSync(env.GITHUB_OUTPUT, `${args["--output-key"]}=${packed}\n`);
  return `CI_REPORT_PACKED ${args["--output-key"]} ${packed.length} bytes`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    process.stdout.write(`${main()}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
