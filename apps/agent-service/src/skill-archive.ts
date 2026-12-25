import { zipSync } from "fflate";
import type { SkillFile } from "./skill-package.js";

export const AGENT_PLUGINS_MANIFEST_SCHEMA =
  "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json";
export const PLUGIN_MANIFEST_FILE = "plugin.json";
export const PLUGIN_SKILLS_DIRECTORY = "skills";

export type SkillArchiveFormat = "skill" | "plugin";

export interface SkillArchive {
  readonly fileName: string;
  readonly bytes: Uint8Array;
}

export function createSkillArchive(input: {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly version: number | null;
  readonly files: readonly SkillFile[];
  readonly format: SkillArchiveFormat;
  readonly now: string;
}): SkillArchive {
  const { name, files, format, now } = input;
  const pack = (entries: ReadonlyMap<string, Uint8Array>) =>
    zipSync(
      Object.fromEntries([...entries].map(([path, bytes]) => [`${name}/${path}`, bytes] as const)),
      { mtime: now },
    );
  if (format === "skill")
    return {
      fileName: `${name}.zip`,
      bytes: pack(new Map(files.map(({ path, bytes }) => [path, bytes]))),
    };
  const manifest = {
    $schema: AGENT_PLUGINS_MANIFEST_SCHEMA,
    name,
    ...(input.version === null ? {} : { version: `${input.version}.0.0` }),
    displayName: input.title,
    description: input.description,
  };
  return {
    fileName: `${name}-plugin.zip`,
    bytes: pack(
      new Map([
        [PLUGIN_MANIFEST_FILE, new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`)],
        ...files.map(
          ({ path, bytes }) => [`${PLUGIN_SKILLS_DIRECTORY}/${name}/${path}`, bytes] as const,
        ),
      ]),
    ),
  };
}
