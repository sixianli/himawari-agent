import {
  TOOL_GUIDELINE_REMEMBERING,
  TOOL_GUIDELINE_REMINDING,
  TOOL_MEMORY_SAVE,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { reminderToolDescriptors } from "../src/production-reminder-writer.js";
import { HIMAWARI_IDENTITY } from "../src/production-run-policy.js";

describe("HIMAWARI_IDENTITY memory and reminder claims", () => {
  it("does not promise that memory is saved automatically, and claims a save only after the tool succeeded", () => {
    expect(HIMAWARI_IDENTITY).not.toContain("自动记进长期记忆");
    expect(HIMAWARI_IDENTITY).not.toContain("系统会在本轮回答后尝试整理");
    expect(TOOL_GUIDELINE_REMEMBERING.text).toContain("用 memory_create 存进长期记忆");
    expect(HIMAWARI_IDENTITY).toContain("工具返回成功之前，不要说“已经记住了”");
  });

  it("saves a standing rule before answering, because an answer that already says 记下了 can end the turn unsaved", () => {
    expect(TOOL_MEMORY_SAVE.text).toContain("只有存规矩反过来，先调用、存好了再回答");
    expect(TOOL_MEMORY_SAVE.text).toContain("没返回成功就不说“记下了”");
    expect(TOOL_MEMORY_SAVE.text).not.toContain("说了“记下了”，就要在同一条回复里真的调用");
  });

  it("does not deny the reminder tools that production gives the model", () => {
    const toolNames = reminderToolDescriptors().map(({ name }) => name);
    expect(toolNames).toContain("reminder_create");
    expect(HIMAWARI_IDENTITY).not.toMatch(/没有[^。；\n]*提醒[^。；\n]*工具/u);
    expect(TOOL_GUIDELINE_REMINDING.text).toContain("reminder_create");
  });

  it("tells the model not to claim a reminder was set unless the tool succeeded", () => {
    expect(HIMAWARI_IDENTITY).toContain("不要说“已设好提醒”");
    expect(HIMAWARI_IDENTITY).toContain("把事项写进文件不算设了提醒");
  });

  it("defers to the tool's own failure note instead of one fixed fallback", () => {
    const failure = TOOL_GUIDELINE_REMINDING.text.slice(
      TOOL_GUIDELINE_REMINDING.text.indexOf("失败时"),
    );
    const failureSentence = failure.slice(0, failure.indexOf("。") + 1);
    expect(failureSentence).toContain("按工具返回的说明");
    expect(failureSentence).not.toContain("提醒页");
    expect(HIMAWARI_IDENTITY).toContain("这一轮用不了设提醒的工具时");
  });
});
