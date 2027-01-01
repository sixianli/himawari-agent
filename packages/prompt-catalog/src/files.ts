import { fixedPrompt, slot, templatePrompt, text } from "./entry.js";

const USED_BY = ["apps/agent-service/src/production-chat-files.ts"];

export const ATTACHED_FILE_WHOLE = templatePrompt({
  id: "files.attached.whole",
  purpose: "用户发来的文件够小，全文直接放进消息，同时告诉模型它在电脑里的位置",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("这个文件完整放在你的电脑里："),
    slot("path"),
    slot("textCopy"),
    text("。全文如下：\n\n"),
    slot("text"),
  ],
});

export const ATTACHED_FILE_CARD = templatePrompt({
  id: "files.attached.card",
  purpose:
    "用户发来的文件太长，只给文件卡（位置、大小、行数、开头、标题目录），让模型按需去电脑里读",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("这个文件太长，没有整份放进这条消息；它完整放在你的电脑里："),
    slot("path"),
    slot("textCopy"),
    text("。大小 "),
    slot("size"),
    text("，共 "),
    slot("lines"),
    text(" 行（约 "),
    slot("tokens"),
    text(
      " token）。需要哪部分就用 read 按行号分段读（offset 是起始行号，limit 是读几行），或用 grep 搜关键词；用户要你看完或总结整份时，一段一段读到最后一行；下面只有开头和标题目录，其余内容没读到之前不要猜。\n\n文件开头：\n",
    ),
    slot("head"),
    text("\n\n标题目录（行号：标题）：\n"),
    slot("outline"),
  ],
});

export const ATTACHED_FILE_TEXT_COPY = templatePrompt({
  id: "files.attached.text-copy",
  purpose: "PDF、Office 或非 UTF-8 文本在电脑里转出的文字版位置",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  segments: [text("，转出的文字版在 "), slot("path"), text("（行号按文字版算）")],
});

export const ATTACHED_FILE_NO_HEADINGS = fixedPrompt({
  id: "files.attached.no-headings",
  purpose: "文件卡里文件没有 Markdown 标题时的说明",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  text: "（没有 Markdown 标题）",
});

export const ATTACHED_FILE_MORE_HEADINGS = templatePrompt({
  id: "files.attached.more-headings",
  purpose: "文件卡里标题目录放不下时说还有多少个",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  segments: [text("……还有 "), slot("count"), text(" 个标题没列出，可以用 grep 搜 ^# 找")],
});

export const ATTACHED_FILE_UNREADABLE = templatePrompt({
  id: "files.attached.unreadable",
  purpose: "文件放进了电脑但转不出文字，照实告诉模型",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("这个文件完整放在你的电脑里："),
    slot("path"),
    text("，大小 "),
    slot("size"),
    text("，但"),
    slot("reason"),
    text("，没有转出文字，所以这里没有它的内容。需要的话可以在电脑里用 bash 处理它。"),
  ],
});

export const ATTACHED_FILE_PICTURE = templatePrompt({
  id: "files.attached.picture",
  purpose: "放进电脑的文件是一张图片时，说明它在哪、怎么看",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("这张图片完整放在你的电脑里："),
    slot("path"),
    text("，大小 "),
    slot("size"),
    text("。要看它或放大其中一块，就用 read 打开。"),
  ],
});

export const ATTACHED_FILE_REASON_BINARY = fixedPrompt({
  id: "files.attached.reason.binary",
  purpose: "转不出文字的原因：不是文字文件",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  text: "它不是文字文件",
});

export const ATTACHED_FILE_REASON_OLD_OFFICE = fixedPrompt({
  id: "files.attached.reason.old-office",
  purpose: "转不出文字的原因：旧版 Office 格式",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  text: "它是旧版 Office 格式（.doc、.xls、.ppt），电脑里的工具读不了",
});

export const ATTACHED_FILE_REASON_NEEDS_PASSWORD = fixedPrompt({
  id: "files.attached.reason.needs-password",
  purpose: "转不出文字的原因：文件加了密码，要请用户在输入卡上填",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  text: "它加了密码。要读里面的内容，用 password_ask 请用户在卡上填一次，不要在对话里要密码",
});

export const ATTACHED_FILE_REASON_CONVERT_FAILED = templatePrompt({
  id: "files.attached.reason.convert-failed",
  purpose: "转不出文字的原因：转换工具出错",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  segments: [text("转文字时出错（"), slot("detail"), text("）")],
});

export const ATTACHED_FILE_NOT_PLACED = templatePrompt({
  id: "files.attached.not-placed",
  purpose: "文件收下了但电脑没准备好、没能放进去，照实告诉模型这一轮读不到",
  usedBy: USED_BY,
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("用户发来了这个文件（"),
    slot("size"),
    text("），但你的电脑现在没准备好（"),
    slot("reason"),
    text("），文件没能放进去，这一轮读不到它的内容。照实告诉用户，请用户稍后重新发送。"),
  ],
});

export const MAIL_FILE_NOT_PLACED = templatePrompt({
  id: "files.mail.not-placed",
  purpose: "Himawari 自己邮箱里一封信的附件没能放进电脑，照实告诉模型这次读不到、可以稍后再读",
  usedBy: ["apps/agent-service/src/own-mail-files.ts"],
  layer: "last-user-message",
  output: "free-text",
  segments: [
    text("这个附件（"),
    slot("size"),
    text("）收到了，但没能放进你的电脑（"),
    slot("reason"),
    text("），这次读不到它的内容。过一会儿再用 mail_read 读这封信就会重新放。"),
  ],
});
