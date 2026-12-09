import { oneLine, QUESTION_REASON_LIMIT, QUESTION_TITLE_LIMIT, questionSha256 } from "./suites.mjs";

export function toolUseResultQuestion(file, question, trials) {
  const ok = trials.length > 0 && trials.every(({ passed }) => passed);
  const failed = trials.find(({ passed }) => !passed);
  const reason =
    trials.length === 0
      ? "花费到了上限，这一轮没跑到这题"
      : failed?.failures.join("；") || `没过（${failed?.outcome ?? "原因没记下"}）`;
  return {
    id: `${file}#${question.id}`,
    sha256: questionSha256(question),
    ok,
    ...(trials.length > 0
      ? { trials: trials.length, passes: trials.filter(({ passed }) => passed).length }
      : {}),
    title: oneLine(question.title || question.message, QUESTION_TITLE_LIMIT),
    ...(ok ? {} : { reason: oneLine(reason, QUESTION_REASON_LIMIT) }),
  };
}
