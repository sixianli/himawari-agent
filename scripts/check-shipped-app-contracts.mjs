import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { PACKAGE_WORKFLOW, packagedCommit } from "./ci/package-commit.mjs";
import { githubReader } from "./github-reader.mjs";

const CONTRACTS = "packages/gateway-contracts/src";
const APP_SOURCES = "clients/apple/Sources";
const CATALOGUE_OF_EVERY_TYPE = `${APP_SOURCES}/HimawariManage/Generated/ClientCapabilities.swift`;
const APP_CODE = [APP_SOURCES, "clients/apple/App", `:(exclude)${CATALOGUE_OF_EVERY_TYPE}`];
export const STILL_INSTALLED_DAYS = 3;
const PAGE_SIZE = 100;
const OUTPUT_BYTES = 256 * 1024 * 1024;
const reader = fileURLToPath(new URL("./read-gateway-schemas.mjs", import.meta.url));

export function readSchemas(directory) {
  const run = spawnSync(process.execPath, ["--no-warnings", reader, directory], {
    encoding: "utf8",
    maxBuffer: OUTPUT_BYTES,
  });
  if (run.status !== 0) throw new Error(`SHIPPED_APP_SCHEMAS_UNREADABLE ${run.stderr}`);
  return JSON.parse(run.stdout);
}

