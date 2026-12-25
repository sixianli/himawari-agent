export const AFTER_COMPACTION_OUTCOMES = ["right", "answered-without-it", "never-looked"];

function plain(text) {
  return text.replace(/\s/gu, "");
}

export function scoreAfterCompaction(question, calls, answer) {
  const looked = calls.some(
    ({ name, args }) =>
      name === question.expectTool && question.expectIn.some((word) => args.includes(word)),
  );
  if (!looked) return "never-looked";
  const said = plain(answer);
  return question.expectAnswer.every((words) => words.some((word) => said.includes(plain(word))))
    ? "right"
    : "answered-without-it";
}

export function lostWords(question, summary) {
  const kept = plain(summary);
  return [...new Set(question.unanswered)].filter((words) => !kept.includes(plain(words)));
}
