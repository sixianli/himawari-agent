import { describe, expect, it } from "vitest";
import { PROCESS_STEP_TOOLS, STEP_FIELD_TOOLS, stepFields } from "../src/index.js";

describe("[ADR-0385] names of the fields a step shows", () => {
  it("keeps own names only for tools that exist", () => {
    for (const tool of STEP_FIELD_TOOLS) expect(PROCESS_STEP_TOOLS).toContain(tool);
  });

  it("names only the fields that are there, puts the content first and marks what only the model needs", () => {
    const text = JSON.stringify({
      retrievedAt: "2026-12-21T02:53:00.000Z",
      provider: "exa",
      notice: "以下是第三方网页内容",
      url: "https://api.example.com/status/1",
      offset: 0,
      note: "接着读",
      markdown: JSON.stringify({ tweet: { text: "你好", likes: 12 } }),
    });
    const fields = stepFields({ toolName: "web_fetch", locale: "zh-CN", part: "output", text });
    expect(fields.filter(({ role }) => role !== "model").map(({ label }) => label)).toEqual([
      "内容",
      "正文",
      "喜欢",
      "网址",
      "用什么取的",
      "取回时间",
    ]);
    expect(fields.filter(({ role }) => role === "origin").map(({ key }) => key)).toEqual([
      "url",
      "provider",
      "retrievedAt",
    ]);
    expect(
      fields
        .filter(({ role }) => role === "model")
        .map(({ key }) => key)
        .sort(),
    ).toEqual(["note", "notice", "offset"]);
    expect(stepFields({ toolName: "bash", locale: "zh-CN", part: "output", text: "完成" })).toEqual(
      [],
    );
  });

  it("uses the tool's own name, the thread's language, and the title the app gave the field", () => {
    const text = JSON.stringify({ to: ["a@example.com"], note: "备注", number: 3 });
    const label = (toolName: string, locale: string, key: string) =>
      stepFields({ toolName, locale, part: "input", text }).find((field) => field.key === key)
        ?.label;
    expect(label("mail_send", "zh-CN", "to")).toBe("收件人");
    expect(label("mail_send", "ja", "to")).toBe("宛先");
    expect(label("web_search", "en", "to")).toBe("To");
    expect(label("mail_send", "zh-CN", "note")).toBe("备注");
    expect(
      stepFields({
        toolName: "app_action",
        locale: "zh-CN",
        part: "input",
        text,
        appTitles: { number: "Issue number", missing: "Missing" },
      }).filter(({ role }) => role !== "model"),
    ).toEqual([
      { key: "number", label: "Issue number", role: "content" },
      { key: "to", label: "到", role: "content" },
      { key: "note", label: "备注", role: "content" },
    ]);
  });
});
