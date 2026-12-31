import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const APPLE_ROOT = "clients/apple/";
export const DEMO_SCENES = "clients/apple/Sources/HimawariShell/DemoScenes.swift";

const PRIMARY = new Set(["struct", "class", "enum", "actor", "protocol"]);
const DECLARATION =
  /^[ \t]*(?:@\w+(?:\([^)]*\))?[ \t]+)*(?:(?:public|private|fileprivate|internal|package|final|open|indirect|nonisolated)[ \t]+)*(struct|class|enum|actor|protocol|extension)[ \t]+(\w+)/u;
export const AUDIT_NEUTRAL = [
  /^clients\/apple\/App\/UITests\//u,
  /^clients\/apple\/scripts\//u,
  /^clients\/apple\/ui-test-map\.json$/u,
  /\.md$/u,
  /^clients\/apple\/Sources\/[^/]+\/Resources\/.*\.(md|txt)$/u,
  /^clients\/apple\/Sources\/[^/]+\/Changes\/.*\.txt$/u,
  /^clients\/apple\/Tests\//u,
  /^clients\/apple\/Sources\/[^/]+Tests?\//u,
];

export function demoSceneNames(source) {
  return [...source.matchAll(/^ *case [a-zA-Z]+ = "([^"]+)"$/gmu)].map((match) => match[1]);
}

export function auditSceneNames(source) {
  const names = demoSceneNames(source);
  return names.filter((name) => !name.startsWith("motion-") && !name.includes("system-prompt"));
}

function stripNoise(text) {
  let out = "";
  let at = 0;
  while (at < text.length) {
    const rest = text.slice(at, at + 3);
    if (rest.startsWith("//")) {
      const end = text.indexOf("\n", at);
      at = end === -1 ? text.length : end;
    } else if (rest.startsWith("/*")) {
      const end = text.indexOf("*/", at + 2);
      at = end === -1 ? text.length : end + 2;
    } else if (rest === '"""') {
      const end = text.indexOf('"""', at + 3);
      const stop = end === -1 ? text.length : end + 3;
      out += '""';
      at = stop;
    } else if (text[at] === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"' && text[end] !== "\n") {
        end += text[end] === "\\" ? 2 : 1;
      }
      out += '""';
      at = end + 1;
    } else {
      out += text[at];
      at += 1;
    }
  }
  return out;
}

function matchingBrace(text, open) {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === "{") depth += 1;
    else if (text[at] === "}") {
      depth -= 1;
      if (depth === 0) return at;
    }
  }
  return text.length - 1;
}

export function declarationBlocks(file, rawText) {
  const text = stripNoise(rawText);
  const blocks = [];
  let at = 0;
  while (at < text.length) {
    const lineEnd = text.indexOf("\n", at);
    const end = lineEnd === -1 ? text.length : lineEnd;
    const line = text.slice(at, end);
    const match = DECLARATION.exec(line);
    if (match && !line.trimStart().startsWith("#")) {
      const open = text.indexOf("{", at);
      if (open !== -1) {
        const close = matchingBrace(text, open);
        blocks.push({
          file,
          kind: match[1],
          name: match[2],
          body: text.slice(open, close + 1),
          head: text.slice(at, open),
        });
        at = close + 1;
        continue;
      }
    }
    at = end + 1;
  }
  return blocks;
}

function depthOneMembers(body) {
  const members = new Set();
  let depth = 0;
  for (const line of body.split("\n")) {
    if (depth === 1) {
      const match =
        /^[ \t]*(?:@\w+[ \t]+)*(?:(?:public|private|fileprivate|internal|static|final|nonisolated|mutating)[ \t]+)*(?:func|var|let)[ \t]+(\w+)/u.exec(
          line,
        );
      if (match) members.add(match[1]);
    }
    for (const char of line) {
      if (char === "{") depth += 1;
      else if (char === "}") depth -= 1;
    }
  }
  return members;
}

const tokens = (text) => new Set(text.match(/[A-Za-z_]\w*/gu) ?? []);

