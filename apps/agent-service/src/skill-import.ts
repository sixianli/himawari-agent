import type { SkillsConfiguration } from "@himawari-agent/application";
import { unzipSync } from "fflate";
import {
  AGENT_PLUGINS_MANIFEST_SCHEMA,
  PLUGIN_MANIFEST_FILE,
  PLUGIN_SKILLS_DIRECTORY,
} from "./skill-archive.js";
import { SKILL_FILE } from "./skill-catalog.js";
import {
  checkSkillPackage,
  readSkillText,
  type SkillFile,
  type SkillPackage,
  SkillPackageError,
  utf8Text,
} from "./skill-package.js";

const CLAUDE_DIRECTORY = ".claude-plugin";
const CODEX_DIRECTORY = ".codex-plugin";
const AGENT_PLUGINS_SCHEMA_ROOT = AGENT_PLUGINS_MANIFEST_SCHEMA.slice(
  0,
  AGENT_PLUGINS_MANIFEST_SCHEMA.indexOf("/schemas/") + "/schemas/".length,
);
const SERVERS_KEY = "mcpServers";
const ZIP_START = [0x50, 0x4b];

export type SkillImportFormat = "skill" | "agent-plugins" | "claude" | "codex";
export type SkillImportLeftOut =
  | "automatic-command"
  | "command"
  | "agent"
  | "interface"
  | "local-program";

export interface SkillImport {
  readonly format: SkillImportFormat;
  readonly name: string;
  readonly title: string;
  readonly version: string | null;
  readonly skills: readonly SkillPackage[];
  readonly unreadable: readonly { readonly name: string; readonly problem: string }[];
  readonly connections: readonly { readonly name: string; readonly url: string }[];
  readonly leftOut: readonly { readonly kind: SkillImportLeftOut; readonly count: number }[];
}

type Fields = Readonly<Record<string, unknown>>;

interface Layout {
  readonly format: Exclude<SkillImportFormat, "skill">;
  readonly manifest: Fields;
  readonly servers: string;
  readonly hooks: string;
}

function fields(value: unknown): Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : {};
}

function words(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function isJunk(filePath: string): boolean {
  const parts = filePath.split("/");
  return parts[0] === "__MACOSX" || parts.at(-1) === ".DS_Store";
}

function withoutWrapper(files: readonly SkillFile[]): readonly SkillFile[] {
  const [first] = files;
  const wrapper = first?.path.slice(0, first.path.indexOf("/") + 1) ?? "";
  if (wrapper === "" || wrapper === `${PLUGIN_SKILLS_DIRECTORY}/`) return files;
  if (!files.every(({ path }) => path.startsWith(wrapper))) return files;
  return files.map(({ path, bytes }) => ({ path: path.slice(wrapper.length), bytes }));
}

export function unpackSkillFiles(
  bytes: Uint8Array,
  limits: { readonly files: number; readonly bytes: number },
): readonly SkillFile[] {
  if (!ZIP_START.every((byte, index) => bytes[index] === byte)) {
    if (utf8Text(bytes) === null) throw new SkillPackageError("只收 SKILL.md 或 zip");
    return [{ path: SKILL_FILE, bytes }];
  }
  let count = 0;
  let total = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (name.endsWith("/") || isJunk(name)) return false;
        count += 1;
        total += originalSize;
        if (count > limits.files) throw new SkillPackageError(`文件太多，最多 ${limits.files} 个`);
        if (total > limits.bytes)
          throw new SkillPackageError(`解开后太大，最多 ${limits.bytes} 字节`);
        return true;
      },
    });
  } catch (error) {
    if (error instanceof SkillPackageError) throw error;
    throw new SkillPackageError("zip 解不开");
  }
  return withoutWrapper(
    Object.entries(entries).map(([path, content]) => ({ path, bytes: content })),
  );
}

function filesUnder(files: readonly SkillFile[], directory: string): readonly SkillFile[] {
  const prefix = directory === "" ? "" : `${directory}/`;
  return files
    .filter(({ path }) => path.startsWith(prefix))
    .map(({ path, bytes }) => ({ path: path.slice(prefix.length), bytes }));
}

function json(files: readonly SkillFile[], filePath: string): Fields | null {
  const file = files.find(({ path }) => path === filePath);
  if (!file) return null;
  try {
    return fields(JSON.parse(utf8Text(file.bytes) ?? ""));
  } catch {
    throw new SkillPackageError(`${filePath} 不是能读的 JSON`);
  }
}

function layoutOf(files: readonly SkillFile[]): Layout | null {
  const open = json(files, PLUGIN_MANIFEST_FILE);
  if (words(open?.["$schema"])?.startsWith(AGENT_PLUGINS_SCHEMA_ROOT))
    return {
      format: "agent-plugins",
      manifest: open ?? {},
      servers: "mcp.json",
      hooks: "hooks.json",
    };
  for (const [format, directory] of [
    ["claude", CLAUDE_DIRECTORY],
    ["codex", CODEX_DIRECTORY],
  ] as const) {
    const manifest = json(files, `${directory}/${PLUGIN_MANIFEST_FILE}`);
    if (manifest) return { format, manifest, servers: ".mcp.json", hooks: "hooks/hooks.json" };
  }
  return files.some(({ path }) => path.startsWith(`${PLUGIN_SKILLS_DIRECTORY}/`))
    ? { format: "claude", manifest: {}, servers: ".mcp.json", hooks: "hooks/hooks.json" }
    : null;
}

