import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const PACKAGES_NOT_FOLLOWED_FROM = ["apps/agent-service/src/data-pack/data-pack-worker.ts"];

const LAUNCHED = /new URL\(\s*`(\.{1,2}\/[^`$]+?)\.?\$\{\w*extension\}`/gi;

export function launchedFromSource(root = repositoryRoot) {
  const entries = new Set();
  for (const area of ["packages", "apps"]) {
    if (!existsSync(path.join(root, area))) continue;
    for (const project of readdirSync(path.join(root, area))) {
      const source = path.join(root, area, project, "src");
      if (!existsSync(source)) continue;
      for (const name of readdirSync(source, { recursive: true })) {
        if (!name.endsWith(".ts")) continue;
        const file = path.join(source, name);
        for (const [, target] of readFileSync(file, "utf8").matchAll(LAUNCHED))
          entries.add(path.relative(root, path.resolve(path.dirname(file), `${target}.ts`)));
      }
    }
  }
  return [...entries].sort();
}

const SPECIFIER =
  /^[ \t]*(import|export)(\s+type)?\b[^;]*?\bfrom\s+"([^"]+)"|^[ \t]*import\s+"([^"]+)"/gms;

function workspacePackages(root) {
  const packages = new Map();
  for (const area of ["packages", "apps"]) {
    if (!existsSync(path.join(root, area))) continue;
    for (const project of readdirSync(path.join(root, area))) {
      const directory = path.join(root, area, project);
      const manifest = path.join(directory, "package.json");
      if (!existsSync(manifest)) continue;
      const { name, exports } = JSON.parse(readFileSync(manifest, "utf8"));
      if (name) packages.set(name, { directory, exports: exports ?? {} });
    }
  }
  return packages;
}

function targetOf(specifier, file, packages) {
  if (specifier.startsWith(".")) return { target: path.resolve(path.dirname(file), specifier) };
  const name = specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
  const found = packages.get(name);
  if (!found) return undefined;
  const exported = found.exports[`.${specifier.slice(name.length)}`];
  return typeof exported === "string"
    ? { target: path.resolve(found.directory, exported) }
    : { reason: "not-exported" };
}

export function checkSourceModeImports({
  root = repositoryRoot,
  entries = launchedFromSource(root),
  packagesNotFollowedFrom = PACKAGES_NOT_FOLLOWED_FROM,
} = {}) {
  const problems = [];
  const packages = workspacePackages(root);
  const seen = new Set();
  const queue = entries
    .map((entry) => ({
      file: path.join(root, entry),
      followPackages: !packagesNotFollowedFrom.includes(entry),
    }))
    .sort((left, right) => Number(left.followPackages) - Number(right.followPackages));
  while (queue.length > 0) {
    const { file, followPackages, through } = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(file)) {
      problems.push({ file: path.relative(root, file), specifier: null, reason: "missing" });
      continue;
    }
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(SPECIFIER)) {
      if (match[2]) continue;
      const specifier = match[3] ?? match[4];
      if (!followPackages && !specifier.startsWith(".")) continue;
      const resolved = targetOf(specifier, file, packages);
      if (!resolved) continue;
      if (resolved.reason || !existsSync(resolved.target)) {
        problems.push({
          file: path.relative(root, file),
          specifier,
          reason: resolved.reason ?? "not-found-in-source-mode",
          ...(through ? { through } : {}),
        });
        continue;
      }
      if (resolved.target.endsWith(".ts"))
        queue.push({
          file: resolved.target,
          followPackages,
          through: specifier.startsWith(".") ? through : path.relative(root, file),
        });
    }
  }
  return { entries, checked: seen.size, problems, passed: problems.length === 0 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkSourceModeImports();
  for (const problem of result.problems)
    process.stderr.write(
      `SOURCE_MODE_IMPORT_UNRESOLVED ${problem.file} 导入 ${problem.specifier}${problem.through ? `（从 ${problem.through} 引入这个包时带进来）` : ""}：Node 直接运行 .ts 源码时不会把 .js 改成 .ts，子进程会报 ERR_MODULE_NOT_FOUND。把导入写成真实存在的 .ts 路径；引入别的包的整个入口时，改成只引入类型，或在那个包的 package.json 的 exports 里加一条只指向所需文件的子路径（事故 I-57）。\n`,
    );
  for (const entry of PACKAGES_NOT_FOLLOWED_FROM)
    process.stdout.write(
      `SOURCE_MODE_IMPORTS_NOTE ${entry} 只查它自己的相对导入：它引入的包还有 .js 写法，只能在构建后跑\n`,
    );
  process.stdout.write(
    `SOURCE_MODE_IMPORTS ${result.passed ? "passed" : "failed"} files=${result.checked} problems=${result.problems.length}\n`,
  );
  process.exitCode = result.passed ? 0 : 1;
}
