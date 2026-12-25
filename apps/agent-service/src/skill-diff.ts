import type { FileDiffConfiguration } from "@himawari-agent/application";
import { fileByteDiff } from "./file-diff.js";
import { SKILL_FILE } from "./skill-catalog.js";
import { readSkillText, type SkillFile, utf8Text } from "./skill-package.js";

const NOTHING = new Uint8Array();

function comparable({ path, bytes }: SkillFile): readonly [string, Uint8Array] {
  if (path !== SKILL_FILE) return [path, bytes];
  const { title, description, body } = readSkillText(utf8Text(bytes) ?? "");
  return [path, new TextEncoder().encode(`${title}\n${description}\n\n${body}\n`)];
}

export function shownSkillFile(file: SkillFile) {
  const text = utf8Text(file.bytes) ?? null;
  return {
    path: file.path,
    text: file.path === SKILL_FILE && text !== null ? readSkillText(text).body : text,
    sizeBytes: file.bytes.byteLength,
  };
}

export async function skillFilesDiff(
  before: readonly SkillFile[],
  after: readonly SkillFile[],
  configuration: FileDiffConfiguration,
) {
  const [old, now] = [new Map(before.map(comparable)), new Map(after.map(comparable))];
  const changed = [...new Set([...old.keys(), ...now.keys()])].sort().filter((path) => {
    const [was, is] = [old.get(path), now.get(path)];
    return !was || !is || Buffer.compare(was, is) !== 0;
  });
  return Promise.all(
    changed.map(async (path) => {
      const [was, is] = [old.get(path) ?? NOTHING, now.get(path) ?? NOTHING];
      const diff = await fileByteDiff(configuration, [was.byteLength, is.byteLength], async () => [
        is,
        was,
      ]);
      return { path, text: diff.kind === "lines" ? (utf8Text(is) ?? null) : null, ...diff };
    }),
  );
}
