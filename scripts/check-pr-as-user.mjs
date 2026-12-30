import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { changedFiles, getJson } from "./check-incident-runs.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const USER_VISIBLE_FILE = "ci/user-visible.json";
const HEADING = /^#{2,3}[ \t]*当一遍用户[ \t]*$/m;
const PICTURE =
  /!\[[^\]]*\]\(https:\/\/\S+\)|<img\b[^>]*\bsrc=|https:\/\/github\.com\/\S+\/actions\/runs\/\d+|https:\/\/claude\.ai\/\S+/u;
const UNSEEN = /^看不见变化[：:][ \t]*\S.{5,}$/mu;
export const QUESTIONS = Object.freeze([
  "没有它行不行",
  "看得懂、分得清吗",
  "能不能少点一次",
  "照哪种真实内容看的",
]);

export function visibleFiles(changed, { paths, except }) {
  return changed.filter(
    (file) =>
      paths.some((prefix) => file.startsWith(prefix)) &&
      !except.some((part) => file.startsWith(part) || file.endsWith(part)),
  );
}

export function asUserSection(body) {
  const text = (body ?? "").replace(/\r\n/g, "\n");
  const start = text.search(HEADING);
  if (start < 0) return "";
  const rest = text.slice(start).split("\n").slice(1).join("\n");
  const end = rest.search(/^#{1,3}[ \t]/m);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

export function judgeAsUser({ visible, body }) {
  if (visible.length === 0) return [];
  const section = asUserSection(body);
  if (section.length === 0) return [`PR_AS_USER_MISSING files=${visible.slice(0, 5).join(",")}`];
  if (UNSEEN.test(section)) return [];
  const errors = [];
  if (!PICTURE.test(section)) errors.push("PR_AS_USER_NO_SCREENSHOT");
  const lines = section.split("\n");
  for (const question of QUESTIONS) {
    const line = lines.find((one) => one.includes(question));
    const answer = line
      ?.slice(line.indexOf(question) + question.length)
      .replace(/^[\s*？?：:]+/u, "");
    if (!answer) errors.push(`PR_AS_USER_UNANSWERED ${question}`);
  }
  return errors;
}

export function readVisible(root) {
  const settings = JSON.parse(readFileSync(path.join(root, USER_VISIBLE_FILE), "utf8"));
  const tracked = execFileSync("git", ["ls-files"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  }).split("\n");
  const gone = settings.paths.filter((prefix) => !tracked.some((file) => file.startsWith(prefix)));
  return { settings, errors: gone.map((prefix) => `PR_AS_USER_PATH_MATCHES_NOTHING ${prefix}`) };
}

export async function checkPrAsUser({
  root = repositoryRoot,
  api = process.env.GITHUB_API_URL ?? "https://api.github.com",
  token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "",
  repository = process.env.GITHUB_REPOSITORY ?? "",
  eventPath = process.env.GITHUB_EVENT_PATH ?? "",
} = {}) {
  const { settings, errors } = readVisible(root);
  if (errors.length > 0) return errors;
  const { number } = JSON.parse(readFileSync(eventPath, "utf8")).pull_request;
  const changed = changedFiles(root, eventPath);
  if (changed === undefined) return ["PR_AS_USER_EVENT_MISSING"];
  const visible = visibleFiles(changed, settings);
  if (visible.length === 0) return [];
  try {
    const pull = await getJson(api, token, `/repos/${repository}/pulls/${number}`);
    return judgeAsUser({ visible, body: pull.body });
  } catch (error) {
    return [error.message.replace(/^INCIDENT_RUNS_UNAVAILABLE/, "PR_AS_USER_UNAVAILABLE")];
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = await checkPrAsUser();
  for (const error of errors) process.stderr.write(`${error}\n`);
  if (errors.length > 0)
    process.stderr.write(
      `PR_AS_USER_HELP 这个 PR 改了用户看得见的东西（${USER_VISIBLE_FILE}）：在 PR 说明里加一节“## 当一遍用户”，贴真实场景的截图或跑出截图的运行链接，并逐条回答：${QUESTIONS.join("；")}。画面里的内容要和真实对话一样长、一样的样子（长回答、带动作的选项、程序自己补的小字都在），字是编的；真实对话的原文和截图不许放进 PR。确实看不出变化的，写一行“看不见变化：原因”\n`,
    );
  process.stdout.write(`PR_AS_USER ${errors.length === 0 ? "passed" : "failed"}\n`);
  process.exitCode = errors.length === 0 ? 0 : 1;
}
