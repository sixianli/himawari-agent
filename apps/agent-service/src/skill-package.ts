import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SkillsConfiguration } from "@himawari-agent/application";
import { parsePiSkillText, SKILL_TITLE_METADATA_KEY } from "@himawari-agent/runtime-pi";
import { containsCredential } from "@himawari-agent/sensitive-capture";
import { loadSkillCatalog, SKILL_FILE, SkillCatalogError } from "./skill-catalog.js";

const FILE_PATH = /^(?:[\p{L}\p{N}_-][\p{L}\p{N}._ -]*\/)*[\p{L}\p{N}_-][\p{L}\p{N}._ -]*$/u;
const FILE_PATH_LIMIT = 200;
const PROBLEM_LIMIT = 300;

export interface SkillFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface SkillPackage {
  readonly name: string;
  readonly title: string | null;
  readonly description: string;
  readonly files: readonly SkillFile[];
  readonly digest: string;
}

export interface SkillText {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly body: string;
}

export class SkillPackageError extends Error {
  readonly problem: string;
  constructor(problem: string) {
    super("SKILL_PACKAGE_INVALID");
    this.name = "SkillPackageError";
    this.problem = problem.slice(0, PROBLEM_LIMIT);
  }
}

const byPath = (left: SkillFile, right: SkillFile) =>
  left.path < right.path ? -1 : left.path > right.path ? 1 : 0;

export function skillDigest(files: readonly SkillFile[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort(byPath))
    hash.update(JSON.stringify([file.path, file.bytes.byteLength])).update(file.bytes);
  return hash.digest("hex");
}

export function utf8Text(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

export function encodeSkillFiles(files: readonly SkillFile[]): string {
  return JSON.stringify({
    files: [...files].sort(byPath).map((file) => {
      const text = utf8Text(file.bytes);
      return text === null
        ? { path: file.path, base64: Buffer.from(file.bytes).toString("base64") }
        : { path: file.path, text };
    }),
  });
}

export function decodeSkillFiles(stored: string): readonly SkillFile[] {
  const { files } = JSON.parse(stored) as {
    readonly files: readonly { readonly path: string; text?: string; base64?: string }[];
  };
  return files.map((file) => ({
    path: file.path,
    bytes:
      file.base64 === undefined
        ? new TextEncoder().encode(file.text ?? "")
        : new Uint8Array(Buffer.from(file.base64, "base64")),
  }));
}

export function skillText(files: readonly SkillFile[]): string {
  const file = files.find((entry) => entry.path === SKILL_FILE);
  const text = file ? utf8Text(file.bytes) : null;
  if (text === null) throw new SkillPackageError(`${SKILL_FILE} 不存在或不是文字`);
  return text;
}

export function writeSkillText(input: SkillText, previous?: string): string {
  const kept = previous === undefined ? {} : { ...parsePiSkillText(previous).frontmatter };
  const metadata = kept["metadata"];
  const frontmatter: Record<string, unknown> = {
    ...kept,
    name: input.name,
    description: input.description,
    metadata: {
      ...(metadata !== null && typeof metadata === "object" && !Array.isArray(metadata)
        ? metadata
        : {}),
      [SKILL_TITLE_METADATA_KEY]: input.title,
    },
  };
  const lines = Object.entries(frontmatter).map(
    ([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`,
  );
  return `---\n${lines.join("\n")}\n---\n\n${input.body.trim()}\n`;
}

export function readSkillText(text: string): SkillText {
  const { frontmatter, body, title } = parsePiSkillText(text);
  const name = String(frontmatter["name"] ?? "");
  return {
    name,
    title: title ?? name,
    description: String(frontmatter["description"] ?? "").trim(),
    body: body.trim(),
  };
}

function checkFiles(files: readonly SkillFile[], limits: SkillsConfiguration): void {
  if (files.length > limits.maximumFiles)
    throw new SkillPackageError(`文件太多：${files.length} 个，最多 ${limits.maximumFiles} 个`);
  const total = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  if (total > limits.maximumBytes)
    throw new SkillPackageError(`太大：${total} 字节，最多 ${limits.maximumBytes} 字节`);
  const seen = new Set<string>();
  for (const { path: filePath, bytes } of files) {
    if (
      filePath.length > FILE_PATH_LIMIT ||
      !FILE_PATH.test(filePath) ||
      filePath.split("/").some((part) => part !== part.trim())
    )
      throw new SkillPackageError(`文件路径不对：${filePath}`);
    if (seen.has(filePath.toLowerCase())) throw new SkillPackageError(`文件重名：${filePath}`);
    seen.add(filePath.toLowerCase());
    const text = utf8Text(bytes);
    if (text !== null && containsCredential(text))
      throw new SkillPackageError(`${filePath} 里像是有密码或密钥，技能里不能放`);
  }
  for (const filePath of seen)
    for (const other of seen)
      if (other.startsWith(`${filePath}/`))
        throw new SkillPackageError(`${filePath} 既是文件又是文件夹`);
}

export async function checkSkillPackage(
  name: string,
  files: readonly SkillFile[],
  limits: SkillsConfiguration,
): Promise<SkillPackage> {
  checkFiles(files, limits);
  const text = skillText(files);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name))
    throw new SkillPackageError("技能名只能用小写英文字母、数字和连字符，例如 expense-report");
  const root = await mkdtemp(path.join(os.tmpdir(), "himawari-skill-check-"));
  try {
    const directory = path.join(root, name);
    await mkdir(directory);
    await writeFile(path.join(directory, SKILL_FILE), text);
    const [skill, ...others] = loadSkillCatalog(root);
    if (!skill || others.length > 0) throw new SkillPackageError("SKILL.md 读不出一个技能");
    return Object.freeze({
      name: skill.name,
      title: skill.title,
      description: skill.description,
      files: Object.freeze([...files].sort(byPath)),
      digest: skillDigest(files),
    });
  } catch (error) {
    if (error instanceof SkillCatalogError)
      throw new SkillPackageError(error.problems.join("；").replaceAll(root, ""));
    throw error;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
