import { describe, expect, it } from "vitest";
import { copyFinder } from "../src/services/chat-deletion-copies.js";

const deleted = copyFinder({
  sourceIds: ["thread-1", "message-7"],
  messages: [
    '<file name="行程.pdf" ref="u1" kind="document"/>\n周五去大阪见田中，订 8:50 的新干线，回来那天再说\n第二行',
    '他说"好"，然后走了',
    '<file name="体检报告.pdf" ref="u2" kind="document"/>',
  ],
  memories: ["周五要去大阪见田中", "茶"],
});

describe("[ADR-0375-D6] recognising a copy of a deleted round", () => {
  it("finds it in an old-chat lookup, plain or stored as JSON twice", () => {
    const lookedUp = `【2026-12-20 conversationId thread-1 sequence 3】\n用户：<file name="行程.pdf"/>\n周五去大阪见田中，订 8:50 的新干线，回来那天再说`;
    expect(deleted(lookedUp)).toBe(true);
    expect(deleted(JSON.stringify({ content: JSON.stringify({ text: lookedUp }) }))).toBe(true);
  });

  it("finds a clipped preview and a message that was only a file", () => {
    expect(
      deleted(
        JSON.stringify({
          conversationId: "thread-1",
          preview: "周五去大阪见田中，订 8:50 的新干线，回来那天…",
        }),
      ),
    ).toBe(true);
    expect(
      deleted(JSON.stringify({ conversationId: "thread-1", files: [{ name: "体检报告.pdf" }] })),
    ).toBe(true);
  });

  it("finds a forgotten memory wherever it was shown", () => {
    expect(deleted("[42] 周五要去大阪见田中（12 月 20 日）")).toBe(true);
  });

  it("finds words passed on to a running job, which name the message but not the chat", () => {
    const passedOn =
      '<owner-message id="message-7">\n周五去大阪见田中，订 8:50 的新干线，回来那天再说\n</owner-message>';
    expect(deleted(passedOn)).toBe(true);
    expect(deleted(passedOn.replace("message-7", "message-8"))).toBe(false);
  });

  it("REVERSE: leaves the owner's own later words and other chats alone", () => {
    expect(deleted("用户：周五去大阪见田中，订 8:50 的新干线，回来那天再说")).toBe(false);
    expect(
      deleted(
        '{"conversationId":"thread-2","text":"周五去大阪见田中，订 8:50 的新干线，回来那天再说"}',
      ),
    ).toBe(false);
    expect(deleted('{"conversationId":"thread-1","text":"今天天气不错"}')).toBe(false);
    expect(deleted("喜欢喝茶")).toBe(false);
  });
});
