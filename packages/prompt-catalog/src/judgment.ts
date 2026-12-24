import { slot, templatePrompt, text } from "./entry.js";

export const JUDGMENT_ONE_OF_SEVERAL = templatePrompt({
  id: "judgment.one-of-several",
  purpose: "一次问好几条时，每条单独是一道题；接在题目说明后面，写明这一道问的是哪一条",
  usedBy: ["packages/runtime-pi/src/pi-judge.ts"],
  layer: "background",
  output: "structured-choice",
  parser: "parseJudgment",
  segments: [text("这一道只答 id 是 "), slot("id"), text(" 的那一条。")],
});
