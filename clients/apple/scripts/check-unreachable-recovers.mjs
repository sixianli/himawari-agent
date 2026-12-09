import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = path.resolve(appleRoot, "../..");

export const REGISTRY = "clients/apple/unreachable-recovery.json";
export const MARKER = "连不上";

function swiftAndStrings(directory, found = []) {
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) swiftAndStrings(full, found);
    else if (name.endsWith(".swift") || name === "Localizable.strings") found.push(full);
  }
  return found;
}

export function findUnreachableTexts(source, relativeFile) {
  const found = [];
  if (relativeFile.endsWith("Localizable.strings")) {
    if (!relativeFile.includes("/zh-Hans.lproj/")) return found;
    const module = relativeFile.split("/")[1];
    for (const match of source.matchAll(/^"([^"]+)"\s*=\s*"([^"]*)";/gmu)) {
      if (match[2].includes(MARKER)) found.push({ id: `${module}:${match[1]}`, text: match[2] });
    }
    return found;
  }
  for (const match of source.matchAll(/"((?:[^"\\\n]|\\.)*)"/gu)) {
    if (match[1].includes(MARKER))
      found.push({ id: `${relativeFile}#${match[1]}`, text: match[1] });
  }
  return found;
}

export function checkRegistry(texts, registry, readFile) {
  const problems = [];
  const entries = registry.texts ?? {};
  const seen = new Set();
  for (const { id } of texts) {
    seen.add(id);
    const entry = entries[id];
    if (!entry) {
      problems.push(`UNREACHABLE_TEXT_UNREGISTERED ${id}`);
      continue;
    }
    const recovers = entry.recovers ?? [];
    if (recovers.length === 0 && !(typeof entry.notAPage === "string" && entry.notAPage.trim())) {
      problems.push(`UNREACHABLE_TEXT_NO_RECOVERY_TEST ${id}`);
    }
    for (const test of recovers) {
      const [file, name] = test.split("::");
      const source = file && name ? readFile(file) : null;
      if (source === null || !new RegExp(`func ${name}\\b`, "u").test(source)) {
        problems.push(`UNREACHABLE_RECOVERY_TEST_MISSING ${id} ${test}`);
      }
    }
  }
  for (const id of Object.keys(entries)) {
    if (!seen.has(id)) problems.push(`UNREACHABLE_REGISTRY_STALE ${id}`);
  }
  return problems;
}

export function checkUnreachableRecovers(root = repositoryRoot) {
  const sources = path.join(root, "clients/apple/Sources");
  const texts = swiftAndStrings(sources).flatMap((file) =>
    findUnreachableTexts(
      readFileSync(file, "utf8"),
      path
        .relative(root, file)
        .split(path.sep)
        .join("/")
        .replace(/^clients\/apple\//u, ""),
    ),
  );
  const registry = JSON.parse(readFileSync(path.join(root, REGISTRY), "utf8"));
  const readFile = (relative) => {
    const full = path.join(root, relative);
    return existsSync(full) ? readFileSync(full, "utf8") : null;
  };
  return { texts, problems: checkRegistry(texts, registry, readFile) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { texts, problems } = checkUnreachableRecovers();
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    console.error(
      `见 ${REGISTRY}：显示“${MARKER}”的界面必须登记一条证明它会自己恢复的测试，或写明它不是会停住的页面`,
    );
    process.exit(1);
  }
  console.log(`UNREACHABLE_RECOVERS_PASSED texts=${texts.length}`);
}