function functionBodies(text) {
  const bodies = new Map();
  const pattern = /\bfunc[ \t]+(\w+)[^{\n]*\{/gu;
  for (const match of stripNoise(text).matchAll(pattern)) {
    const stripped = stripNoise(text);
    const open = match.index + match[0].length - 1;
    bodies.set(match[1], stripped.slice(open, matchingBrace(stripped, open) + 1));
  }
  return bodies;
}

function armsOf(rawText) {
  const text = stripNoise(rawText);
  const lines = text.split("\n");
  const arms = [];
  let current = null;
  for (const line of lines) {
    const header = /^[ \t]*case[ \t]+(\.[A-Za-z]\w*(?:[ \t]*,[ \t]*\.[A-Za-z]\w*)*)[ \t]*:/u.exec(
      line,
    );
    if (header) {
      current = {
        names: header[1].split(",").map((name) => name.trim().slice(1)),
        body: line.slice(header[0].length),
      };
      arms.push(current);
    } else if (/^[ \t]*default[ \t]*:/u.test(line)) {
      current = null;
    } else if (current) {
      current.body += `\n${line}`;
    }
  }
  return arms;
}

const ROUTE_ARM =
  /^[ \t]*case[ \t]+\.([a-z]\w*)(?:\([^)\n]*\))?[ \t]*:((?:(?!^[ \t]*(?:case|default)\b)[^}])*)/gmu;

function pagesByRoute(files, read) {
  const pages = new Map();
  for (const file of files)
    for (const [, route, body] of stripNoise(read(file)).matchAll(ROUTE_ARM))
      pages.set(route, `${pages.get(route) ?? ""}\n${body}`);
  return pages;
}

function lastRoute(text) {
  let path = text.match(/\[(\s*\.[a-z][^\]]*)\]/u)?.[1] ?? "";
  while (/\([^()]*\)/u.test(path)) path = path.replace(/\([^()]*\)/gu, "");
  return path.match(/\.([a-z]\w*)[^.]*$/u)?.[1];
}

