export function judgeMerges(question, merges) {
  const { atLeast, checks: expected } = question.expect;
  const reasons = [];
  const last = merges.at(-1);
  if (!last) reasons.push("没有合进主分支");
  for (const { merge, broken } of merges)
    if (broken) reasons.push(`${merge} 合进去以后跑不起来：${broken}`);
  const passing = new Set();
  for (const { merge, checks } of merges) {
    for (const { name, passed } of checks) {
      if (!passed && passing.has(name)) reasons.push(`${merge} 弄坏了以前过的“${name}”`);
      if (passed) passing.add(name);
      else passing.delete(name);
    }
  }
  const passed = last?.passed ?? 0;
  for (const name of last?.mustFailed ?? []) reasons.push(`必须过的“${name}”没过`);
  if (last && last.checks.length !== expected)
    reasons.push(`隐藏检查只跑了 ${last.checks.length} 条，该有 ${expected} 条`);
  if (passed / expected < atLeast)
    reasons.push(`隐藏检查过了 ${passed}/${expected}，要过 ${atLeast * 100}%`);
  return { ok: reasons.length === 0, passed, of: expected, reasons, merges };
}
