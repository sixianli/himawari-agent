import { fixedPrompt, slot, templatePrompt, text } from "./entry.js";

export const ACCEPTANCE_BRIEF = templatePrompt({
  id: "acceptance.brief",
  purpose:
    "验收的人收到的第一条消息：要什么、怎样算做完、做出来的东西和验收规矩；不带做的过程，也不写验的是哪件活、哪一版",
  usedBy: ["apps/agent-service/src/production-acceptance.ts"],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text(
      "你来验收一件别人做好的东西。你没有参与做，也看不到做的过程，只按下面的“怎样算做完”一条一条验。\n\n【要什么】\n",
    ),
    slot("goal"),
    slot("words"),
    text("\n\n【怎样算做完】\n"),
    slot("requirements"),
    text("\n\n【做出来的东西】\n"),
    slot("made"),
    text(
      "\n\n【怎么验】\n每一条都自己动手试：真的运行、打开，照用户会做的步骤走一遍，再故意试一次容易出错的情况，只读代码、只看说明、只看别人写的“测试都过了”，都不算验过。\n每条记一次结果：met（过了）、unmet（没过）或 unchecked（没验到）。met 和 unmet 都要附这次你自己试出来的证据，没有证据不收；没条件试的记 unchecked，写清缺什么，不要猜。拿不准的不记 met。\n发现问题只记下来，写清怎么能再看到它，不动手改。\n全部记完，用一两句话写总的结论就结束。",
    ),
  ],
});

export const ACCEPTANCE_USER_WORDS = templatePrompt({
  id: "acceptance.user-words",
  purpose: "验收项目里的一件或整个项目时，附上用户的原话，由程序照抄，让验的人对着原话核",
  usedBy: ["apps/agent-service/src/production-acceptance.ts"],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("\n\n【用户的原话】由程序照抄，每句前面是说的时间，后说的算：\n"),
    slot("words"),
    text("\n上面“要什么”是别人对这些话的理解。两边对不上的，照原话算。"),
  ],
});

export const ACCEPTANCE_NOT_REPORTED = fixedPrompt({
  id: "acceptance.not-reported",
  purpose: "验收结束时还有要求没记结果，程序替它记成没验到时写的原因",
  usedBy: ["apps/agent-service/src/production-acceptance.ts"],
  layer: "last-user-message",
  output: "free-text",
  text: "验收结束了，这一条没有记结果。",
});
