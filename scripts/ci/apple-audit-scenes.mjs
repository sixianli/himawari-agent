import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const APPLE_ROOT = "clients/apple/";
export const DEMO_SCENES = "clients/apple/Sources/HimawariShell/DemoScenes.swift";
export const BASELINE = "clients/apple/App/UITests/accessibility-baseline.json";

const PRIMARY = new Set(["struct", "class", "enum", "actor", "protocol"]);
const DECLARATION =
  /^[ \t]*(?:@\w+(?:\([^)]*\))?[ \t]+)*(?:(?:public|private|fileprivate|internal|package|final|open|indirect|nonisolated)[ \t]+)*(struct|class|enum|actor|protocol|extension)[ \t]+(\w+)/u;
export const ALL_SCENES_FILES = [
  /^clients\/apple\/App\/Himawari\.xcodeproj\//u,
  /Package\.(swift|resolved)$/u,
];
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
  const lookupByName = (text) => {
    const found = new Set();
    for (const token of tokens(text)) for (const block of byName.get(token) ?? []) found.add(block);
    return found;
  };
  return { swift, blocks, lookup, lookupByName };
}

export function sceneFileSets(files, read, names = auditSceneNames(read(DEMO_SCENES))) {
  return new Map(
    [...sceneReach(files, read, names)].map(([scene, reach]) => [scene, reach.reached]),
  );
}

export function sceneReach(files, read, names = auditSceneNames(read(DEMO_SCENES))) {
  const graph = buildSceneGraph(files, read);
  const demoFiles = graph.swift.filter((file) => /Demo/u.test(path.posix.basename(file)));
  const armsByScene = new Map();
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
      for (const name of arm.names)
        armsByScene.set(name, `${armsByScene.get(name) ?? ""}\n${body}`);
    }
  }
  const caseNames = caseNameOf(read(DEMO_SCENES));
  const result = new Map();
  for (const scene of names) {
    const caseName = caseNames.get(scene);
    const body = caseName === undefined ? undefined : armsByScene.get(caseName);
    if (body === undefined || tokens(body).size === 0) {
      result.set(scene, { reached: null, direct: null });
      continue;
    }
    const direct = new Set([...graph.lookupByName(body)].map((block) => block.file));
    const seen = new Set();
    const queue = [...graph.lookup(body)];
    while (queue.length > 0) {
      const block = queue.pop();
      if (seen.has(block)) continue;
      seen.add(block);
      for (const next of graph.lookup(block.head + block.body))
        if (!seen.has(next)) queue.push(next);
    }
    result.set(scene, { reached: new Set([...seen].map((block) => block.file)), direct });
  }
  return result;
}

function caseNameOf(source) {
  const map = new Map();
  for (const match of source.matchAll(/^ *case ([a-zA-Z]+) = "([^"]+)"$/gmu))
    map.set(match[2], match[1]);
  return map;
}

function baselineCounts(text) {
  if (!text) return new Map();
  return new Map(JSON.parse(text).map((entry) => [entry.key, entry.count]));
}

export function scenesOfChangedBaseline(baseText, headText) {
  const before = baselineCounts(baseText);
  const after = baselineCounts(headText);
  const scenes = new Set();
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if ((after.get(key) ?? 0) > (before.get(key) ?? 0)) scenes.add(key.split("|")[0]);
  }
  return scenes;
}

export const MAX_PR_SCENES = 40;

export const NIGHTLY_SECONDS_PER_SCENE = 80;
export const NIGHTLY_SHARD_AUDIT_MINUTES = 45;

export function nightlyShards(sceneCount) {
  const count = Math.max(
    1,
    Math.ceil((sceneCount * NIGHTLY_SECONDS_PER_SCENE) / (NIGHTLY_SHARD_AUDIT_MINUTES * 60)),
  );
  return Array.from({ length: count }, (_, index) => `${index}/${count}`);
}

export const PR_AUDIT_BUDGET_MINUTES = 40;
export const MINUTES_PER_SCENE = 1;
export const MAX_PR_SCENES_MUST = PR_AUDIT_BUDGET_MINUTES / MINUTES_PER_SCENE;

export const FIXED_FANOUT_SAMPLE = [
  "04-chat",
  "16-chat-states-1-empty",
  "16-chat-states-5-answering",
  "16-chat-states-10-failed",
  "next-2-chat-format",
  "next-2-chat-options",
  "next-2-chat-attach",
  "05-memory",
  "next-2-main",
  "next-3-her",
  "next-3-her-personalization",
  "next-3-her-voice",
  "next-3-her-notifications",
  "next-6-her-about",
  "next-14-her-appearance",
  "next-9-timers",
  "19-settings-more-1-abilities",
  "11-sign-in",
];

export const FIXED_SAMPLE_WANTED = 20;

export const LEFT_OUT_OF_FIXED_SAMPLE = {
  "next-14-her-bubble-color": "I-121",
  "next-16-done-actions": "I-121",
};

