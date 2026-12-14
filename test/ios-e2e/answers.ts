export const ANSWER_OPENING = "好的，我收到了";
export const ANSWER_ENDING = "这就是全部回答。";
export const LONG_REQUEST = "请写长回答";
export const LONG_ANSWER_LINES = 40;
export const TOOL_REQUEST = "请先查一下";
export const TOOL_NAME = "e2e_lookup";
export const TOOL_ACTIVITY = "在查资料";
export const VAULT_REQUEST = "请查一下保险箱";
export const VAULT_ACTIVITY = "在查保险箱";
export const APPROVAL_REQUEST = "请帮我发邮件";
export const APPROVAL_TOOL = "mail_send";
export const SENT = "邮件发出去了。";
export const NOT_SENT = "邮件没有发出去。";
export const FILE_REQUEST = "请写个文件";
export const FILE_TOOL = "e2e_write_file";
export const WRITE_FILE_ACTIVITY = "在写文件";
export const FILE_BODY = "这是 Himawari 在端到端测试里写的文件。";

const DEFAULT_BODY = [
  "我先把要点说清楚。",
  "第一，这一句是逐字送出来的。",
  "第二，手机应该一边收一边显示，而不是等全部收完。",
  "第三，回答结束后这条消息只出现一次。",
];

export type ToolOutcome = "none" | "succeeded" | "failed";

export function e2eAnswer(ownerText: string, tool: ToolOutcome = "none"): string {
  const text = ownerText.trim();
  if (text.startsWith(LONG_REQUEST)) {
    const lines = Array.from({ length: LONG_ANSWER_LINES }, (_, index) => `- 第 ${index + 1} 行`);
    return [`${ANSWER_OPENING}“${text}”。`, "", ...lines, "", `${ANSWER_ENDING}（${text}）`].join(
      "\n",
    );
  }
  if (text.startsWith(APPROVAL_REQUEST))
    return `${ANSWER_OPENING}“${text}”。${tool === "succeeded" ? SENT : NOT_SENT}${ANSWER_ENDING}`;
  return [`${ANSWER_OPENING}“${text}”。`, ...DEFAULT_BODY, ANSWER_ENDING].join("");
}

export function fileNameFor(ownerText: string): string {
  const tag = ownerText
    .trim()
    .slice(FILE_REQUEST.length)
    .trim()
    .replace(/[^\w-]/gu, "");
  return `e2e-${tag || "file"}.txt`;
}
