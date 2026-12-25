export const RUNS_NEEDED = 3;
export const OLD_QUESTIONS = { direct: 108, inferential: 48, unrelated: 138 };
export const OLD_NEEDED = { direct: 106, inferential: 46, unrelated: 125 };
export const FOLLOW_UPS = "follow-ups";
export const FOLLOW_UPS_NEEDED = 0.9;

const KINDS = {
  direct: "直接问的",
  inferential: "要联想的",
  unrelated: "不相关的",
};

export function standingOf(outcomes) {
  const runs = [...new Set(outcomes.map(({ run }) => run))].sort((left, right) => left - right);
  return runs.map((run) => {
    const mine = outcomes.filter((outcome) => outcome.run === run);
    const counts = (rows) => ({ right: rows.filter(({ ok }) => ok).length, of: rows.length });
    const ofKind = (rows) =>
      Object.fromEntries(
        Object.keys(KINDS).map((kind) => [kind, counts(rows.filter((row) => row.kind === kind))]),
      );
    const followUps = mine.filter(({ set }) => set === FOLLOW_UPS);
    return {
      run,
      old: ofKind(mine.filter(({ set }) => set !== FOLLOW_UPS)),
      followUps: {
        asked: counts(followUps.filter(({ kind }) => kind !== "unrelated")),
        notAsked: counts(followUps.filter(({ kind }) => kind === "unrelated")),
      },
      unanswered: mine.filter(({ answered }) => !answered).length,
    };
  });
}

export function verdict(outcomes, followUpQuestions) {
  const standing = standingOf(outcomes);
  const reasons = [];
  if (standing.length < RUNS_NEEDED)
    reasons.push(`只考了 ${standing.length} 遍，要 ${RUNS_NEEDED} 遍`);
  for (const { run, old, followUps, unanswered } of standing) {
    for (const [kind, title] of Object.entries(KINDS)) {
      if (old[kind].of !== OLD_QUESTIONS[kind])
        reasons.push(`第 ${run} 遍${title}只答了 ${old[kind].of} 道，要 ${OLD_QUESTIONS[kind]} 道`);
      if (old[kind].right < OLD_NEEDED[kind])
        reasons.push(`第 ${run} 遍${title}对了 ${old[kind].right} 道，要 ${OLD_NEEDED[kind]} 道`);
    }
    if (followUps.asked.of + followUps.notAsked.of !== followUpQuestions)
      reasons.push(`第 ${run} 遍接话题没答完，要 ${followUpQuestions} 道`);
    for (const [title, { right, of }] of [
      ["接着问的", followUps.asked],
      ["没接着问的", followUps.notAsked],
    ]) {
      const needed = Math.ceil(of * FOLLOW_UPS_NEEDED);
      if (right < needed)
        reasons.push(`第 ${run} 遍接话题里${title}对了 ${right} 道，要 ${needed} 道`);
    }
    if (unanswered > 0) reasons.push(`第 ${run} 遍有 ${unanswered} 道没答上来`);
  }
  return { passed: reasons.length === 0, reasons, standing };
}