const NOT_DECODED = /\bprivate\b|@State|@Binding|@Environment|\bvar\b[^{]*\{/u;

const SCREEN_START =
  /^([ \t]*)(?:\w+[ \t]+)*struct\s+\w+(?:<[^{]*>)?\s*:\s*(?:[^{]*,\s*)?View\b[^{]*\{/gmu;

function withoutScreens(swift) {
  let kept = "";
  let from = 0;
  for (const start of swift.matchAll(SCREEN_START)) {
    if (start.index < from) continue;
    const end = swift.indexOf(`\n${start[1]}}`, start.index);
    if (end < 0) break;
    kept += swift.slice(from, start.index);
    from = end;
  }
  return kept + swift.slice(from);
}

export function appReader(swift) {
  const declared = new Set(
    withoutScreens(swift)
      .split("\n")
      .filter((line) => !NOT_DECODED.test(line))
      .flatMap((line) => [...line.matchAll(/\b(?:let|var)\s+`?([A-Za-z_]\w*)`?\s*:/gu)])
      .map(([, name]) => name),
  );
  const quoted = new Set([...swift.matchAll(/"([^"\\\n]+)"/gu)].map(([, text]) => text));
  return {
    reads: (name) => declared.has(name) || quoted.has(name),
    asks: (type) => quoted.has(type),
  };
}

function unwrapped(schema) {
  const inner = schema?.anyOf?.filter(({ type }) => type !== "null");
  return inner?.length === 1
    ? { schema: inner[0], nullable: inner.length < schema.anyOf.length }
    : { schema: schema ?? {}, nullable: false };
}

const mustHave = (schema, name) => schema.required?.includes(name) ?? false;

const kindOf = (schema) => ("const" in schema ? typeof schema.const : schema.type);

function answerProblems(before, after, where, reads) {
  const old = unwrapped(before);
  const now = unwrapped(after);
  if (now.nullable && !old.nullable) return [`${where} 以前一定有值，现在可能是 null`];
  const [oldKind, nowKind] = [kindOf(old.schema), kindOf(now.schema)];
  if (oldKind && nowKind && oldKind !== nowKind)
    return [`${where} 的类型从 ${oldKind} 变成了 ${nowKind}`];
  if (oldKind === "array")
    return answerProblems(old.schema.items, now.schema.items, `${where}[]`, reads);
  if (oldKind !== "object" || !old.schema.properties) return [];
  return Object.entries(old.schema.properties).flatMap(([name, schema]) => {
    if (!reads(name)) return [];
    const next = now.schema.properties?.[name];
    const mayBeMissing = unwrapped(schema).nullable || !mustHave(old.schema, name);
    if (!next) return mayBeMissing ? [] : [`${where}.${name} 没有了`];
    if (!mayBeMissing && !mustHave(now.schema, name))
      return [`${where}.${name} 以前一定有，现在可能不带`];
    return answerProblems(schema, next, `${where}.${name}`, reads);
  });
}

function requestProblems(before, after, where) {
  const old = unwrapped(before);
  const now = unwrapped(after);
  if (old.nullable && !now.nullable) return [`${where} 以前可以是 null，现在不收`];
  const [oldKind, nowKind] = [kindOf(old.schema), kindOf(now.schema)];
  if (oldKind && nowKind && oldKind !== nowKind)
    return [`${where} 的类型从 ${oldKind} 变成了 ${nowKind}`];
  if (oldKind === "array") return requestProblems(old.schema.items, now.schema.items, `${where}[]`);
  if (old.schema.enum && now.schema.enum)
    return old.schema.enum
      .filter((value) => !now.schema.enum.includes(value))
      .map((value) => `${where} 不再收 ${value}`);
  if (oldKind !== "object" || !old.schema.properties || !now.schema.properties) return [];
  const names = new Set([
    ...Object.keys(old.schema.properties),
    ...Object.keys(now.schema.properties),
  ]);
  return [...names].flatMap((name) => {
    const [was, is] = [old.schema.properties[name], now.schema.properties[name]];
    if (!is) return [`${where}.${name} 不再收了`];
    const insisted = mustHave(now.schema, name) && !mustHave(old.schema, name);
    if (insisted) return [`${where}.${name} 成了必填，旧包不会带`];
    if (!was) return [];
    return requestProblems(was, is, `${where}.${name}`);
  });
}

const isRequest = ({ kind }) => kind === "query" || kind === "command";

function answersNothingAsked(type, types, asks) {
  const family = type.slice(0, type.lastIndexOf(".") + 1);
  const requests = Object.keys(types).filter(
    (other) => isRequest(types[other]) && other.startsWith(family),
  );
  return requests.length > 0 && !requests.some(asks);
}

export function shippedAppProblems({ shipped, current, swift }) {
  const { reads, asks } = appReader(swift);
  return Object.entries(shipped).flatMap(([gateway, types]) =>
    Object.entries(types).flatMap(([type, { kind, payload }]) => {
      const now = current[gateway]?.[type];
      const request = isRequest({ kind });
      if (request ? !asks(type) : answersNothingAsked(type, types, asks)) return [];
      if (!now) return request ? [`${type} 服务器不再认`] : [];
      return request
        ? requestProblems(payload, now.payload, type)
        : answerProblems(payload, now.payload, type, reads);
    }),
  );
}

export function schemasAt(root, commit) {
  const directory = mkdtempSync(path.join(tmpdir(), "shipped-contracts-"));
  try {
    const archive = execFileSync("git", ["archive", commit, CONTRACTS], {
      cwd: root,
      maxBuffer: OUTPUT_BYTES,
    });
    execFileSync("tar", ["-x", "-C", directory], { input: archive });
    return readSchemas(path.join(directory, CONTRACTS));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function swiftAt(root, commit) {
  const archive = execFileSync("git", ["archive", commit, ...APP_CODE], {
    cwd: root,
    maxBuffer: OUTPUT_BYTES,
  });
  return execFileSync("tar", ["-x", "-O", "--wildcards", "*.swift"], {
    input: archive,
    encoding: "utf8",
    maxBuffer: OUTPUT_BYTES,
  });
}

export async function shippedCommits({ repo, now, read }) {
  const pages = async (endpoint, pick) => {
    const items = [];
    for (let page = 1; ; page += 1) {
      const found = pick(await read(`/${endpoint}&page=${page}`));
      items.push(...found);
      if (found.length < PAGE_SIZE) return items;
    }
  };
  const { workflow_runs: runs } = await read(
    `/repos/${repo}/actions/workflows/${PACKAGE_WORKFLOW}/runs?status=success&branch=main&per_page=20`,
  );
  if (!runs?.length) throw new Error("SHIPPED_APP_UNKNOWN 查不到任何一次成功的 TestFlight 出包");
  const since = now - STILL_INSTALLED_DAYS * 86_400_000;
  const installed = runs.filter((run, index) => index === 0 || Date.parse(run.created_at) >= since);
  const commits = [];
  for (const run of installed) commits.push(await packagedCommit({ repo, run, pages }));
  return [...new Set(commits)];
}

async function main() {
  const root = process.cwd();
  const commits = await shippedCommits({
    repo: process.env.GITHUB_REPOSITORY,
    now: Date.now(),
    read: githubReader({
      api: process.env.GITHUB_API_URL ?? "https://api.github.com",
      tokens: [process.env.GH_TOKEN],
      code: "SHIPPED_APP",
    }),
  });
  const current = readSchemas(path.join(root, CONTRACTS));
  const found = new Map();
  for (const commit of commits) {
    const problems = shippedAppProblems({
      shipped: schemasAt(root, commit),
      current,
      swift: swiftAt(root, commit),
    });
    for (const problem of problems)
      found.set(problem, [...(found.get(problem) ?? []), commit.slice(0, 9)]);
  }
  for (const [problem, packages] of found)
    process.stderr.write(
      `SHIPPED_APP_CONTRACT_BROKEN ${problem}（装着的包：${packages.join("、")}）\n`,
    );
  if (found.size > 0) {
    process.stderr.write(
      `手机上装着的 TestFlight 包还在用这些格式，服务器一上线它们就读不出来。让服务器继续照旧格式回答，等不用它的包发出去满 ${STILL_INSTALLED_DAYS} 天再删。\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`SHIPPED_APP_CONTRACTS passed packages=${commits.length}\n`);
}

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1] ?? "")) await main();
