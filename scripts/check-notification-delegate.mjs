import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DIRECTORIES = [
  "clients/apple/Sources/HimawariShell",
  "clients/apple/Sources/HimawariListen",
];

export function findAsyncDelegates(source, file) {
  const flat = source.replace(/\s+/gu, " ");
  const found = [];
  const pattern = /func userNotificationCenter\(.*?\)\s*(async[^{]*)\{/gu;
  for (let match = pattern.exec(flat); match; match = pattern.exec(flat)) {
    if (/\bwithCompletionHandler\b/u.test(match[0])) continue;
    found.push({ file, text: match[0].slice(0, 120) });
  }
  return found;
}

function swiftFiles(directory) {
  const result = [];
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) result.push(...swiftFiles(full));
    else if (name.endsWith(".swift")) result.push(full);
  }
  return result;
}

export function checkNotificationDelegates(base = root) {
  const problems = [];
  for (const directory of DIRECTORIES) {
    for (const file of swiftFiles(path.join(base, directory))) {
      problems.push(...findAsyncDelegates(readFileSync(file, "utf8"), path.relative(base, file)));
    }
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkNotificationDelegates();
  for (const p of problems) console.error(`NOTIFICATION_DELEGATE_ASYNC ${p.file}: ${p.text}`);
  if (problems.length > 0) {
    console.error(
      "iOS notification delegate methods must use the withCompletionHandler form and call the handler from a MainActor task: the async form calls UIKit's snapshot update from a background thread and the app aborts (I-261202).",
    );
    process.exit(1);
  }
}
