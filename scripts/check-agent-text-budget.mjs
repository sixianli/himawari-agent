import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const ALWAYS_LOADED = Object.freeze(["AGENTS.md", "CLAUDE.md", ".claude/rules"]);
export const AGENT_DEFINITIONS = ".claude/agents";
export const BUDGET_BYTES = 26_000;

function markdownUnder(root, entry) {
  const absolute = path.join(root, entry);
  if (!existsSync(absolute)) return [];
  if (!statSync(absolute).isDirectory()) return [entry];
  return readdirSync(absolute, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => path.join(entry, name));
}

export function agentDescription(text) {
  const front = /^---\n([\s\S]*?)\n---/u.exec(text);
  if (!front) return "";
  return front[1]
    .split("\n")
    .filter((line) => /^(?:name|description):/u.test(line))
    .join("\n");
}

export function measure(root) {
  const files = ALWAYS_LOADED.flatMap((entry) => markdownUnder(root, entry)).map((file) => ({
    file,
    bytes: Buffer.byteLength(readFileSync(path.join(root, file), "utf8")),
  }));
  const agents = markdownUnder(root, AGENT_DEFINITIONS).map((file) => ({
    file: `${file} (name and description)`,
    bytes: Buffer.byteLength(agentDescription(readFileSync(path.join(root, file), "utf8"))),
  }));
  const all = [...files, ...agents];
  return { files: all, total: all.reduce((sum, { bytes }) => sum + bytes, 0) };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const { files, total } = measure(root);
  for (const { file, bytes } of [...files].sort((a, b) => b.bytes - a.bytes))
    console.log(`AGENT_TEXT ${bytes} ${file}`);
  if (total > BUDGET_BYTES) {
    console.error(
      `AGENT_TEXT_OVER_BUDGET total=${total} budget=${BUDGET_BYTES}: every session loads these files before it starts. Turn the new rule into a check (npm run check step, hook or test) whose failure message says how to fix it, move situational detail to a file under .agents/instructions/ linked from AGENTS.md, or delete text that restates code.`,
    );
    return 1;
  }
  console.log(`AGENT_TEXT_WITHIN_BUDGET total=${total} budget=${BUDGET_BYTES}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
