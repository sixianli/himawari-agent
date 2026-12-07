import { describe, expect, it } from "vitest";
import { processStepIcon, processStepKind, processStepText } from "../src/process-step.js";

describe("[ICON-3] step text when the model gave none", () => {
  it.each([
    ["web_search", "zh-CN", "搜索网页"],
    ["web_search", "en", "Searching the web"],
    ["bash", "ja", "コマンド実行"],
    ["authorized_mail_send", "zh-CN", "执行已授权的操作"],
    ["restaurant_search", "en", "Using a tool"],
    ["web_search", "fr", "搜索网页"],
  ])("names %s in %s", (tool, locale, text) => {
    expect(processStepText(tool, locale)).toBe(text);
  });

  it("does not treat object built-ins as tool names", () => {
    expect(processStepKind("constructor")).toBe("other");
    expect(processStepKind("toString")).toBe("other");
  });
});

describe("[ICON-4] a file step names the file and every tool kind has its own icon", () => {
  it.each([
    ["write", "zh-CN", "reports/广西 7 日行程.pdf", "写 广西 7 日行程.pdf"],
    ["edit", "en", "/tmp/brief.html", "Editing brief.html"],
    ["read", "ja", "notes.md", "notes.md を読む"],
    ["web_search", "zh-CN", "notes.md", "搜索网页"],
    ["write", "zh-CN", "", "写入文件"],
  ])("names %s in %s for %s", (tool, locale, path, text) => {
    expect(processStepText(tool, locale, path)).toBe(text);
  });

  it("never falls back to the puzzle icon", () => {
    expect(processStepIcon("write")).toBe("file-pencil");
    expect(processStepIcon("web_search")).toBe("world-search");
    expect(processStepIcon("restaurant_search")).toBe("point");
    for (const tool of ["write", "read", "bash", "recall", "authorized_x", "unknown"])
      expect(processStepIcon(tool)).not.toBe("puzzle");
  });
});
