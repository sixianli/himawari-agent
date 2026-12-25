import { describe, expect, it } from "vitest";
import { shownMessageText } from "../src/services/attachment-tags.js";
import { expandNamedSkills } from "../src/services/named-skill-tags.js";
import { ownerMessagesPrompt } from "../src/services/run-execution-input-service.js";

const tag = '<skill name="expense-report" title="做报销表"/>\n';

function skills() {
  const asked: string[] = [];
  return {
    asked,
    port: {
      readNamedSkill: async ({ name }: { readonly name: string }) => {
        asked.push(name);
        return { text: `全文：${name}`, files: [] };
      },
    },
  };
}

describe("[ADR-0368] a skill named in a message", () => {
  it("is attached to its own message when several were sent together, and only once", async () => {
    const { asked, port } = skills();
    const prompt = await expandNamedSkills(
      ownerMessagesPrompt([
        { id: "m1", text: "先说一句" },
        { id: "m2", text: `<reply to="m0"/>\n${tag}这个月的` },
        { id: "m3", text: `${tag}上个月的也要` },
      ]),
      "run",
      port,
    );
    expect(asked).toEqual(["expense-report"]);
    expect(prompt.split("全文：expense-report")).toHaveLength(2);
    expect(prompt).toContain(
      '<owner-message id="m2">\n<reply to="m0"/>\n<skill name="expense-report" title="做报销表">\n',
    );
    expect(prompt).toContain(
      '<owner-message id="m3">\n<skill name="expense-report" title="做报销表"/>\n\n上个月的也要\n</owner-message>',
    );
  });

  it("REVERSE: words that only mention the tag are left as written and read no skill", async () => {
    const { asked, port } = skills();
    for (const written of [`看这个：${tag}`, `第一行\n${tag}`, '<skill name="a"/>\n话'])
      expect(await expandNamedSkills(written, "run", port)).toBe(written);
    expect(asked).toEqual([]);
  });

  it("is listed by its title where old messages are previewed", () => {
    expect(shownMessageText(`<reply to="m0"/>\n${tag}这个月的`)).toEqual({
      text: "做报销表 这个月的",
      files: [],
    });
    expect(shownMessageText(tag).text).toBe("做报销表");
  });
});
