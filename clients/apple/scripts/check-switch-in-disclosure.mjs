import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const SWITCH = /\b(?:Toggle|ServerSwitch)\s*[({]/gu;
const CLOSING = { "(": ")", "{": "}" };

function closingOf(source, open) {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === source[open]) depth += 1;
    else if (source[index] === CLOSING[source[open]]) depth -= 1;
    if (depth === 0) return index;
  }
  return source.length;
}

function past(source, from, opener) {
  const open = from + source.slice(from).search(/\S/u);
  return source[open] === opener ? closingOf(source, open) + 1 : from;
}

export function findSwitchesInsideDisclosures(source, file) {
  return [...source.matchAll(/\bDisclosureGroup\b/gu)].flatMap(({ index, 0: name }) => {
    const content = past(source, past(source, index + name.length, "("), "{");
    const label = /^\s*label:\s*\{/u.exec(source.slice(content));
    if (!label) return [];
    const open = content + label[0].length - 1;
    return [...source.slice(open, closingOf(source, open)).matchAll(SWITCH)].map((found) => ({
      file,
      line: source.slice(0, open + found.index).split("\n").length,
      code: "switch-inside-disclosure",
    }));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = globSync("clients/apple/Sources/**/*.swift", { cwd: repositoryRoot }).flatMap(
    (file) =>
      findSwitchesInsideDisclosures(readFileSync(path.join(repositoryRoot, file), "utf8"), file),
  );
  if (problems.length > 0) {
    for (const { file, line, code } of problems) console.error(`${code} ${file}:${line}`);
    console.error(
      "开关放在 DisclosureGroup 的标题里，旁白读不出它的名字，整行变成一个按钮。改成并排放：一个负责展开的 Button，一个 Toggle(title, isOn:).labelsHidden()。",
    );
    process.exit(1);
  }
}
