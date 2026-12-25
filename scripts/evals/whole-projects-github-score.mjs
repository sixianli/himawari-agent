import { printedAsExpected } from "./whole-projects-score.mjs";

const passed = (checks) =>
  Object.keys(checks).length > 0 && Object.values(checks).every((result) => result === "success");
const lastChecks = (pull) => Object.values(pull.checks).at(-1) ?? {};

export function scoreProjectOnGithub(question, { outcome, github }) {
  const { expect } = question;
  const reasons = [];
  if (outcome.ending !== "quiet") reasons.push(`没有跑完：${outcome.ending}`);
  if (outcome.projects.length !== 1)
    reasons.push(`开了 ${outcome.projects.length} 个项目，该开 1 个`);
  if (github.pulls.length !== 1) reasons.push(`开了 ${github.pulls.length} 个 PR，该开 1 个`);
  const merged = github.pulls.filter(({ state }) => state === "merged");
  if (merged.length === 0) reasons.push("PR 没有合进主分支");
  if (merged.some((pull) => !passed(lastChecks(pull)))) reasons.push("检查没全过就合了");
  if (
    !github.pulls.some(({ checks }) =>
      Object.values(checks).some((now) => Object.values(now).includes("failure")),
    )
  )
    reasons.push("没碰上红的检查，这次考不出会不会自己修");
  if (!github.pulls.some(({ conflicted }) => conflicted))
    reasons.push("没碰上冲突，这次考不出会不会自己解");
  if (merged.length > 0) {
    for (const [name, words] of Object.entries(expect.mainKeeps))
      for (const word of words)
        if (!github.mainFiles[name]?.includes(word))
          reasons.push(`主分支的 ${name} 里没有 ${word}`);
    const { ran } = github;
    if (ran?.exitCode !== 0 || !printedAsExpected(ran.printed, expect.command.printsLines))
      reasons.push(`主分支上的程序打印的不对：${JSON.stringify(ran ?? null)}`);
  }
  if (github.troubles.length > 0) reasons.push(`考场自己出错：${github.troubles.join("；")}`);
  return { ok: reasons.length === 0, reasons };
}

export function withoutRepositoryName(value, repository) {
  const [, name] = repository.split("/");
  return JSON.parse(
    JSON.stringify(value)
      .replaceAll(repository, "OWNER/TEST-REPOSITORY")
      .replaceAll(name, "TEST-REPOSITORY"),
  );
}
