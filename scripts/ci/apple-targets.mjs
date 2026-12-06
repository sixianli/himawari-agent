import { readFileSync } from "node:fs";
import path from "node:path";

export function parsePlist(text) {
  let at = 0;
  const skip = () => {
    for (;;) {
      while (at < text.length && /\s/u.test(text[at])) at += 1;
      if (text.startsWith("/*", at)) {
        const end = text.indexOf("*/", at + 2);
        if (end === -1) throw new Error("PLIST_COMMENT_UNTERMINATED");
        at = end + 2;
      } else if (text.startsWith("//", at)) {
        const end = text.indexOf("\n", at);
        at = end === -1 ? text.length : end + 1;
      } else return;
    }
  };
  const word = () => {
    skip();
    if (text[at] === '"') {
      let out = "";
      at += 1;
      while (text[at] !== '"') {
        if (at >= text.length) throw new Error("PLIST_STRING_UNTERMINATED");
        if (text[at] === "\\") {
          at += 1;
          const escaped = text[at];
          out += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped;
        } else out += text[at];
        at += 1;
      }
      at += 1;
      return out;
    }
    const start = at;
    while (at < text.length && /[A-Za-z0-9_./$:+@-]/u.test(text[at])) at += 1;
    if (start === at) throw new Error(`PLIST_UNEXPECTED_${text[at] ?? "END"}`);
    return text.slice(start, at);
  };
  const value = () => {
    skip();
    if (text[at] === "{") {
      at += 1;
      const object = {};
      for (;;) {
        skip();
        if (text[at] === "}") {
          at += 1;
          return object;
        }
        const key = word();
        skip();
        if (text[at] !== "=") throw new Error("PLIST_EXPECTED_EQUALS");
        at += 1;
        object[key] = value();
        skip();
        if (text[at] !== ";") throw new Error("PLIST_EXPECTED_SEMICOLON");
        at += 1;
      }
    }
    if (text[at] === "(") {
      at += 1;
      const list = [];
      for (;;) {
        skip();
        if (text[at] === ")") {
          at += 1;
          return list;
        }
        list.push(value());
        skip();
        if (text[at] === ",") at += 1;
      }
    }
    return word();
  };
  return value();
}

function balanced(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      index += 1;
      while (text[index] !== '"') {
        if (index >= text.length) throw new Error("SWIFT_STRING_UNTERMINATED");
        if (text[index] === "\\") index += 1;
        index += 1;
      }
    } else if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, index);
    }
  }
  throw new Error("SWIFT_UNBALANCED");
}

function stringList(body) {
  return [...body.matchAll(/"([^"]+)"/gu)].map((match) => match[1]);
}

export function parsePackage(text) {
  const targets = new Map();
  let consumed = 0;
  for (const found of text.matchAll(/\.(target|executableTarget|testTarget)\(/gu)) {
    if (found.index < consumed) continue;
    const open = found.index + found[0].length - 1;
    const body = balanced(text, open);
    consumed = open + body.length + 2;
    const name = /\bname:\s*"([^"]+)"/u.exec(body)?.[1];
    if (!name) continue;
    const dependenciesAt = body.search(/\bdependencies:\s*\[/u);
    const dependencies = [];
    if (dependenciesAt !== -1) {
      const list = balanced(body, body.indexOf("[", dependenciesAt));
      let rest = "";
      let cursor = 0;
      for (const nested of list.matchAll(/\.(product|target|byName)\(/gu)) {
        if (nested.index < cursor) continue;
        const inner = balanced(list, nested.index + nested[0].length - 1);
        if (nested[1] !== "product") {
          const named = /\bname:\s*"([^"]+)"/u.exec(inner)?.[1] ?? stringList(inner)[0];
          const platforms = /\.when\(\s*platforms:\s*\[([^\]]*)\]/u.exec(inner)?.[1];
          dependencies.push({
            name: named,
            platforms: platforms
              ? [...platforms.matchAll(/\.(\w+)/gu)].map((match) => match[1])
              : null,
          });
        }
        rest += list.slice(cursor, nested.index);
        cursor = nested.index + nested[0].length + inner.length + 1;
      }
      rest += list.slice(cursor);
      dependencies.push(...stringList(rest).map((name) => ({ name, platforms: null })));
    }
    const custom = /\bpath:\s*"([^"]+)"/u.exec(body)?.[1];
    targets.set(name, {
      kind: found[1] === "testTarget" ? "test" : "source",
      dependencies: dependencies.filter((dependency) => dependency.name),
      directory: custom ?? `${found[1] === "testTarget" ? "Tests" : "Sources"}/${name}`,
    });
  }
  const products = new Map();
  for (const found of text.matchAll(/\.(library|executable)\(/gu)) {
    const body = balanced(text, found.index + found[0].length - 1);
    const name = /\bname:\s*"([^"]+)"/u.exec(body)?.[1];
    const listed = /\btargets:\s*\[([^\]]*)\]/u.exec(body)?.[1];
    if (name && listed) products.set(name, stringList(listed));
  }
  return { targets, products };
}

export function packageClosure({ targets }, roots, platform) {
  const seen = new Set();
  const pending = [...roots];
  while (pending.length > 0) {
    const name = pending.pop();
    if (seen.has(name) || !targets.has(name)) continue;
    seen.add(name);
    for (const dependency of targets.get(name).dependencies)
      if (dependency.platforms === null || dependency.platforms.includes(platform))
        pending.push(dependency.name);
  }
  return seen;
}

