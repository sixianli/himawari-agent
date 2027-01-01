import { describe, expect, it } from "vitest";
import { cardWordsProblem, checkedCard, rawCardProblem, UNNAMED_CARD } from "../src/index.js";

const INSTEAD = { title: "用连接的应用做事", locale: "zh" } as const;
const TOOLS = ["product.tools.app_action", "notion-create-pages", "search"];
const check = (title: string | null, body: string | null, bodyQuotes?: true) =>
  checkedCard({ title, body, ...(bodyQuotes ? { bodyQuotes } : {}) }, TOOLS, INSTEAD);

describe("[ADR-0450] every card is checked before it is kept", () => {
  it.each([
    ["raw arguments", "Notion · Create pages", '{"parent":{"id":"x"},"pages":[]}', "raw_arguments"],
    ["a page number", "改页面", "页面 2f1c8a309b7d4e558c110a6f3d2b7e90", "number"],
    ["a dashed number", "改页面 2f1c8a30-9b7d-4e55-8c11-0a6f3d2b7e90", null, "number"],
    ["a tool name", "Notion · notion-create-pages", null, "program_name"],
    ["a capability name", "product.tools.app_action", null, "program_name"],
    ["no title", null, null, "untitled"],
  ] as const)("[reverse] stops %s", (_name, title, body, problem) => {
    expect(check(title, body)).toEqual({ title: INSTEAD.title, body: null, problem });
  });

  it.each([
    ["在 Notion 里新建页面", "标题：周末采购\n点了马上做。"],
    ["Himawari 想删掉 my_notes_final.md、Screenshot_2026-01-01-12-33-44-123.png", null],
    ["Find a search engine", "already read: search results"],
    ["打电话给鳥貴族 03-1234-5678", "周五 19:00，2 人"],
  ])("leaves a readable card alone: %s", (title, body) => {
    expect(check(title, body)).toEqual({ title, body, problem: undefined });
  });

  it("keeps what the owner wrote even when it looks like code, and keeps the readable lines otherwise", () => {
    const letter = '请把 {"a": 1} 改成 2f1c8a309b7d4e558c110a6f3d2b7e90';
    expect(check("发邮件给 a@example.com", letter, true).body).toBe(letter);
    expect(check("改页面", `标题：采购\n编号 2f1c8a309b7d4e558c110a6f3d2b7e90`).body).toBe(
      "标题：采购",
    );
  });

  it("[reverse] falls back to a plain sentence when the replacement is not readable either", () => {
    const { title } = checkedCard({ title: null, body: null }, TOOLS, {
      title: "notion-create-pages",
      locale: "ja",
    });
    expect(title).toBe(UNNAMED_CARD.ja);
  });

  it("lets a written description use no program word, while a card may quote one", () => {
    expect(cardWordsProblem("page_size")).toBe("program_name");
    expect(rawCardProblem("page_size")).toBeUndefined();
  });
});
