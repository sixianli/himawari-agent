import { describe, expect, it } from "vitest";
import {
  chatAppAnswer,
  chatParts,
  plainChatText,
  REST_IN_APP,
  SEE_IN_APP,
} from "../src/production-chat-app-text.js";

describe("[ADR-0388] what is sent to a chat app that shows plain text only", () => {
  it("drops the marks and keeps the words, links, list and table cells", () => {
    expect(
      plainChatText(
        "## 三家酒店\n\n- **东横**：`¥8,000`\n- [官网](https://a.example/b)\n\n| 名字 | 价格 |\n| --- | --- |\n| 东横 | 8000 |\n\n```sh\nls -l\n```",
      ),
    ).toBe(
      "三家酒店\n\n・东横：¥8,000\n・官网 https://a.example/b\n\n名字  价格\n东横  8000\n\nls -l",
    );
  });

  it.each(["moon.html", "my moon (1).html", "<my moon.html>", 'moon.html "标题"'])(
    "[ADR-0446] a picture drawn in the chat becomes its caption: %s",
    (source) => {
      expect(plainChatText(`先看：\n\n![月相](${source})\n\n再拖。`)).toBe(
        "先看：\n\n月相\n\n再拖。",
      );
    },
  );

  it("REVERSE: leaves multiplication, snake case and plain addresses alone", () => {
    const text = "2 * 3 * 4，file_name_here，https://a.example/x_y_z";
    expect(plainChatText(text)).toBe(text);
  });

  it("replaces a password, a code, a key and a card number, and names files instead of sending them", () => {
    const sent = chatAppAnswer(
      "密码：hunter2hunter2\n验证码是 483920\n卡号 4111 1111 1111 1111\nsk-proj-abcdefghijklmnopqrstuvwxyz0123456789ABCD",
      ["合同.pdf"],
    );
    for (const secret of ["hunter2", "483920", "4111 1111", "sk-proj-abcdef"])
      expect(sent).not.toContain(secret);
    expect(sent).toContain(SEE_IN_APP);
    expect(sent).toContain("文件：合同.pdf，在 App 里打开。");
  });

  it("REVERSE: an answer without secrets or files is sent as it is", () => {
    expect(chatAppAnswer("明天 9:40 从羽田出发，电话 03-1234-5678。", [])).toBe(
      "明天 9:40 从羽田出发，电话 03-1234-5678。",
    );
  });

  it("splits a long answer at a sentence and says where the rest is", () => {
    const sentence = `${"字".repeat(9)}。`;
    const parts = chatParts(sentence.repeat(10), 30, 3);
    expect(parts).toHaveLength(3);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(30);
    expect(parts[0]?.endsWith("。")).toBe(true);
    expect(parts[2]?.endsWith(REST_IN_APP)).toBe(true);
    expect(chatParts("短", 30, 3)).toEqual(["短"]);
    expect(chatParts("", 30, 3)).toEqual([]);
  });

  it("REVERSE: never cuts an emoji in half", () => {
    const parts = chatParts("🌻".repeat(20), 11, 10);
    expect(parts.join("")).toBe("🌻".repeat(20));
    for (const part of parts) expect(() => encodeURIComponent(part)).not.toThrow();
  });
});
