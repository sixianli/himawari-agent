import { fixedPrompt, slot, templatePrompt, text } from "./entry.js";

const RECOVERY = "apps/agent-service/src/production-tool-recovery.ts";
const RUNTIME_TOOLS = "apps/agent-service/src/production-runtime-tools.ts";

export const TOOL_RECOVERY_WAIT_CREATE = fixedPrompt({
  id: "tools.recovery-wait-create",
  purpose:
    "recovery_wait_create 工具的描述：用户要的事卡在一个一时坏掉的工具上、又没有别的路时挂起来，等工具好了自己回来接着办",
  usedBy: [RECOVERY],
  layer: "tools",
  output: "free-text",
  text: "把用户要的一件事挂起来，等一时坏掉的工具恢复。只在这时用：这件事要靠某个工具去查或去读，这一轮你调用它失败了，看结果是一时的毛病（连不上、超时、对方服务出错、被限流），别的工具和别的路也都试过走不通。参数填错、网址本来就不存在、没有权限、用户拒绝过、差的是一样还没有的本事，都不算，不要挂。tool 填这一轮里失败的那个工具的名字；what 用一句话写用户要什么、已经做到哪；useless_after 填到什么时候再办就没用了，带时区偏移，例如 2026-12-31T23:59:00+09:00，按这件事本身定（明天早上要用的就填明天早上），看不出来的填三天后；owner_message 填用户要这件事的那条消息的编号。挂上以后系统隔一阵替你把失败的那一步再试一次，好了就带着用户的原话叫醒你接着办，过了时间就不再试。返回成功后告诉用户：卡在哪、系统会接着试、最晚等到什么时候；没成功就不说会接着试。",
});

export const TOOL_RECOVERY_WAIT_CANCEL = fixedPrompt({
  id: "tools.recovery-wait-cancel",
  purpose: "recovery_wait_cancel 工具的描述：不用再等坏掉的工具了",
  usedBy: [RECOVERY],
  layer: "tools",
  output: "free-text",
  text: "不再等一个坏掉的工具：用户说不要了，或者这件事已经用别的办法办成了。item 填【在等工具恢复的事】里的编号。",
});

export const TOOL_RESULT_RECOVERY_REJECTED = fixedPrompt({
  id: "tools.result.recovery-wait.rejected",
  purpose: "recovery_wait_create、recovery_wait_cancel 被拒绝时给模型的说明",
  usedBy: [RUNTIME_TOOLS],
  layer: "tools",
  output: "free-text",
  text: "没有做成：参数不对、编号不存在、时间已经过了、引用的消息不是用户发的，或者这一轮里那个工具没有失败过、失败的那一步不是只查只读的。按工具说明改好再试；没挂上就不要告诉用户会接着试，照实说卡在哪。",
});

export const RECOVERY_BOARD_HEADER = fixedPrompt({
  id: "tool-recovery.board.header",
  purpose: "主对话最后一条消息里、在等坏掉的工具恢复的事的开头",
  usedBy: [RECOVERY],
  layer: "last-user-message",
  output: "free-text",
  text: "【在等工具恢复的事】系统在替你隔一阵试一次，好了会叫醒你，不用你自己去试。已经用别的办法办成、或者用户不要了的，用 recovery_wait_cancel 去掉：",
});

export const RECOVERY_BOARD_LINE = templatePrompt({
  id: "tool-recovery.board.line",
  purpose: "在等工具恢复的事里的一行：编号、用户要什么、在等哪个工具、试过几次、最晚等到什么时候",
  usedBy: [RECOVERY],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("- "),
    slot("item"),
    text("：“"),
    slot("what"),
    text("”，在等："),
    slot("tool"),
    text("，已经再试过 "),
    slot("tries"),
    text(" 次，最晚等到 "),
    slot("until"),
  ],
});

export const RECOVERY_MORE = templatePrompt({
  id: "tool-recovery.more",
  purpose: "在等工具恢复的事太多、只列了一部分时，写明还有几条没列",
  usedBy: [RECOVERY],
  layer: "last-user-message",
  output: "free-text",
  segments: [text("（另有 "), slot("count"), text(" 条没列在这里）")],
});

export const TOOL_RECOVERED_EVENT = templatePrompt({
  id: "inbox.tool-recovered",
  purpose: "坏掉的工具恢复后送进主对话的正文：哪个工具好了、用户当时要什么、用户的原话、接着办",
  usedBy: [RECOVERY],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("之前坏掉的工具好了："),
    slot("tool"),
    text("。挂在它上面的这件事现在接着办：\n"),
    slot("what"),
    text("\n用户在 "),
    slot("saidAt"),
    text(" 的原话：\n"),
    slot("words"),
    text(
      "\n先看上面的对话，这件事已经办成、或者用户后来说不要了，就什么也不做，最后写一句为什么。还没办成的，从停下的地方接着做到底，做完用 user_notify 把结果告诉用户，先说这是用户什么时候要的那件事。又卡在一时坏掉的工具上、没有别的路，就再用 recovery_wait_create 挂上，不用再来说一遍。花钱、发给别人、删外面的东西照常先走批准。",
    ),
  ],
});

export const RECOVERY_PROBE_BRIEF = templatePrompt({
  id: "tool-recovery.probe",
  purpose: "程序替坏掉的工具再试一次时，隐藏对话里记下的说明；这一步由程序直接做，不问模型",
  usedBy: [RECOVERY],
  layer: "last-user-message",
  output: "free-text",
  segments: [text("程序再试一次失败过的那一步，看这个工具好了没有："), slot("tool")],
});
