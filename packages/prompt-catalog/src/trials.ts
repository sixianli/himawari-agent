import { fixedPrompt, slot, templatePrompt, text } from "./entry.js";

export const TRIAL_NOTICE = fixedPrompt({
  id: "trials.notice",
  purpose: "试跑的任务说明后面加的一段：没有人会回答，后果动作只记下，工作区是副本",
  usedBy: ["apps/agent-service/src/production-trials.ts"],
  layer: "last-user-message",
  output: "free-text",
  text: "【这是一次试跑】没有人在旁边看，也没有人能回答你的问题。拿不准的地方按最合理的理解做下去，交回时写明你选了什么、为什么。查资料、读文件、在工作区里写文件和跑命令都真做，不过工作区是给你的一份副本，试完就丢，改不到用户的真文件。发消息、花钱、改外部账号、改用户的数据和设置，这些都不会真做：系统只记下你打算做什么，然后告诉你已经记下。做完用 subthread_return 交回。",
});

export const TRIAL_ACTION_RECORDED = templatePrompt({
  id: "trials.action.recorded",
  purpose: "试跑里要做有后果的事时，工具返回给模型的说明",
  usedBy: ["apps/agent-service/src/production-trials.ts"],
  layer: "tool-result",
  output: "free-text",
  segments: [
    text("这一步没有真的做，因为这是一次试跑。已经记下你打算做的事："),
    slot("detail"),
    text(
      "。接着往下做时就当它已经做成，不用重试，也不要换别的办法去做成它；交回时写明这一步只是打算做。",
    ),
  ],
});
