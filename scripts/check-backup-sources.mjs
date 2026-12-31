import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SOURCES_FILE = "scripts/operations/backup/sources.json";
const INSTANCE_FILE = "scripts/delivery-mode/instances/andy-production.json";
const COMPUTERS_FILE = "scripts/operations/computers/settings.json";
const SHORTEST_REASON = 10;

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const matcher = (pattern) => new RegExp(`^${pattern.split("*").map(escaped).join("[^/]*")}$`, "u");

const withParents = (place) => {
  const found = [];
  for (let at = place; at !== "/"; at = path.posix.dirname(at)) found.push(at);
  return found;
};

export function mustBeBackedUp({ instance, computers }) {
  const { stateRoot, config } = instance.fixedByTemplate;
  const computer = `${computers.paths.stateDirectory}/computers/any-computer`;
  return [
    config,
    computers.paths.config,
    `${stateRoot}/authority.json`,
    `${stateRoot}/secrets/any-key.v1`,
    `${stateRoot}/data/payload-ciphertext/any-attachment`,
    `${stateRoot}/data/chat-deletions.json`,
    `${stateRoot}/data/device-uploads/media/any-file`,
    ...computers.paths.seedRoots.map((root) => `${root}/any-file`),
    `${computer}/home/workspace/any-file`,
    `${computer}/home/home/code/any-file`,
    `${computer}/home/system/usr/upper/any-file`,
    `${computer}/home/.himawari/browser/profile/Default/Cookies`,
    `${computer}/home/.himawari/browser/profile/Default/Login Data`,
    `${computer}/drafts/any-draft/upper/any-file`,
    `${computers.paths.stateDirectory}/projects/any-project/disk.img`,
  ];
}

export function backupSourceProblems({ listed, essential, root = repositoryRoot }) {
  const problems = [];
  const seen = new Set();
  const roots = listed.sources.map(matcher);
  const entries = listed.notBackedUp.map((entry) => ({ ...entry, matches: matcher(entry.path) }));
  for (const { path: place, reason, madeBy } of entries) {
    if (seen.has(place)) problems.push(`${place}：登记了两次，删掉一条。`);
    seen.add(place);
    if (typeof reason !== "string" || reason.trim().length < SHORTEST_REASON)
      problems.push(`${place}：没有写清楚为什么不备份。`);
    if (!place.startsWith("/") || path.posix.normalize(place) !== place)
      problems.push(`${place}：要写从 / 开始的完整路径。`);
    const file = madeBy?.file && path.join(root, madeBy.file);
    if (!file || !madeBy.text)
      problems.push(`${place}：madeBy 要写明是哪个文件里的哪段代码建的它。`);
    else if (!existsSync(file) || !readFileSync(file, "utf8").includes(madeBy.text))
      problems.push(
        `${place}：${madeBy.file} 里已经没有 ${madeBy.text}。这个目录不再有人建就删掉这一条；换了地方就改 madeBy。`,
      );
  }
  for (const place of essential) {
    if (!withParents(place).some((at) => roots.some((matches) => matches.test(at))))
      problems.push(`${place}：不在 sources 里，备份会漏掉它。`);
    const blocker = entries.find(({ matches }) =>
      withParents(place).some((at) => matches.test(at)),
    );
    if (blocker) problems.push(`${place}：必须备份，却被 ${blocker.path} 这一条挡在外面。`);
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const read = (file) => JSON.parse(readFileSync(path.join(repositoryRoot, file), "utf8"));
  const listed = read(SOURCES_FILE);
  const problems = backupSourceProblems({
    listed,
    essential: mustBeBackedUp({ instance: read(INSTANCE_FILE), computers: read(COMPUTERS_FILE) }),
  });
  for (const problem of problems) process.stderr.write(`BACKUP_SOURCES ${problem}\n`);
  if (problems.length > 0)
    process.stderr.write(
      `默认全部备份，不备份的要在 ${SOURCES_FILE} 登记并写清原因（ADR 0441 决定 6）。\n`,
    );
  process.stdout.write(
    `BACKUP_SOURCES ${problems.length === 0 ? "passed" : "failed"} notBackedUp=${listed.notBackedUp.length}\n`,
  );
  process.exitCode = problems.length === 0 ? 0 : 1;
}
