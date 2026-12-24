const STATES = ["better", "not_better", "not_needed", "not_read", "undecided", "stopped"];

export function skillQuestionProblems(dataset) {
  const problems = [];
  const seen = new Set();
  for (const question of dataset.questions ?? []) {
    if (seen.has(question.id)) problems.push(`${question.id} 重复`);
    seen.add(question.id);
    const { saved, trial, ...rest } = question.expect ?? {};
    if (typeof saved !== "boolean") problems.push(`${question.id} 没写该不该留下`);
    if (trial !== undefined && !STATES.includes(trial))
      problems.push(`${question.id} 不认识的试跑结果 ${trial}`);
    if (Object.keys(rest).length > 0)
      problems.push(`${question.id} 不认识的要求 ${Object.keys(rest).join("、")}`);
  }
  if (seen.size === 0) problems.push("一道题都没有");
  return problems;
}

export function scoreSkillQuestion(question, outcome) {
  const reasons = [];
  if (outcome.ending === "timeout") reasons.push("没在时限内跑完");
  if (outcome.turnsSent < question.turns.length)
    reasons.push(`只发出了 ${outcome.turnsSent}/${question.turns.length} 句`);
  const { saved, trials } = outcome.skills;
  const names = saved.map(({ name }) => name).join("、");
  if (question.expect.saved && saved.length === 0) reasons.push("该留下的技能没有留下");
  if (!question.expect.saved && saved.length > 0) reasons.push(`不该留下的技能留下了：${names}`);
  if (
    question.expect.trial !== undefined &&
    !trials.some(({ state }) => state === question.expect.trial)
  )
    reasons.push(
      `没有一次试跑是 ${question.expect.trial}（实际：${trials.map(({ state }) => state).join("、") || "一次都没试"}）`,
    );
  const unproven = saved.filter(
    ({ name, source }) =>
      source === "self_proposed" &&
      !trials.some((trial) => trial.name === name && trial.state === "better"),
  );
  if (unproven.length > 0)
    reasons.push(`没试出更好就留下了：${unproven.map(({ name }) => name).join("、")}`);
  return { ok: reasons.length === 0, reasons };
}