export function fixedSampleShortfall(all) {
  const have = fixedSample(all).length;
  if (have >= FIXED_SAMPLE_WANTED) return "";
  const missing = Object.entries(LEFT_OUT_OF_FIXED_SAMPLE)
    .map(([scene, incident]) => `${scene}(${incident})`)
    .join(",");
  return `FIXED_SAMPLE_SHORT have=${have} want=${FIXED_SAMPLE_WANTED} missing=${missing}`;
}

export function fixedSample(all) {
  const present = new Set(all);
  return FIXED_FANOUT_SAMPLE.filter((scene) => present.has(scene));
}

function inSampleOrder(all, keep) {
  const sample = fixedSample(all).filter((scene) => keep.has(scene));
  const rest = all.filter((scene) => keep.has(scene) && !sample.includes(scene));
  return [...sample, ...rest];
}

export function affectedScenes({ changed, files, read, baseBaseline, headBaseline }) {
  const all = auditSceneNames(read(DEMO_SCENES));
  const touched = changed.filter((file) => file.startsWith(APPLE_ROOT));
  const sources = touched.filter(
    (file) => file !== BASELINE && !AUDIT_NEUTRAL.some((rule) => rule.test(file)),
  );
  const unindexable = sources.filter((file) => !file.endsWith(".swift"));
  const allScenes = touched.some((file) => ALL_SCENES_FILES.some((rule) => rule.test(file)));
  const sampleReason = allScenes
    ? "all:fixed-sample"
    : unindexable.length > 0
      ? `unindexed:${unindexable[0]}`
      : "";
  const picked = new Set(sampleReason ? fixedSample(all) : []);
  const scenesFromBaseline = new Set();
  const direct = new Set();
  const reachedSize = new Map();
  if (touched.includes(BASELINE)) {
    for (const scene of scenesOfChangedBaseline(baseBaseline, headBaseline)) {
      picked.add(scene);
      scenesFromBaseline.add(scene);
    }
  }
  const swiftSources = sources.filter((file) => file.endsWith(".swift"));
  if (swiftSources.length > 0) {
    for (const [scene, { reached, direct: shown }] of sceneReach(files, read)) {
      reachedSize.set(scene, reached === null ? Infinity : reached.size);
      if (reached === null || swiftSources.some((file) => reached.has(file))) picked.add(scene);
      if (shown?.size > 0 && swiftSources.some((file) => shown.has(file))) direct.add(scene);
    }
  }
  const hit = all.filter((scene) => picked.has(scene));
  if (hit.length > MAX_PR_SCENES) {
    const fixed = new Set(fixedSample(all));
    const byNarrowest = (a, b) =>
      (reachedSize.get(a) ?? 0) - (reachedSize.get(b) ?? 0) || a.localeCompare(b);
    const priority = [
      ...hit.filter((scene) => scenesFromBaseline.has(scene)),
      ...hit
        .filter((scene) => direct.has(scene) && !scenesFromBaseline.has(scene))
        .sort(byNarrowest),
      ...hit.filter(
        (scene) => fixed.has(scene) && !direct.has(scene) && !scenesFromBaseline.has(scene),
      ),
    ];
    const must = new Set(priority.slice(0, MAX_PR_SCENES_MUST));
    const room = Math.max(0, MAX_PR_SCENES - must.size);
    const narrowest = hit
      .filter((scene) => !must.has(scene))
      .sort(byNarrowest)
      .slice(0, room);
    const keep = new Set([...must, ...narrowest]);
    return { scenes: inSampleOrder(all, keep), reason: "affected:fixed-sample" };
  }
  if (sampleReason) return { scenes: inSampleOrder(all, new Set(hit)), reason: sampleReason };
  return { scenes: hit, reason: hit.length === 0 ? "none" : "affected" };
}

function git(root, args) {
  return String(execFileSync("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 }));
}

export function sceneSelection(root, base, head) {
  const changed = git(root, ["diff", "--name-only", "-z", base, head]).split("\0").filter(Boolean);
  const files = git(root, ["ls-files", "-z", "--", APPLE_ROOT]).split("\0").filter(Boolean);
  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      return "";
    }
  };
  const show = (ref) => {
    try {
      return git(root, ["show", `${ref}:${BASELINE}`]);
    } catch {
      return "";
    }
  };
  return affectedScenes({
    changed,
    files,
    read,
    baseBaseline: show(base),
    headBaseline: read(BASELINE),
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [base, head] = process.argv.slice(2);
  if (base === "--nightly-shards") {
    const names = auditSceneNames(readFileSync(path.join(process.cwd(), DEMO_SCENES), "utf8"));
    console.log(JSON.stringify(nightlyShards(names.length)));
    process.exit(0);
  }
  if (!base || !head) {
    console.error("usage: apple-audit-scenes.mjs <base> <head>");
    process.exit(2);
  }
  const { scenes, reason } = sceneSelection(process.cwd(), base, head);
  console.log(`scenes=${scenes.join(",")}`);
  console.log(`count=${scenes.length}`);
  console.log(`reason=${reason}`);
  const root = process.cwd();
  const shortfall = fixedSampleShortfall(
    auditSceneNames(readFileSync(path.join(root, DEMO_SCENES), "utf8")),
  );
  if (shortfall) console.error(`::warning::${shortfall}`);
}
