import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
export const generatedFilesVariable = "HIMAWARI_GENERATED_FILES";
export const leftToQueue = "left-to-queue";
export const sentToQueue = "sent-to-queue";
export const generatedFilesMarker = "CI_GENERATED_FILES ";
export const generatedCommitSubject = "merge-queue: 重新生成自动生成的文件";
const outbox = ".ci-output/generated";
const maximumFiles = 500;
const maximumBytes = 5 * 1024 * 1024;

export function loadGenerators(root = repositoryRoot) {
  const { schemaVersion, generators } = JSON.parse(
    readFileSync(path.join(root, "ci/generated-files.json"), "utf8"),
  );
  if (schemaVersion !== 1 || !Array.isArray(generators) || generators.length === 0)
    throw new Error("GENERATED_FILES_REGISTRY_INVALID");
  return generators;
}

export const isGeneratedPath = (file, generators) =>
  typeof file === "string" &&
  path.posix.normalize(file) === file &&
  generators.some(({ paths }) => paths.some((prefix) => file.startsWith(prefix)));

export function settleGenerated(
  files,
  { write = false, mode = process.env[generatedFilesVariable], root = repositoryRoot, say } = {},
) {
  const stale = [...files].filter(([file, content]) => {
    const target = path.join(root, file);
    return (existsSync(target) ? readFileSync(target, "utf8") : null) !== content;
  });
  if (write) {
    for (const [file, content] of stale) {
      const target = path.join(root, file);
      if (content === null) rmSync(target);
      else {
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, content);
      }
    }
    return [];
  }
  const names = stale.map(([file]) => file);
  if (names.length === 0) return names;
  if (mode === leftToQueue) {
    (say ?? console.warn)(`GENERATED_FILES_LEFT_TO_QUEUE ${names.join(" ")}`);
    return [];
  }
  if (mode === sentToQueue) {
    mkdirSync(path.join(root, outbox), { recursive: true });
    for (const [file, content] of stale)
      writeFileSync(
        path.join(root, outbox, `${createHash("sha256").update(file).digest("hex")}.json`),
        JSON.stringify({ file, content }),
      );
  }
  return names;
}

export function packGenerated(directory) {
  if (!existsSync(directory)) return null;
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(path.join(directory, name), "utf8")));
  return files.length === 0
    ? null
    : `${generatedFilesMarker}${gzipSync(JSON.stringify(files)).toString("base64")}`;
}

export function generatedFromLogs(logs, generators) {
  const files = new Map();
  for (const line of logs.flatMap((log) => log.split("\n"))) {
    const at = line.indexOf(generatedFilesMarker);
    if (at < 0) continue;
    const packed = Buffer.from(line.slice(at + generatedFilesMarker.length).trim(), "base64");
    for (const { file, content } of JSON.parse(
      gunzipSync(packed, { maxOutputLength: maximumBytes }).toString("utf8"),
    )) {
      if (!isGeneratedPath(file, generators) || !(content === null || typeof content === "string"))
        throw new Error(`GENERATED_FILES_REFUSED ${file}`);
      if (files.has(file) && files.get(file) !== content)
        throw new Error(`GENERATED_FILES_DISAGREE ${file}`);
      files.set(file, content);
    }
  }
  if (files.size > maximumFiles) throw new Error(`GENERATED_FILES_REFUSED count=${files.size}`);
  return files;
}

export const generatedCommitMessage = (files) =>
  [
    generatedCommitSubject,
    "",
    ...[...files].map(([file, content]) => `- ${file}${content === null ? "（删掉）" : ""}`),
    "",
    "Docs: none",
    "Incident: none",
    "Layer-0-tests: none",
  ].join("\n");

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const packed = packGenerated(path.join(repositoryRoot, outbox));
  process.stdout.write(`${packed ?? "CI_GENERATED_FILES_CURRENT"}\n`);
}
