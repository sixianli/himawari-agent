#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CODE = /\.(?:[cm]?[jt]sx?|json|ya?ml|sh|py)$/u;
const LISTS = /(?:^|\/)package(?:-lock)?\.json$/u;
const TYPES_ONLY = "@types/";

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export function typedPackage(name) {
  const bare = name.slice(TYPES_ONLY.length);
  return bare.includes("__") ? `@${bare.replace("__", "/")}` : bare;
}

export function mentions(name, text) {
  const specifier = `["'\`]${escaped(name)}(?:/[^"'\`]*)?["'\`]`;
  return new RegExp(
    `(?:\\bfrom\\s*|\\bimport\\s*\\(?\\s*|\\brequire\\s*\\(\\s*|\\bresolve\\s*\\(\\s*|\\bmock\\s*\\(\\s*)${specifier}|node_modules/${escaped(name)}(?![\\w.-])`,
    "u",
  ).test(text);
}

export function runsCommand(commands, text) {
  return commands.some((command) =>
    new RegExp(`(?:^|[\\s"'/&|;(])${escaped(command)}(?=$|[\\s"'&|;)])`, "u").test(text),
  );
}

export function unusedDependencies({ manifests, files, commandsOf, pluginsOf = () => [] }) {
  const unused = [];
  for (const { directory, manifest } of manifests) {
    const inside = files.filter(({ file }) => directory === "" || file.startsWith(`${directory}/`));
    const scripts = Object.values(manifest.scripts ?? {}).join("\n");
    const declared = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    const loadedByAnother = new Set(declared.flatMap((name) => pluginsOf(name)));
    for (const name of declared) {
      const code = name.startsWith(TYPES_ONLY) ? typedPackage(name) : name;
      if (code === "node" || loadedByAnother.has(name)) continue;
      if (inside.some(({ text }) => mentions(code, text))) continue;
      if (runsCommand(commandsOf(name), scripts)) continue;
      unused.push({ directory: directory || ".", name });
    }
  }
  return unused;
}

function repositoryInputs(root) {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((file) => file && existsSync(path.join(root, file)));
  const manifests = tracked
    .filter(
      (file) => file === "package.json" || /^(?:apps|packages)\/[^/]+\/package\.json$/u.test(file),
    )
    .map((file) => ({
      directory: path.dirname(file) === "." ? "" : path.dirname(file),
      manifest: JSON.parse(readFileSync(path.join(root, file), "utf8")),
    }));
  const files = tracked
    .filter((file) => CODE.test(file) && !LISTS.test(file) && !file.startsWith("docs/"))
    .map((file) => ({ file, text: readFileSync(path.join(root, file), "utf8") }));
  const installed = (name) => {
    const file = path.join(root, "node_modules", name, "package.json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  };
  const commandsOf = (name) => {
    const { bin } = installed(name);
    return typeof bin === "string" ? [path.basename(name)] : Object.keys(bin ?? {});
  };
  const pluginsOf = (name) => Object.keys(installed(name).peerDependencies ?? {});
  return { manifests, files, commandsOf, pluginsOf };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const inputs = repositoryInputs(repositoryRoot);
  const unused = unusedDependencies(inputs);
  for (const { directory, name } of unused)
    console.error(
      `UNUSED_DEPENDENCY ${directory}/package.json ${name}：没有代码引用它，用 npm uninstall ${name}${directory === "." ? "" : ` -w ${directory}`} 删掉`,
    );
  if (unused.length > 0) process.exitCode = 1;
  else console.log(`UNUSED_DEPENDENCIES_OK manifests=${inputs.manifests.length}`);
}
