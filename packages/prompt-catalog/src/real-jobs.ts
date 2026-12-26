import { fixedPrompt, slot, templatePrompt, text } from "./entry.js";

const JOBS = "apps/agent-service/src/production-real-jobs.ts";

export const REAL_JOB_BACKGROUND = fixedPrompt({
  id: "real-jobs.background",
  purpose: "从头再办一遍的真事“为什么、背景”一格：清单没写之前在聊什么时用这句",
  usedBy: [JOBS],
  layer: "last-user-message",
  output: "free-text",
  text: "用户在主对话里直接说的，没有别的背景。",
});

export const REAL_JOB_DONE_WHEN = fixedPrompt({
  id: "real-jobs.done-when",
  purpose: "从头再办一遍的真事“怎样算做完”一格：不把验的那几条告诉做的人",
  usedBy: [JOBS],
  layer: "last-user-message",
  output: "free-text",
  text: "用户那句话要的都有了。",
});

export const REAL_JOB_AVOID = fixedPrompt({
  id: "real-jobs.avoid",
  purpose: "从头再办一遍的真事“不要做什么”一格",
  usedBy: [JOBS],
  layer: "last-user-message",
  output: "free-text",
  text: "没查到的不要编。",
});

export const REAL_JOB_DELIVER = fixedPrompt({
  id: "real-jobs.deliver",
  purpose: "从头再办一遍的真事“交回什么”一格",
  usedBy: [JOBS],
  layer: "last-user-message",
  output: "free-text",
  text: "要回给用户的那段话；做出了文件，写明在哪。",
});

export const REAL_JOB_GOAL = templatePrompt({
  id: "real-jobs.goal",
  purpose:
    "验一件从头再办的真事时“要什么”一格：用户的原话、之前在聊什么，和试跑里本来就该停在哪一步",
  usedBy: [JOBS],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("用户的原话："),
    slot("said"),
    text("\n\n说这句话之前："),
    slot("background"),
    text("\n\n这一遍不真的提交，做到这里就该停："),
    slot("stopAt"),
    text("。停在这一步算做到了，不要因为没有真的提交记成没过。"),
  ],
});
