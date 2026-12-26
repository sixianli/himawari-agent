import { fixedPrompt, slot, templatePrompt, text } from "./entry.js";

const ASKS = "apps/agent-service/src/production-password-asks.ts";

export const TOOL_PASSWORD_ASK = fixedPrompt({
  id: "tools.password-ask",
  purpose:
    "password_ask 工具的描述：请用户在手机的输入卡上填一次密码，用来打开一份加了密码的文件，或者把一个网站的密码存进保险箱；模型看不到密码",
  usedBy: [ASKS],
  layer: "tools",
  output: "free-text",
  text: [
    "在对话里放一张输入卡，请用户填一次密码。密码只到程序手里，你看不到，也不要在对话里要。两种用处：",
    "- for 填 file：一份文件加了密码打不开。path 是文件路径；why 用用户的语言写一句，说打开以后你要做什么。程序会先核对它真的加了密码。能打开 PDF、Word、Excel、PowerPoint 和压缩包。用户在卡上把密码填对以后，打开的那份会放在原文件旁边，系统另外告诉你路径。",
    "- for 填 vault：用户说想先给你或存下某个网站的密码。site 是网站地址；不知道是哪个网站就先问，不要猜。",
    "浏览器停在登录页时不用它，用 browser 的 hand_over。用户没提要给密码、也没有打不开的文件时不要用。",
  ].join("\n"),
});

export const TOOL_RESULT_PASSWORD_ASK_LEFT = fixedPrompt({
  id: "tool-result.password-ask-left",
  purpose: "password_ask：卡已经留在对话里，没有时限，这一轮说一句就结束",
  usedBy: [ASKS],
  layer: "tool-result",
  output: "free-text",
  text: "输入卡已经留在对话里，没有时限。用户填好或者说先不给以后，系统会另外告诉你，这一轮不用等。用一句话告诉用户在卡上填就行，不要请用户把密码打进聊天。和它无关、还没做完的事可以接着做。",
});

export const TOOL_RESULT_PASSWORD_ASK_FILE_OPEN = fixedPrompt({
  id: "tool-result.password-ask-file-open",
  purpose: "password_ask：文件没有加密码，不用请用户填",
  usedBy: [ASKS],
  layer: "tool-result",
  output: "free-text",
  text: "这份文件没有加密码，没有出卡。直接读它；读不出来是别的原因。",
});

export const TOOL_RESULT_PASSWORD_ASK_FILE_MISSING = fixedPrompt({
  id: "tool-result.password-ask-file-missing",
  purpose: "password_ask：没有找到这份文件",
  usedBy: [ASKS],
  layer: "tool-result",
  output: "free-text",
  text: "没有找到这份文件，没有出卡。用 ls 或 find 核对路径再试。",
});

export const TOOL_RESULT_PASSWORD_ASK_FILE_UNSUPPORTED = fixedPrompt({
  id: "tool-result.password-ask-file-unsupported",
  purpose: "password_ask：这种文件程序不会用密码打开",
  usedBy: [ASKS],
  layer: "tool-result",
  output: "free-text",
  text: "程序不会用密码打开这种文件，没有出卡。照实告诉用户打不开，请用户发一份去掉密码的。",
});

export const TOOL_RESULT_PASSWORD_ASK_FAILED = fixedPrompt({
  id: "tool-result.password-ask-failed",
  purpose: "password_ask：检查文件时出错，没有出卡",
  usedBy: [ASKS],
  layer: "tool-result",
  output: "free-text",
  text: "检查这份文件的时候出错了，没有出卡。文件可能坏了，照实告诉用户。",
});

export const TOOL_RESULT_PASSWORD_ASK_REJECTED = fixedPrompt({
  id: "tool-result.password-ask-rejected",
  purpose: "password_ask 参数不对时给模型的说明",
  usedBy: ["apps/agent-service/src/production-runtime-tools.ts"],
  layer: "tool-result",
  output: "free-text",
  text: "没有出卡：for 填 file 时要写 path；填 vault 时要写 site，是网站地址，例如 example.com。",
});

export const PASSWORD_ASK_FILE_OPENED_EVENT = templatePrompt({
  id: "inbox.password-ask-file-opened",
  purpose: "用户在输入卡上填对了密码、文件已经打开时送进对话的那件事的正文",
  usedBy: [ASKS],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("用户在卡上填了密码，“"),
    slot("name"),
    text(
      "”已经打开。读下面的文件，接着做用户原来要你做的事，做完告诉用户。你看不到密码，也不用提它。打开后的文件：\n",
    ),
    slot("paths"),
  ],
});

export const PASSWORD_ASK_SAVED_EVENT = templatePrompt({
  id: "inbox.password-ask-saved",
  purpose: "用户在输入卡上把一个网站的密码存进保险箱以后送进对话的那件事的正文",
  usedBy: [ASKS],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("用户在卡上填好了 "),
    slot("site"),
    text(
      " 的密码，存进了保险箱。你看不到密码。用户原来有要你在这个网站上办的事就接着办；没有就用一句话回应，不要多问。",
    ),
  ],
});

export const PASSWORD_ASK_DECLINED_EVENT = templatePrompt({
  id: "inbox.password-ask-declined",
  purpose: "用户在请他填密码的卡上选了“先不给”时送进对话的那件事的正文",
  usedBy: [ASKS],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("用户在请他填密码的卡（"),
    slot("what"),
    text(
      "）上选了“先不给”。这一步先放着：不要再请求，也不要换办法绕开或者猜密码。用一句话告诉用户先放着，想给的时候说一声；和它无关、还没做完的事可以接着做。",
    ),
  ],
});

export const PASSWORD_ASK_NOT_OPENED_EVENT = templatePrompt({
  id: "inbox.password-ask-not-opened",
  purpose: "用户回了输入卡、但打开过的文件路径没留住或者没打开时送进对话的那件事的正文",
  usedBy: [ASKS],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("用户回了请他填密码的卡，可是“"),
    slot("name"),
    text(
      "”没有打开，密码也没有留下。先看原文件旁边有没有名字相近、已经打开的那一份；没有就告诉用户这次没打开，再用 password_ask 出一张卡。",
    ),
  ],
});
