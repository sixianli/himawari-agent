import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
export const generatedFilesMarker = "CI_GENERATED_FILES ";
export const generatedCommitSubject = "merge-queue: 重新生成自动生成的文件";
export const generatedOutbox = ".ci-output/generated";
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

function unpackGenerated(packed) {
  try {
    const files = JSON.parse(
      gunzipSync(Buffer.from(packed.trim(), "base64"), { maxOutputLength: maximumBytes }).toString(
        "utf8",
      ),
    );
    return files.map(({ file, content }) => ({ file, content }));
  } catch (error) {
    throw new Error(`GENERATED_FILES_UNREADABLE ${error.code ?? error.name}`);
  }
}

export function generatedFromLogs(logs, generators) {
  const files = new Map();
  for (const line of logs.flatMap((log) => log.split("\n"))) {
    const at = line.indexOf(generatedFilesMarker);
    if (at < 0) continue;
    for (const { file, content } of unpackGenerated(line.slice(at + generatedFilesMarker.length))) {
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
  const packed = packGenerated(path.join(repositoryRoot, generatedOutbox));
  process.stdout.write(`${packed ?? "CI_GENERATED_FILES_CURRENT"}\n`);
}