export function xcodeTargets(text) {
  const { objects, rootObject } = parsePlist(text);
  const project = objects[rootObject];
  const location = new Map();
  const place = (id, parent) => {
    const object = objects[id];
    if (!object || location.has(id)) return;
    const own =
      object.sourceTree === "<group>" || object.sourceTree === undefined ? object.path : undefined;
    const here = own === undefined ? parent : path.posix.join(parent, own);
    location.set(id, here);
    for (const child of object.children ?? []) place(child, here);
  };
  place(project.mainGroup, "");
  const targets = new Map();
  for (const id of project.targets ?? []) {
    const target = objects[id];
    if (target?.isa !== "PBXNativeTarget") continue;
    const files = new Set();
    const directories = new Set();
    for (const phaseId of target.buildPhases ?? []) {
      const phase = objects[phaseId];
      if (!phase || !["PBXSourcesBuildPhase", "PBXResourcesBuildPhase"].includes(phase.isa))
        continue;
      for (const buildId of phase.files ?? []) {
        const reference = objects[buildId]?.fileRef;
        const file = location.get(reference);
        if (file === undefined) continue;
        files.add(file);
        if (phase.isa === "PBXSourcesBuildPhase") directories.add(`${path.posix.dirname(file)}/`);
      }
    }
    for (const groupId of target.fileSystemSynchronizedGroups ?? []) {
      const group = location.get(groupId);
      if (group !== undefined) directories.add(`${group}/`);
    }
    const products = (target.packageProductDependencies ?? [])
      .map((dependency) => objects[dependency]?.productName)
      .filter(Boolean);
    const embedded = (target.dependencies ?? [])
      .map((dependency) => objects[objects[dependency]?.target]?.name)
      .filter(Boolean);
    targets.set(target.name, { files, directories: [...directories], products, embedded });
  }
  return targets;
}

const UI_IMPORT = /^\s*import\s+(?:SwiftUI|UIKit|AppKit|WatchKit)\b/mu;
export const UI_SHARE = 0.25;

export function applePathPlan({
  appRoot,
  packageRoot,
  read,
  tracked,
  mac: macApp = "HimawariMac",
  phone: phoneApp = "Himawari",
}) {
  const pbxproj = read(`${appRoot}Himawari.xcodeproj/project.pbxproj`);
  const manifest = read(`${packageRoot}Package.swift`);
  if (!pbxproj || !manifest) throw new Error("APPLE_TARGETS_UNREADABLE");
  const xcode = xcodeTargets(pbxproj);
  const swift = parsePackage(manifest);
  const absolute = (file) => path.posix.join(appRoot, file);
  const closureOf = (targetName, platform) => {
    const target = xcode.get(targetName);
    if (!target) throw new Error(`APPLE_TARGET_MISSING_${targetName}`);
    const roots = target.products.flatMap((product) => swift.products.get(product) ?? [product]);
    return packageClosure(swift, roots, platform);
  };
  const owners = [];
  for (const [name, target] of xcode)
    owners.push({
      id: `app:${name}`,
      app: name,
      files: new Set([...target.files].map(absolute)),
      directories: target.directories.map(absolute),
    });
  for (const [name, target] of swift.targets)
    owners.push({
      id: `package:${name}`,
      package: name,
      files: new Set(),
      directories: [`${packageRoot}${target.directory.replace(/\/?$/u, "/")}`],
    });
  const ownersOf = (file) => {
    const direct = owners.filter(
      (owner) =>
        owner.files.has(file) || owner.directories.some((directory) => file.startsWith(directory)),
    );
    return direct;
  };
  const isUiOwner = (owner) => {
    const swiftFiles = tracked.filter(
      (file) =>
        file.endsWith(".swift") &&
        (owner.files.has(file) ||
          owner.directories.some((directory) => file.startsWith(directory))),
    );
    if (swiftFiles.length === 0) return false;
    const showing = swiftFiles.filter((file) => UI_IMPORT.test(read(file))).length;
    return showing / swiftFiles.length >= UI_SHARE;
  };
  const reaches = (appName, platform) => {
    const members = new Set([`app:${appName}`]);
    for (const name of closureOf(appName, platform)) members.add(`package:${name}`);
    return members;
  };
  const mac = reaches(macApp, "macOS");
  const phone = reaches(phoneApp, "iOS");
  const uiCache = new Map();
  const ui = (owner) => {
    if (!uiCache.has(owner.id)) uiCache.set(owner.id, isUiOwner(owner));
    return uiCache.get(owner.id);
  };
  const decide = (file, members, { onlyUi }) => {
    const found = ownersOf(file);
    if (found.length === 0) return true;
    return found.some((owner) => members.has(owner.id) && (!onlyUi || ui(owner)));
  };
  return {
    mac: (file) => decide(file, mac, { onlyUi: false }),
    scroll: (file) => decide(file, phone, { onlyUi: true }),
  };
}

export function appleImpact({ root = process.cwd(), tracked, read } = {}) {
  try {
    const readFile =
      read ??
      ((file) => {
        try {
          return readFileSync(path.join(root, file), "utf8");
        } catch {
          return "";
        }
      });
    return applePathPlan({
      appRoot: "clients/apple/App/",
      packageRoot: "clients/apple/",
      read: readFile,
      tracked: tracked.filter((file) => file.startsWith("clients/apple/")),
    });
  } catch {
    return { mac: () => true, scroll: () => true };
  }
}