function manifestPaths(value: unknown): readonly string[] {
  return (Array.isArray(value) ? value : [value]).flatMap((entry) => {
    const written = words(entry);
    return written ? [written.replace(/^\.\//u, "").replace(/\/+$/u, "")] : [];
  });
}

function skillDirectories(files: readonly SkillFile[], layout: Layout): readonly string[] {
  const roots = [
    PLUGIN_SKILLS_DIRECTORY,
    ...(layout.format === "agent-plugins" ? [] : manifestPaths(layout.manifest["skills"])),
  ];
  const directories = new Set<string>();
  for (const { path } of files) {
    if (path !== SKILL_FILE && !path.endsWith(`/${SKILL_FILE}`)) continue;
    const directory = path.slice(0, -SKILL_FILE.length).replace(/\/$/u, "");
    const parent = directory.includes("/") ? directory.slice(0, directory.lastIndexOf("/")) : "";
    if (roots.includes(directory) || roots.includes(parent)) directories.add(directory);
  }
  if (directories.size === 0 && files.some(({ path }) => path === SKILL_FILE)) directories.add("");
  return [...directories].sort();
}

function inlineOrFile(
  files: readonly SkillFile[],
  layout: Layout,
  key: string,
  defaultFile: string,
): readonly Fields[] {
  const written = layout.format === "agent-plugins" ? undefined : layout.manifest[key];
  const named = manifestPaths(written);
  const inFiles = [...new Set([defaultFile, ...named])].flatMap((filePath) => {
    const found = json(files, filePath);
    return found ? [found] : [];
  });
  return written !== undefined && named.length === 0 ? [...inFiles, fields(written)] : inFiles;
}

function hookCount(source: Fields): number {
  const events = Object.values(fields(source["hooks"] ?? source));
  return events.reduce<number>((sum, matchers) => {
    if (!Array.isArray(matchers)) return sum;
    return (
      sum +
      matchers.reduce<number>((inner, matcher) => {
        const hooks = fields(matcher)["hooks"];
        return inner + (Array.isArray(hooks) ? hooks.length : 1);
      }, 0)
    );
  }, 0);
}

function connectionsOf(files: readonly SkillFile[], layout: Layout) {
  const remote = new Map<string, string>();
  const local = new Set<string>();
  for (const source of inlineOrFile(files, layout, SERVERS_KEY, layout.servers))
    for (const [name, server] of Object.entries(fields(source[SERVERS_KEY] ?? source))) {
      const url = words(fields(server)["url"]);
      if (url && URL.canParse(url) && new URL(url).protocol === "https:") remote.set(name, url);
      else local.add(name);
    }
  return { remote: [...remote].map(([name, url]) => ({ name, url })), local: local.size };
}

function countUnder(files: readonly SkillFile[], directory: string, suffix = ""): number {
  return filesUnder(files, directory).filter(({ path }) => path.endsWith(suffix)).length;
}

function leftOutOf(files: readonly SkillFile[], layout: Layout, localPrograms: number) {
  const hooks = inlineOrFile(files, layout, "hooks", layout.hooks);
  const counts: Readonly<Record<SkillImportLeftOut, number>> = {
    "automatic-command": hooks.reduce((sum, source) => sum + hookCount(source), 0),
    command: countUnder(files, "commands", ".md"),
    agent: countUnder(files, "agents", ".md"),
    interface: countUnder(files, "output-styles", ".md") + countUnder(files, "themes"),
    "local-program": localPrograms,
  };
  return (Object.entries(counts) as [SkillImportLeftOut, number][])
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => ({ kind, count }));
}

function skillName(directory: string, files: readonly SkillFile[]): string {
  const named = directory.split("/").at(-1) ?? "";
  const file = files.find(({ path }) => path === SKILL_FILE);
  const text = file ? utf8Text(file.bytes) : null;
  if (text === null) return named;
  try {
    return readSkillText(text).name || named;
  } catch {
    return named;
  }
}

export async function readSkillImport(
  files: readonly SkillFile[],
  limits: SkillsConfiguration,
): Promise<SkillImport> {
  const layout = layoutOf(files);
  const directories = layout ? skillDirectories(files, layout) : [""];
  const skills: SkillPackage[] = [];
  const unreadable: { name: string; problem: string }[] = [];
  for (const directory of directories) {
    const inside = filesUnder(files, directory);
    const name = skillName(directory, inside);
    try {
      skills.push(await checkSkillPackage(name, inside, limits));
    } catch (error) {
      if (!(error instanceof SkillPackageError)) throw error;
      unreadable.push({ name, problem: error.problem });
    }
  }
  if (!layout) {
    const [skill] = skills;
    if (!skill) throw new SkillPackageError(unreadable[0]?.problem ?? "里面没有技能");
    return {
      format: "skill",
      name: skill.name,
      title: skill.title ?? skill.name,
      version: null,
      skills,
      unreadable,
      connections: [],
      leftOut: [],
    };
  }
  const { remote, local } = connectionsOf(files, layout);
  if (skills.length === 0 && unreadable.length === 0 && remote.length === 0)
    throw new SkillPackageError("里面没有能装的技能或连接");
  const name = words(layout.manifest["name"]) ?? skills[0]?.name ?? "";
  return {
    format: layout.format,
    name,
    title: words(layout.manifest["displayName"]) ?? name,
    version: words(layout.manifest["version"]),
    skills,
    unreadable,
    connections: remote,
    leftOut: leftOutOf(files, layout, local),
  };
}