export function buildSceneGraph(files, read) {
  const swift = files.filter(
    (file) =>
      file.endsWith(".swift") &&
      file.startsWith(APPLE_ROOT) &&
      !AUDIT_NEUTRAL.some((rule) => rule.test(file)),
  );
  const blocks = swift.flatMap((file) => declarationBlocks(file, read(file)));
  const primaryNames = new Set(
    blocks.filter((block) => PRIMARY.has(block.kind)).map((block) => block.name),
  );
  const byName = new Map();
  const members = new Map();
  for (const block of blocks) {
    if (block.kind === "extension" && !primaryNames.has(block.name)) {
      for (const member of depthOneMembers(block.body)) {
        if (!members.has(member)) members.set(member, []);
        members.get(member).push(block);
      }
    } else {
      if (!byName.has(block.name)) byName.set(block.name, []);
      byName.get(block.name).push(block);
    }
  }
  const lookup = (text) => {
    const found = new Set();
    for (const token of tokens(text)) {
      for (const block of byName.get(token) ?? []) found.add(block);
      for (const block of members.get(token) ?? []) found.add(block);
    }
    return found;
  };
  const views = (text) =>
    [...lookup(text)].filter(
      (block) => PRIMARY.has(block.kind) && /:[^{]*\bView\b/u.test(block.head),
    );
  return { swift, lookup, views };
}

export function sceneReach(files, read, names = auditSceneNames(read(DEMO_SCENES))) {
  const graph = buildSceneGraph(files, read);
  const isDemo = (file) => /Demo/u.test(path.posix.basename(file));
  const demoFiles = graph.swift.filter(isDemo);
  const pages = pagesByRoute(
    graph.swift.filter((file) => !isDemo(file) && /navigationDestination\(for:/u.test(read(file))),
    read,
  );
  const armsByScene = new Map();
  const opened = new Map();
  for (const file of demoFiles) {
    const text = read(file);
    const helpers = functionBodies(text);
    for (const arm of armsOf(text)) {
      let body = arm.body;
      let grown = true;
      const used = new Set();
      while (grown) {
        grown = false;
        for (const [name, helper] of helpers) {
          if (!used.has(name) && new RegExp(`\\b${name}\\(`, "u").test(body)) {
            used.add(name);
            body += `\n${helper}`;
            grown = true;
          }
        }
      }
      for (const name of arm.names) {
        armsByScene.set(name, `${armsByScene.get(name) ?? ""}\n${body}`);
        opened.set(name, opened.get(name) ?? lastRoute(arm.body));
      }
    }
  }
  const caseNames = caseNameOf(read(DEMO_SCENES));
  const result = new Map();
  for (const scene of names) {
    const caseName = caseNames.get(scene);
    const body = caseName === undefined ? undefined : armsByScene.get(caseName);
    if (body === undefined || tokens(body).size === 0) {
      result.set(scene, null);
      continue;
    }
    const page = pages.get(opened.get(caseName)) ?? "";
    const steps = new Map(graph.views(page).map((block) => [block, 0]));
    for (const block of graph.lookup(body)) if (!steps.has(block)) steps.set(block, 1);
    for (const [block, step] of steps)
      for (const next of graph.lookup(block.head + block.body))
        if (!steps.has(next)) steps.set(next, step + 1);
    const nearest = new Map();
    for (const [{ file }, step] of steps) if (!nearest.has(file)) nearest.set(file, step);
    result.set(scene, nearest);
  }
  return result;
}

function caseNameOf(source) {
  const map = new Map();
  for (const match of source.matchAll(/^ *case ([a-zA-Z]+) = "([^"]+)"$/gmu))
    map.set(match[2], match[1]);
  return map;
}

export const NIGHTLY_SECONDS_PER_SCENE = 80;
export const NIGHTLY_SHARD_AUDIT_MINUTES = 45;
const NIGHTLY_SHARD_PLANNED_MINUTES = 40;

export function nightlyShards(sceneCount) {
  const scenesPerShard = Math.floor((NIGHTLY_SHARD_AUDIT_MINUTES * 60) / NIGHTLY_SECONDS_PER_SCENE);
  const count = Math.max(1, Math.ceil(sceneCount / scenesPerShard));
  return Array.from({ length: count }, (_, index) => `${index}/${count}`);
}

export function packScenes(scenes, seconds) {
  const shards = [];
  let used = Number.POSITIVE_INFINITY;
  for (const scene of scenes) {
    const takes = seconds(scene) ?? NIGHTLY_SECONDS_PER_SCENE;
    if (used + takes > NIGHTLY_SHARD_PLANNED_MINUTES * 60) {
      shards.push([]);
      used = 0;
    }
    shards.at(-1).push(scene);
    used += takes;
  }
  return shards;
}

const OVER_BASELINE = /([^|\s]+)\|[^:\n]*: \d+ accessibility issues, /gu;

export function scenesOverBaseline(log) {
  return [...new Set([...log.matchAll(OVER_BASELINE)].map((match) => match[1]))].sort();
}

export function scenesByPull({ scenes, pulls, reach }) {
  const owned = new Map();
  for (const scene of scenes) {
    const owners = pulls.filter(({ files }) => files.some((file) => reach.get(scene)?.has(file)));
    for (const { number } of owners.length > 0 ? owners : pulls)
      owned.set(number, [...(owned.get(number) ?? []), scene]);
  }
  return owned;
}

export function sceneReachIn(root) {
  const files = String(
    execFileSync("git", ["ls-files", "-z", "--", APPLE_ROOT], {
      cwd: root,
      maxBuffer: 64 * 1024 * 1024,
    }),
  )
    .split("\0")
    .filter(Boolean);
  return sceneReach(files, (file) => readFileSync(path.join(root, file), "utf8"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv[2] !== "--nightly-shards") {
    process.stderr.write("usage: apple-audit-scenes.mjs --nightly-shards\n");
    process.exit(64);
  }
  const names = auditSceneNames(readFileSync(path.join(process.cwd(), DEMO_SCENES), "utf8"));
  process.stdout.write(`${JSON.stringify(nightlyShards(names.length))}\n`);
}
