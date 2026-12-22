import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LEGACY_MIGRATION_COUNT } from "./operations/workspace-lifecycle-audit.mjs";
import {
  LEGACY_FILE,
  META_FILE,
  TIMESTAMP_FILE,
  analyzeMigrations,
  checkAgainstApplied,
  olderReleaseProblems,
  replayAll,
} from "./migration-conflicts/analyze.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = join(root, "packages/persistence-sqlite/src/migrations");

function git(args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function baseRef() {
  const flag = process.argv.indexOf("--base");
  if (flag !== -1) return process.argv[flag + 1];
  try {
    git(["fetch", "--quiet", "origin", "main"]);
  } catch (error) {
    if (process.env.GITHUB_ACTIONS === "true") {
      return localBase();
    }
    console.error(
      `MIGRATION_CONFLICT FETCH_FAILED cannot update origin/main (${error instanceof Error ? error.message.split("\n")[0] : "unknown"}); pass --base <commit> to compare offline`,
    );
    process.exit(1);
  }
  return localBase();
}

function localBase() {
  for (const candidate of ["origin/main", "main"]) {
    try {
      return git(["merge-base", "HEAD", candidate]);
    } catch {}
  }
  console.error(
    "MIGRATION_CONFLICT BASE_UNKNOWN no origin/main or main to compare against; pass --base <commit>",
  );
  process.exit(1);
}

function baseFileNames(ref) {
  const listing = git([
    "ls-tree",
    "--name-only",
    ref,
    "packages/persistence-sqlite/src/migrations/",
  ]);
  return new Set(listing.split("\n").map((line) => line.split("/").pop()));
}

export function changedExistingFiles(ref, repository = root) {
  const prefix = "packages/persistence-sqlite/src/migrations/";
  const run = (args) =>
    execFileSync("git", args, {
      cwd: repository,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const problems = [];
  const baseFiles = run(["ls-tree", "-r", ref, "--", prefix])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [meta, file] = line.split("\t");
      return { blob: meta.split(" ")[2], file: file.slice(prefix.length) };
    });
  for (const { blob, file } of baseFiles) {
    const path = join(repository, prefix, file);
    if (!existsSync(path)) {
      problems.push(`EXISTING_MIGRATION_REMOVED ${file}`);
      continue;
    }
    if (run(["hash-object", path]) === blob) continue;
    if (
      file.endsWith(".meta.json") &&
      onlyDeclaresRebuilds(run(["cat-file", "-p", blob]), readFileSync(path, "utf8"))
    ) {
      continue;
    }
    problems.push(`EXISTING_MIGRATION_CHANGED ${file}`);
  }
  return problems;
}

export function onlyDeclaresRebuilds(before, after) {
  let previous;
  let next;
  try {
    previous = JSON.parse(before);
    next = JSON.parse(after);
  } catch {
    return false;
  }
  const { rebuilds: oldRebuilds = [], ...oldRest } = previous;
  const { rebuilds: newRebuilds = [], ...newRest } = next;
  if (JSON.stringify(oldRest) !== JSON.stringify(newRest)) return false;
  if (!Array.isArray(newRebuilds) || !Array.isArray(oldRebuilds)) return false;
  const alters = new Set(Array.isArray(newRest.alters) ? newRest.alters : []);
  const added = newRebuilds.filter((table) => !oldRebuilds.includes(table));
  return (
    added.length > 0 &&
    oldRebuilds.every((table) => newRebuilds.includes(table)) &&
    added.every((table) => alters.has(table))
  );
}

export function loadEntries() {
  const names = readdirSync(directory);
  const legacy = names.filter((name) => LEGACY_FILE.test(name)).sort();
  const stamped = names.filter((name) => TIMESTAMP_FILE.test(name)).sort();
  const unknown = names.filter(
    (name) => !LEGACY_FILE.test(name) && !TIMESTAMP_FILE.test(name) && !META_FILE.test(name),
  );
  const toEntry = (file) => {
    const match = TIMESTAMP_FILE.exec(file);
    return {
      file,
      id: match ? match[1] : file.slice(0, 4),
      name: match ? match[2] : file.slice(5, -4),
      sql: readFileSync(join(directory, file), "utf8"),
    };
  };
  return { legacy: legacy.map(toEntry), stamped: stamped.map(toEntry), unknown };
}

export function loadMeta(entries) {
  const meta = {};
  for (const entry of entries) {
    const path = join(directory, `${entry.id}_${entry.name}.meta.json`);
    if (existsSync(path)) meta[entry.id] = JSON.parse(readFileSync(path, "utf8"));
  }
  return meta;
}

export function loadMetaFromCommit(commit, entries) {
  const prefix = "packages/persistence-sqlite/src/migrations/";
  const meta = {};
  for (const entry of entries) {
    try {
      meta[entry.id] = JSON.parse(
        execFileSync("git", ["show", `${commit}:${prefix}${entry.id}_${entry.name}.meta.json`], {
          cwd: root,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }),
      );
    } catch {}
  }
  return meta;
}

export function loadEntriesFromCommit(commit) {
  const prefix = "packages/persistence-sqlite/src/migrations/";
  const names = git(["ls-tree", "--name-only", commit, prefix])
    .split("\n")
    .map((line) => line.split("/").pop());
  const read = (file) =>
    execFileSync("git", ["show", `${commit}:${prefix}${file}`], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
  const toEntry = (file) => {
    const match = TIMESTAMP_FILE.exec(file);
    return {
      file,
      id: match ? match[1] : file.slice(0, 4),
      name: match ? match[2] : file.slice(5, -4),
      sql: read(file),
    };
  };
  return {
    legacy: names
      .filter((name) => LEGACY_FILE.test(name))
      .sort()
      .map(toEntry),
    stamped: names
      .filter((name) => TIMESTAMP_FILE.test(name))
      .sort()
      .map(toEntry),
    unknown: names.filter(
      (name) => !LEGACY_FILE.test(name) && !TIMESTAMP_FILE.test(name) && !META_FILE.test(name),
    ),
  };
}

export function releaseSourcesMentioning(ref, names, repository = root) {
  if (names.length === 0) return [];
  const run = (args) =>
    execFileSync("git", args, { cwd: repository, encoding: "utf8", maxBuffer: 1 << 28 });
  const patterns = names.flatMap((name) => ["-e", /^[a-z0-9_]+/u.exec(name)[0]]);
  let listing;
  try {
    listing = run([
      "grep",
      "-lwz",
      ...patterns,
      ref,
      "--",
      ":(glob)apps/*/src/**",
      ":(glob)packages/*/src/**",
    ]);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
  return listing
    .split("\0")
    .filter(Boolean)
    .map((object) => ({
      name: object.slice(object.indexOf(":") + 1),
      text: run(["show", object]),
    }));
}

function main() {
  const commitFlag = process.argv.indexOf("--commit");
  if (commitFlag !== -1) {
    const { legacy, stamped, unknown } = loadEntriesFromCommit(process.argv[commitFlag + 1]);
    const problems = unknown.map((name) => `UNRECOGNIZED_FILE ${name}`);
    if (legacy.length !== LEGACY_MIGRATION_COUNT)
      problems.push(
        `LEGACY_SET_CHANGED expected ${LEGACY_MIGRATION_COUNT} numbered files, found ${legacy.length}`,
      );
    problems.push(...replayAll([...legacy, ...stamped]));
    const appliedFlag = process.argv.indexOf("--applied");
    if (appliedFlag !== -1) {
      const applied = process.argv[appliedFlag + 1]
        .split(",")
        .filter(Boolean)
        .map((item) => {
          const [id, digest, name] = item.split(":");
          return { id, digest, name };
        });
      problems.push(
        ...checkAgainstApplied({
          entries: [...legacy, ...stamped],
          applied,
          meta: loadMetaFromCommit(process.argv[commitFlag + 1], stamped),
        }),
      );
    }
    if (problems.length > 0) {
      for (const problem of problems) console.error(`MIGRATION_CONFLICT ${problem}`);
      process.exit(1);
    }
    console.log(
      `MIGRATION_CONFLICTS passed commit=${process.argv[commitFlag + 1]} migrations=${legacy.length + stamped.length}`,
    );
    return;
  }
  const { legacy, stamped, unknown } = loadEntries();
  const problems = unknown.map((name) => `UNRECOGNIZED_FILE ${name}`);
  if (legacy.length !== LEGACY_MIGRATION_COUNT)
    problems.push(
      `LEGACY_SET_CHANGED expected ${LEGACY_MIGRATION_COUNT} numbered files, found ${legacy.length}`,
    );
  const ref = baseRef();
  problems.push(...changedExistingFiles(ref));
  const known = baseFileNames(ref);
  const base = [...legacy, ...stamped.filter((entry) => known.has(entry.file))];
  const added = stamped.filter((entry) => !known.has(entry.file));
  const meta = loadMeta(added);
  problems.push(...analyzeMigrations({ base, added, meta }));
  if (problems.length === 0)
    problems.push(
      ...olderReleaseProblems({
        base,
        added,
        meta,
        sourcesMentioning: (names) => releaseSourcesMentioning(ref, names),
      }),
    );
  if (problems.length > 0) {
    for (const problem of problems) console.error(`MIGRATION_CONFLICT ${problem}`);
    process.exit(1);
  }
  console.log(`MIGRATION_CONFLICTS passed base=${base.length} added=${added.length}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
