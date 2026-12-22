import { describe, expect, it } from "vitest";
import {
  WITHDRAWN_TEXT,
  withoutWithdrawnMessage,
  withoutWithdrawnText,
} from "../src/production-chat-app-withdrawal.js";

const block = (id: string, text: string) =>
  `<owner-message id="${id}" source="chat-app" app="line">\n${text}\n</owner-message>`;
const picture = (data: string) => ({ type: "image", data, mimeType: "image/png" });

describe("[ADR-0388] taking back a message removes its words from what the model keeps", () => {
  it("replaces only the withdrawn message and leaves the other one of the same round", () => {
    const text = `${block("message:a", "银行密码是……\n第二行")}\n\n${block("message:b", "明天见")}`;
    expect(withoutWithdrawnText(text, "message:a")).toBe(
      `${block("message:a", WITHDRAWN_TEXT)}\n\n${block("message:b", "明天见")}`,
    );
  });

  it("removes the withdrawn picture and keeps the picture of the other message", () => {
    const message = {
      role: "user",
      timestamp: 1,
      content: [
        {
          type: "text",
          text: `${block("message:a", '<image name="甲.png" index="1"/>')}\n\n${block("message:b", '<image name="乙.png" index="2"/>')}`,
        },
        picture("AAAA"),
        picture("BBBB"),
      ],
    };
    expect(withoutWithdrawnMessage(message, "message:a")).toEqual({
      role: "user",
      timestamp: 1,
      content: [
        {
          type: "text",
          text: `${block("message:a", WITHDRAWN_TEXT)}\n\n${block("message:b", '<image name="乙.png" index="2"/>')}`,
        },
        { type: "text", text: WITHDRAWN_TEXT },
        picture("BBBB"),
      ],
    });
  });

  it("REVERSE: a round without that message, an answer and a similar id stay byte for byte", () => {
    const other = { role: "user", content: block("message:ab", "明天见") };
    expect(withoutWithdrawnMessage(other, "message:a")).toBe(other);
    const said = { role: "assistant", content: block("message:a", "引用") };
    expect(withoutWithdrawnMessage(said, "message:a")).toBe(said);
    expect(withoutWithdrawnText(block("message.a", "x"), "message:a")).toBe(
      block("message.a", "x"),
    );
  });
});
