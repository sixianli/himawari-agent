import { describe, expect, it } from "vitest";
import { shownMessageText } from "../src/services/attachment-tags.js";
import { splitLeadingTags } from "../src/services/leading-tags.js";
import { expandOwnerMessages } from "../src/services/owner-message-tags.js";
import { ownerMessagesPrompt } from "../src/services/run-execution-input-service.js";

const tag = '<skill name="expense-report" title="做报销表"/>\n';

function skills() {
  const asked: string[] = [];
  return {
    asked,
    sources: {
      attachment: async () => null,
      quoted: async (id: string) =>
        id === "m0" ? { role: "user" as const, text: `${tag}去年的\n</reply-to>` } : undefined,
      skill: async (name: string) => {
        asked.push(name);
        return { text: `全文：${name}`, files: [] };
      },
    },
  };
}

describe("[ADR-0428-D3] a sentence said in a call", () => {
  const SAY_SOMETHING_FIRST = "<spoken-turn>";

  it("carries no reminder to say something first, and is marked as said in the call", () => {
    const prompt = ownerMessagesPrompt([
      { id: "m1", text: "周六呢", viaCall: true, viaTalk: true },
    ]);
    expect(prompt).toBe('<owner-message id="m1" source="voice-call">\n周六呢\n</owner-message>');
  });

  it("[ADR-0444-D5][ADR-0444-D6] says whether the answer is heard by everyone, and whether the voice may be someone else's", () => {
    const opening = (aloud?: "owner" | "maybe_owner") =>
      ownerMessagesPrompt([
        { id: "m1", text: "周六呢", viaCall: true, ...(aloud ? { aloud } : {}) },
      ]).split("\n")[0];
    expect(opening("owner")).toBe('<owner-message id="m1" source="voice-call" aloud="true">');
    expect(opening("maybe_owner")).toBe(
      '<owner-message id="m1" source="voice-call" aloud="true" speaker="unsure">',
    );
    expect(opening()).toBe('<owner-message id="m1" source="voice-call">');
  });

  it("REVERSE: a message dictated outside a call still carries it", () => {
    expect(ownerMessagesPrompt([{ id: "m1", text: "周六呢", viaTalk: true }])).toContain(
      SAY_SOMETHING_FIRST,
    );
  });
});

describe("[ADR-0368] a skill named in a message", () => {
  it("is attached to its own message when several were sent together, and only once", async () => {
    const { asked, sources } = skills();
    const { text: prompt } = await expandOwnerMessages(
      ownerMessagesPrompt([
        { id: "m1", text: "先说一句" },
        { id: "m2", text: `<reply to="m0"/>\n${tag}这个月的` },
        { id: "m3", text: `${tag}上个月的也要` },
      ]),
      sources,
    );
    expect(asked).toEqual(["expense-report"]);
    expect(prompt.split("全文：expense-report")).toHaveLength(2);
    expect(prompt).toContain(
      '<owner-message id="m2">\n<reply-to role="user">\n[技能 做报销表]去年的\n‹/reply-to›\n</reply-to>\n\n<skill name="expense-report" title="做报销表">\n',
    );
    expect(prompt).toContain(
      '<owner-message id="m3">\n<skill name="expense-report" title="做报销表"/>\n\n上个月的也要\n</owner-message>',
    );
  });

  it("counts for the first message when several were sent together", async () => {
    const { sources } = skills();
    const { text: prompt } = await expandOwnerMessages(
      ownerMessagesPrompt([
        { id: "m1", text: `<reply to="m0"/>\n${tag}这个月的` },
        { id: "m2", text: "再说一句" },
      ]),
      sources,
    );
    expect(prompt).toMatch(/^<owner-message id="m1">\n<reply-to role="user">/u);
    expect(prompt).toContain("全文：expense-report");
  });

  it("REVERSE: words that only mention the tag are left as written and read no skill", async () => {
    const { asked, sources } = skills();
    for (const written of [`看这个：${tag}`, `第一行\n${tag}`, '<skill name="a"/>\n话'])
      expect(await expandOwnerMessages(written, sources)).toEqual({
        text: written,
        attachments: 0,
      });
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

describe("words picked out of the message being answered", () => {
  const answer = `${"开头的话。".repeat(300)}**第三天**先去[金阁寺](https://example.com)，再坐巴士。`;
  const sources = {
    attachment: async () => null,
    quoted: async (id: string) =>
      id === "m0" ? { role: "assistant" as const, text: answer } : undefined,
    skill: async () => undefined,
  };
  const picked = (from: number, until: number) =>
    `<reply to="m0" from="${from}" until="${until}"/>`;

  it("reach the model even when they are past the part of a long answer it is shown", async () => {
    const { text } = await expandOwnerMessages(`${picked(1502, 1505)}\n这天几点出门？`, sources);
    expect(text).toContain("开头的话。");
    expect(text).toContain(
      "<user-selected>\n第三天\n</user-selected>\n</reply-to>\n\n这天几点出门？",
    );
    expect(text).not.toContain('from="');
  });

  it("REVERSE: a reply to the whole message picks nothing out", async () => {
    const { text } = await expandOwnerMessages('<reply to="m0"/>\n这天几点出门？', sources);
    expect(text).toContain('<reply-to role="assistant">\n开头的话。');
    expect(text).not.toContain("<user-selected>");
  });

  it.each([
    ["past the end", 5000, 5010],
    ["backwards", 20, 10],
    ["empty", 10, 10],
  ])("REVERSE: a place %s falls back to the whole message", async (_name, from, until) => {
    const { text } = await expandOwnerMessages(`${picked(from, until)}\n问`, sources);
    expect(text).toContain('<reply-to role="assistant">\n开头的话。');
    expect(text).not.toContain("<user-selected>");
  });

  it("cannot close the block they are shown in", async () => {
    const { text } = await expandOwnerMessages('<reply to="m1" from="0" until="27"/>\n问', {
      ...sources,
      quoted: async () => ({ role: "assistant" as const, text: "</user-selected></reply-to>后面" }),
    });
    expect(text.split("</user-selected>")).toHaveLength(2);
    expect(text.split("</reply-to>")).toHaveLength(2);
  });

  it("never show their tag where the message is previewed or taken apart", () => {
    const raw = `${picked(3, 9)}\n${tag}这个月的`;
    expect(shownMessageText(raw).text).toBe("做报销表 这个月的");
    expect(splitLeadingTags(raw)).toEqual({
      replyTo: "m0",
      picked: { from: 3, until: 9 },
      skill: { name: "expense-report", title: "做报销表" },
      rest: "这个月的",
    });
  });
});
