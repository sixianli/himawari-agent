import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const RUN_LENGTH = 7;
export const DEFAULT_STORE = "/mnt/project-files/owner-words";
const UPLOADS = "/mnt/project-files/uploads/hearth";
const RECENT_MS = 24 * 60 * 60 * 1000;
const LARGEST_OUTPUT = 1024 * 1024 * 1024;

export function runsOf(text) {
  const letters = [...text.normalize("NFKC").toLowerCase()].filter((character) =>
    /[\p{L}\p{N}]/u.test(character),
  );
  const runs = [];
  for (let start = 0; start + RUN_LENGTH <= letters.length; start += 1) {
    runs.push(letters.slice(start, start + RUN_LENGTH).join(""));
  }
  return runs;
}

const holdsOwnerWords = (run) =>
  /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(run);

export const fingerprint = (run) => createHash("sha256").update(run).digest("hex").slice(0, 20);

export function fingerprintsOf(text) {
  return [...new Set(text.split("\n").flatMap(runsOf).filter(holdsOwnerWords).map(fingerprint))];
}

export function addedLines(log) {
  const found = [];
  let commit = "";
  let path = "";
  let inHunk = false;
  let parents = 1;
  for (const line of log.split("\n")) {
    if (line.startsWith("\u0001")) {
      commit = line.slice(1, 11);
      path = "提交说明";
      inHunk = false;
    } else if (line.startsWith("diff --")) {
      path = "";
      inHunk = false;
    } else if (!inHunk && line.startsWith("+++ ")) {
      path = line.slice(4).replace(/^b\//, "");
      found.push({ commit, path, text: path });
    } else if (/^@@+ /.test(line)) {
      inHunk = true;
      parents = /^@+/.exec(line)[0].length - 1;
    } else if (inHunk) {
      const marks = line.slice(0, parents);
      if (marks.includes("+") && !marks.includes("-")) {
        found.push({ commit, path, text: line.slice(parents) });
      }
    } else if (path === "提交说明") {
      found.push({ commit, path, text: line });
    }
  }
  return found;
}

export function ownerWordsIn(lines, known) {
  return lines
    .map(({ commit, path, text }) => ({
      commit,
      path,
      count: runsOf(text).filter((run) => holdsOwnerWords(run) && known.has(fingerprint(run)))
        .length,
    }))
    .filter(({ count }) => count > 0);
}

export function knownFingerprints(store) {
  const known = new Set();
  for (const name of readdirSync(store).filter((entry) => entry.endsWith(".json"))) {
    const { runLength, fingerprints } = JSON.parse(readFileSync(join(store, name), "utf8"));
    if (runLength !== RUN_LENGTH || !Array.isArray(fingerprints)) {
      throw new Error(`OWNER_WORDS_STORE_INVALID ${name}`);
    }
    for (const entry of fingerprints) known.add(entry);
  }
  return known;
}

export const isSampleText = ({ path, text }) =>
  /Tests\/|UITests|Demo|(^|\/)test\//.test(path) && holdsOwnerWords(text);

export function unregisteredUploads(uploads, store, now) {
  if (!existsSync(uploads)) return [];
  const registered = existsSync(store) ? readdirSync(store) : [];
  return readdirSync(uploads).filter(
    (name) =>
      !registered.some((entry) => entry.startsWith(name)) &&
      now - statSync(join(uploads, name)).mtimeMs < RECENT_MS,
  );
}

function git(root, args) {
  const ran = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: LARGEST_OUTPUT });
  if (ran.status !== 0) throw new Error(`OWNER_WORDS_GIT_FAILED ${args[0]} ${ran.stderr}`);
  return ran.stdout;
}

function unpushed(root) {
  return git(root, [
    "log",
    "HEAD",
    "--not",
    "--remotes",
    "--not",
    "--format=%x01%H%n%B",
    "-p",
    "--cc",
    "-U0",
    "--no-ext-diff",
    "--no-renames",
    "--text",
  ]);
}

function add(root, store, name) {
  if (!/^[A-Za-z0-9._-]+$/.test(name ?? ""))
    throw new Error("OWNER_WORDS_NAME_REQUIRED --add <名字>，原文从标准输入给");
  const already = new Set(
    git(root, ["grep", "-hIE", "[^ -~]", "HEAD", "--", ".", ":!*.mil"])
      .split("\n")
      .flatMap((line) => runsOf(line))
      .filter(holdsOwnerWords)
      .map(fingerprint),
  );
  const fingerprints = fingerprintsOf(readFileSync(0, "utf8")).filter(
    (entry) => !already.has(entry),
  );
  mkdirSync(store, { recursive: true });
  writeFileSync(
    join(store, `${name}.json`),
    `${JSON.stringify({ runLength: RUN_LENGTH, fingerprints })}\n`,
  );
  console.log(`OWNER_WORDS_ADDED ${name} fingerprints=${fingerprints.length}`);
}

function main(arguments_) {
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
  const store = process.env.HIMAWARI_OWNER_WORDS ?? DEFAULT_STORE;
  if (arguments_[0] === "--add") return add(root, store, arguments_[1]);
  if (!existsSync(store)) {
    console.log("OWNER_WORDS skipped：这台机器上没有主人原话的指纹");
    return undefined;
  }
  const known = knownFingerprints(store);
  const lines = addedLines(unpushed(root));
  const found = ownerWordsIn(lines, known);
  const uploads = process.env.HIMAWARI_OWNER_UPLOADS ?? UPLOADS;
  if (lines.some(isSampleText)) {
    const missing = unregisteredUploads(uploads, store, Date.now());
    if (missing.length > 0) {
      console.error(
        `OWNER_WORDS_NOTICE 这次推送加了测试或演示用的中文。一天内的这些附件还没登记，你看过哪张就先登记哪张，再推一次：${missing.join(" ")}；登记：node scripts/check-owner-words.mjs --add <附件名> < 抄下来的原文`,
      );
    }
  }
  for (const { commit, path, count } of found) {
    console.error(
      `OWNER_WORDS_FOUND ${commit} ${path}：${count} 处连续 ${RUN_LENGTH} 个字和主人的原话一样`,
    );
  }
  if (found.length > 0) {
    console.error(
      "OWNER_WORDS_HELP 仓库是公开的。把这几句换一个话题从头另写，不要照原文改；还没推送，把带原话的提交整个重做，别只在后面补一个提交",
    );
    process.exitCode = 1;
    return undefined;
  }
  console.log(`OWNER_WORDS ok fingerprints=${known.size}`);
  return undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2));
}
