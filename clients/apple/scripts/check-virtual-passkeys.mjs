import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = path.resolve(appleRoot, "../..");

export const NAMES =
  /VirtualPasskeys|HIMAWARI_VIRTUAL_PASSKEY_ORIGIN|StagedSenses|StagedFilm|StagedScreen|StagedCallSound|HIMAWARI_STAGED_SENSES/u;
export const TEST_ONLY = [/^clients\/apple\/Tests\//u, /^clients\/apple\/App\/UITests\//u];
export const RELEASE_SCRIPTS = [
  "clients/apple/scripts/testflight.sh",
  "clients/apple/scripts/mac-release.sh",
];
export const BINARY_CHECK = 'check-no-virtual-passkeys.sh" "$app"';

function debugOnly(condition, branch) {
  const expression = condition.trim();
  if (expression.includes("||")) return false;
  const terms = expression.split("&&").map((term) => term.trim());
  if (branch === "else") return terms.length === 1 && terms[0] === "!DEBUG";
  return terms.includes("DEBUG");
}

export function outsideDebug(source) {
  const stack = [];
  const lines = [];
  source.split("\n").forEach((line, index) => {
    const directive = line.trim().match(/^#(if|elseif|else|endif)\b\s*(.*)$/u);
    if (directive) {
      const [, keyword, rest] = directive;
      if (keyword === "if") stack.push({ condition: rest, branch: "if" });
      else if (keyword === "elseif" && stack.length > 0)
        stack[stack.length - 1] = { condition: rest, branch: "elseif" };
      else if (keyword === "else" && stack.length > 0)
        stack[stack.length - 1] = {
          ...stack[stack.length - 1],
          branch: "else",
        };
      else if (keyword === "endif") stack.pop();
      return;
    }
    if (!NAMES.test(line)) return;
    if (stack.some((frame) => debugOnly(frame.condition, frame.branch))) return;
    lines.push(index + 1);
  });
  return lines;
}

function swiftFiles(directory, relative = "") {
  const found = [];
  for (const entry of readdirSync(path.join(directory, relative), {
    withFileTypes: true,
  })) {
    const next = path.join(relative, entry.name);
    if (entry.isDirectory()) found.push(...swiftFiles(directory, next));
    else if (entry.name.endsWith(".swift")) found.push(next);
  }
  return found;
}

export function checkSources(files) {
  const errors = [];
  for (const { file, source } of files) {
    if (TEST_ONLY.some((pattern) => pattern.test(file))) continue;
    for (const line of outsideDebug(source))
      errors.push(
        `VIRTUAL_PASSKEYS_OUTSIDE_DEBUG ${file}:${line} the test-only virtual passkey authenticator and staged camera and microphone must stay inside #if DEBUG so Release builds cannot contain it`,
      );
  }
  return errors;
}

export function checkReleaseScripts(read) {
  return RELEASE_SCRIPTS.filter((file) => !read(file).includes(BINARY_CHECK)).map(
    (file) =>
      `VIRTUAL_PASSKEYS_RELEASE_UNCHECKED ${file} must run clients/apple/scripts/check-no-virtual-passkeys.sh on the archived app`,
  );
}

export function checkRepository(root = repositoryRoot) {
  const read = (file) => readFileSync(path.join(root, file), "utf8");
  const files = swiftFiles(path.join(root, "clients/apple")).map((relative) => {
    const file = path.posix.join("clients/apple", relative.split(path.sep).join("/"));
    return { file, source: read(file) };
  });
  return [...checkSources(files), ...checkReleaseScripts(read)];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = checkRepository();
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    console.error(`VIRTUAL_PASSKEYS_FAILED ${errors.length}`);
    process.exit(1);
  }
  console.log("VIRTUAL_PASSKEYS_PASSED");
}
