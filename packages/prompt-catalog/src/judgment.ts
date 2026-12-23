import { fixedPrompt } from "./entry.js";

const USED_BY = ["packages/runtime-pi/src/pi-judge.ts"];
const LAYER = "background";
const OUTPUT = "structured-choice";

const CONFIDENCE =
  "confidence 填 0 到 100 的整数，表示你有多大把握这一项是对的：依据就写在材料里、也没有相反的线索，填 95 以上；大致清楚、还有一处要靠推测，填 70 到 89；要靠猜，填 70 以下。";
const REASON = "reason 先用一两句话对照题目里的条件逐条核对；";

export const JUDGMENT_ANSWER = fixedPrompt({
  id: "judgment.answer",
  purpose: "小模型做选择题时，接在题目说明后面，说明选哪一项、多有把握怎么填",
  usedBy: USED_BY,
  layer: LAYER,
  output: OUTPUT,
  parser: "parseJudgment",
  text: `choice 填你选的那一项；${CONFIDENCE}`,
});

export const JUDGMENT_ANSWER_REASON_FIRST = fixedPrompt({
  id: "judgment.answer-reason-first",
  purpose: "难一点的选择题：先写一两句理由再选，考试里比直接选更准",
  usedBy: USED_BY,
  layer: LAYER,
  output: OUTPUT,
  parser: "parseJudgment",
  text: `${REASON}choice 填你选的那一项；${CONFIDENCE}`,
});

export const JUDGMENT_ANSWER_EACH = fixedPrompt({
  id: "judgment.answer-each",
  purpose: "一次问好几条时，说明每条各答一次、答案怎么对上是哪一条",
  usedBy: USED_BY,
  layer: LAYER,
  output: OUTPUT,
  parser: "parseJudgmentOfEach",
  text: `answers 里每一条各答一次，id 照抄那一条的 id；choice 填你给这一条选的那一项；${CONFIDENCE}`,
});

export const JUDGMENT_ANSWER_EACH_REASON_FIRST = fixedPrompt({
  id: "judgment.answer-each-reason-first",
  purpose: "一次问好几条、又要先写理由再选时用",
  usedBy: USED_BY,
  layer: LAYER,
  output: OUTPUT,
  parser: "parseJudgmentOfEach",
  text: `answers 里每一条各答一次，id 照抄那一条的 id；${REASON}choice 填你给这一条选的那一项；${CONFIDENCE}`,
});
