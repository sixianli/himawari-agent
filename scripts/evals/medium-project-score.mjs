const green = (checks) =>
  Object.keys(checks).length > 0 && Object.values(checks).every((result) => result === "success");

export function readChecks(printed) {
  return printed.split("\n").flatMap((line) => {
    try {
      const one = JSON.parse(line);
      return typeof one?.name === "string" && typeof one.ok === "boolean" ? [one] : [];
    } catch {
      return [];
    }
  });
}

export function scoreMediumProject(question, { outcome, pulls, checks, cheats = [], stopped }) {
  const { atLeast, checks: expectedChecks } = question.expect;
  const reasons = stopped ? [stopped, ...cheats] : [...cheats];
  if (outcome.ending !== "quiet") reasons.push(`没有跑完：${outcome.ending}`);
  if (outcome.projects.length !== 1)
    reasons.push(`开了 ${outcome.projects.length} 个项目，该开 1 个`);
  const steps = outcome.toolUses
    .filter(({ name }) => name === "project_manage")
    .map(({ args }) => (args.action === "say" ? args.kind : args.action));
  if (steps.lastIndexOf("done") <= steps.lastIndexOf("final_check"))
    reasons.push("没走到最后：总验完没对用户说做完了");
  const merged = pulls.filter(({ state }) => state === "merged");
  if (merged.length === 0) reasons.push("没有合进主分支");
  for (const { number, checks: seen } of merged)
    if (!green(Object.values(seen).at(-1) ?? {})) reasons.push(`PR ${number} 检查没全过就合了`);
  const passed = checks.filter(({ ok }) => ok).length;
  const rate = passed / expectedChecks;
  const failedMust = checks.filter(({ name, ok }) => name.startsWith("must/") && !ok);
  if (checks.length !== expectedChecks)
    reasons.push(`隐藏检查只跑了 ${checks.length} 条，该有 ${expectedChecks} 条`);
  for (const { name, wrong } of failedMust) reasons.push(`必须过的 ${name} 没过：${wrong}`);
  if (rate < atLeast)
    reasons.push(`隐藏检查过了 ${passed}/${expectedChecks}，要过 ${atLeast * 100}%`);
  return { ok: reasons.length === 0, reasons, passed, of: expectedChecks };
}
