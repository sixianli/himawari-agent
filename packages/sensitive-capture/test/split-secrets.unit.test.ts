import { describe, expect, it } from "vitest";
import {
  type EgressRedactionSighting,
  mayAnswerPasswordLabel,
  placeholderTable,
  redactFields,
  redactForEgress,
  SecretConversation,
  type SecretSpeaker,
  secretShapedTokens,
} from "../src/index.js";

const tag = (kind: string, value: string) => {
  let hash = 0;
  for (const character of `${kind}\u0000${value}`)
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
  let out = "";
  for (let index = 0; index < 8; index += 1) {
    out += String.fromCharCode(97 + (hash % 26));
    hash = Math.floor(hash / 26) + index * 7;
  }
  return out;
};

const PASSWORD = "hunter2abc9";
const API_KEY = ["abcd1234", "efgh5678", "ijkl"].join("");
const HIDDEN = "[密码]";

const inPrompt = (data: unknown) => {
  const text = redactForEgress(`固定的说明\n${JSON.stringify(data)}\n现在是 12 月 24 日`).text;
  const line = text.split("\n")[1] ?? "";
  return { text, data: JSON.parse(line) as unknown };
};

describe("JSON inside a prompt keeps its structure", () => {
  it.each([
    [
      "a password that ends a list item",
      { ownerWords: [`密码：${PASSWORD}`, "后来的话"] },
      { ownerWords: [`密码：${HIDDEN}`, "后来的话"] },
    ],
    [
      "a password before an escaped line break",
      { parameters: { text: `密码：${PASSWORD}\n第二行` } },
      { parameters: { text: `密码：${HIDDEN}\n第二行` } },
    ],
    ["a key that ends a field", { t: `api_key: ${API_KEY}`, u: "x" }, { t: "[密钥]", u: "x" }],
    [
      "a password written with a quote and a backslash",
      { t: '密码：a"b\\c9', u: "x" },
      { t: `密码：${HIDDEN}`, u: "x" },
    ],
  ])("masks %s and nothing around it", (_name, data, expected) => {
    expect(inPrompt(data).data).toEqual(expected);
  });

  it("keeps the bytes of everything it does not mask", () => {
    const pretty = JSON.stringify(
      { a: "\u00e9", list: ["密码规则", `密码：${PASSWORD}`] },
      null,
      2,
    );
    expect(redactForEgress(pretty).text).toBe(pretty.replace(PASSWORD, HIDDEN));
    const clean = '说明 {"a": "\\u5bc6\\u7801", "n": 1.50}';
    expect(redactForEgress(clean).text).toBe(clean);
  });

  it("masks a value whose label is written with unicode escapes", () => {
    const escaped = `{"text": "\\u5bc6\\u7801\\uff1a${PASSWORD}"}`;
    expect(redactForEgress(escaped).text).not.toContain(PASSWORD);
  });

  it("masks JSON nested inside a JSON string", () => {
    const nested = JSON.stringify({ body: JSON.stringify({ note: [`密码：${PASSWORD}`, "完"] }) });
    const outer = JSON.parse(redactForEgress(nested).text) as { body: string };
    expect(JSON.parse(outer.body)).toEqual({ note: [`密码：${HIDDEN}`, "完"] });
  });

  it("still finds a code whose label is in the field before it, as text or as a number", () => {
    expect(inPrompt({ label: "验证码", value: "482913" }).data).toEqual({
      label: "验证码",
      value: "[验证码]",
    });
    expect(inPrompt({ 验证码: 482913, room: 7 }).data).toEqual({ 验证码: "[验证码]", room: 7 });
  });

  it("gives the restoring table the password itself, so the same one is known elsewhere", () => {
    const prompt = `说明\n${JSON.stringify({ words: [`密码：${PASSWORD}`], again: `${PASSWORD} 对吗` })}`;
    expect([...placeholderTable(prompt, tag).values()]).toEqual([PASSWORD]);
    expect(redactForEgress(prompt, { tag, known: new Map() }).text).not.toContain(PASSWORD);
  });
});

describe("a label in one field and its value in another", () => {
  it.each([
    ["two list items", ["密码：", PASSWORD]],
    ["a word without digits", ["密码：", "sunflower"]],
    ["a word after a verb and a colon", ["密码是：", "sunflower"]],
    ["two messages", [{ text: "密码：" }, { text: PASSWORD }]],
    [
      "messages with ids between",
      [
        { id: "m-1", text: "密码：" },
        { id: "m-2", text: PASSWORD },
      ],
    ],
    [
      "an answer between",
      [
        { role: "owner", text: "wifi 密码是" },
        { role: "agent", text: "好，发我" },
        { role: "owner", text: PASSWORD },
      ],
    ],
    ["label and value", { label: "Wi-Fi 密码", value: PASSWORD }],
    ["value before label", { value: PASSWORD, label: "密码：" }],
    ["the field name", { password: PASSWORD, user: "andy" }],
    ["a longer field name", { wifi_password: PASSWORD }],
    ["a Chinese field name", { 密码: "sunflower" }],
    ["a phrase under a password field", { password: "correct horse battery" }],
  ])("hides the value with %s", (_name, data) => {
    const secret = JSON.stringify(data).match(/hunter2abc9|sunflower|correct horse battery/u)?.[0];
    expect(secret).toBeDefined();
    const shown = inPrompt(data);
    expect(shown.text).not.toContain(secret);
    expect(shown.text).toContain(HIDDEN);
    expect(JSON.stringify(redactFields(data).value)).not.toContain(secret);
  });

  it("hides a key held by a field named after it", () => {
    expect(redactFields({ api_key: API_KEY }).value).toEqual({ api_key: "[密钥]" });
  });

  it.each([
    ["ids beside a password message", [{ id: "msg-12345a", text: "密码：" }, { id: "msg-12345b" }]],
    ["a schema", { password: { type: "string" } }],
    ["a caption", { password: "Enter your password" }],
    ["a page about passwords", { title: "忘记密码", url: "https://example.com/reset1" }],
    ["an input box", { name: "password", type: "password", ref: "input12", id: "login_pw1" }],
    ["a file list", [{ name: "密码.txt" }, { name: "report2024" }]],
    ["a sentence after the label", ["密码：", "算了，不发了"]],
  ])("REVERSE leaves %s alone", (_name, data) => {
    expect(redactFields(data).value).toEqual(data);
    expect(inPrompt(data).data).toEqual(data);
  });
});

describe("a label and its value on separate lines", () => {
  it("does not take a closing tag for the password", () => {
    const text = "<owner-message>\n密码：\n</owner-message>";
    expect(redactForEgress(text).text).toBe(text);
  });

  it("finds the password in a quoted conversation with a reply between", () => {
    const text = `用户：密码：\n你：好的，发我\n用户：${PASSWORD}\n你：记下了`;
    expect(redactForEgress(text).text).not.toContain(PASSWORD);
  });

  it.each([1, 2, 3])("also covers conversations still on masking ruleset %i", (ruleset) => {
    const text = `密码：\n${PASSWORD}`;
    expect(redactForEgress(text, { ruleset }).text).not.toContain(PASSWORD);
  });
});

describe("a password that was labelled once is known wherever it stands alone", () => {
  it.each([
    ["with a full stop after it", `密码：${PASSWORD}。记一下`, `${PASSWORD} 对吗`],
    ["in brackets", `（密码：${PASSWORD}）`, `用 ${PASSWORD} 登录`],
    ["right after a Chinese word", `密码：${PASSWORD}`, `就是${PASSWORD}没错`],
  ])("%s", (_name, first, later) => {
    const options = { tag, known: new Map<string, string>() };
    redactForEgress(first, options);
    expect(redactForEgress(later, options).text).not.toContain(PASSWORD);
  });

  it("reports the bare password too, so its fingerprint can be recognised later", () => {
    const seen: EgressRedactionSighting[] = [];
    redactForEgress(`密码：${PASSWORD}。记一下`, {
      tag,
      observe: (sighting) => seen.push(sighting),
    });
    expect(seen.map(({ value }) => value)).toContain(PASSWORD);
  });
});

describe("conversation", () => {
  type Line = readonly [SecretSpeaker, string];
  const found = (...lines: readonly Line[]) => {
    const conversation = new SecretConversation();
    return lines.flatMap(([speaker, text]) => conversation.hear(speaker, text));
  };
  const password = (value: string) => [{ kind: "password", value }];
  const code = (value: string) => [{ kind: "verification-code", value }];

  it.each<[string, readonly Line[], unknown]>([
    [
      "a bare message after the label",
      [
        ["owner", "密码："],
        ["owner", PASSWORD],
      ],
      password(PASSWORD),
    ],
    [
      "a reply between",
      [
        ["owner", "密码："],
        ["assistant", "收到，请发"],
        ["owner", PASSWORD],
      ],
      password(PASSWORD),
    ],
    [
      "a word without digits",
      [
        ["owner", "password:"],
        ["owner", "sunflower"],
      ],
      password("sunflower"),
    ],
    [
      "a label that ends with both a verb and a colon",
      [
        ["owner", "保险箱密码是："],
        ["owner", "sunflower"],
      ],
      password("sunflower"),
    ],
    [
      "an English label that ends with both a verb and a colon",
      [
        ["owner", "The password is:"],
        ["owner", "sunflower"],
      ],
      password("sunflower"),
    ],
    [
      "a password with Chinese",
      [
        ["owner", "密码是"],
        ["owner", "向日葵2024"],
      ],
      password("向日葵2024"),
    ],
    [
      "words around the password",
      [
        ["owner", "密码："],
        ["owner", `是${PASSWORD}，记一下`],
      ],
      password(PASSWORD),
    ],
    [
      "Himawari asked for it",
      [
        ["assistant", "把 Wi-Fi 密码发给我，我帮你连上路由器。"],
        ["owner", `是 ${PASSWORD}`],
      ],
      password(PASSWORD),
    ],
    [
      "a wait in the middle",
      [
        ["owner", "密码："],
        ["assistant", "好的"],
        ["owner", "稍等我找找"],
        ["assistant", "不急"],
        ["owner", PASSWORD],
      ],
      password(PASSWORD),
    ],
    [
      "a PIN",
      [
        ["assistant", "门锁密码是多少？"],
        ["owner", "4821"],
      ],
      password("4821"),
    ],
    [
      "a code",
      [
        ["assistant", "把短信验证码发给我"],
        ["owner", "482913"],
      ],
      code("482913"),
    ],
    [
      "a code with a word",
      [
        ["owner", "验证码："],
        ["owner", "是 482913"],
      ],
      code("482913"),
    ],
    [
      "a command that prints a password file",
      [
        ["tool_call", '{"command":"cat wifi-password.txt"}'],
        ["tool_result", `${PASSWORD}\n`],
      ],
      password(PASSWORD),
    ],
  ])("recognises %s", (_name, lines, expected) => {
    expect(found(...lines)).toEqual(expected);
  });

  it.each<[string, readonly Line[]]>([
    [
      "a bare token with no label",
      [
        ["owner", "看看这个快递"],
        ["owner", "SF1234567890"],
      ],
    ],
    [
      "a sentence after the label",
      [
        ["owner", "密码："],
        ["owner", "算了，不发了"],
      ],
    ],
    [
      "a product Himawari just named",
      [
        ["assistant", "密码管理器推荐 1Password，要我帮你迁移密码吗？"],
        ["owner", "用 1Password 吧"],
      ],
    ],
    [
      "a year",
      [
        ["assistant", "你的密码是哪年设的？"],
        ["owner", "2024年"],
      ],
    ],
    [
      "a link",
      [
        ["owner", "密码："],
        ["owner", "https://example.com/reset1"],
      ],
    ],
    [
      "an amount after a code was asked for",
      [
        ["assistant", "验证码收到了吗？"],
        ["owner", "收到了，另外 1200 日元那笔帮我记账"],
      ],
    ],
    [
      "a long talk since the label",
      [
        ["owner", "怎么改密码"],
        ...Array.from(
          { length: 6 },
          (_, index): Line => [index % 2 === 0 ? "assistant" : "owner", "说点别的"],
        ),
        ["owner", "iPhone17"],
      ],
    ],
    [
      "a command about something else",
      [
        ["tool_call", '{"command":"git log"}'],
        ["tool_result", "1704efc9"],
      ],
    ],
  ])("REVERSE ignores %s", (_name, lines) => {
    expect(found(...lines)).toEqual([]);
  });
});

describe("tokens worth checking against the passwords seen before", () => {
  it("offers the bare token whatever stands around it", () => {
    for (const text of [`"${PASSWORD}"`, `${PASSWORD}。`, `pw=${PASSWORD}`, `就是${PASSWORD}!`])
      expect([...secretShapedTokens(text)]).toContain(PASSWORD);
  });

  it("REVERSE offers no plain words, dates, links or numbers", () => {
    const text =
      "hello world 2026-12-24 https://example.com/a1b2c3 andy1@example.com 1234567 v24.18.0";
    expect([...secretShapedTokens(text)]).toEqual([]);
  });
});

describe("a message that may answer a password question asked before it", () => {
  it.each([PASSWORD, `用这个：${PASSWORD}`, "4821", "correct-horse!"])("says yes to %s", (text) => {
    expect(mayAnswerPasswordLabel(text)).toBe(true);
  });

  it.each([
    "",
    "查询今天的日本头条",
    `我的密码是 ${PASSWORD}，帮我记一下`,
    `${"这件事说来话长，".repeat(12)}${PASSWORD}`,
  ])("REVERSE: says no to %s", (text) => {
    expect(mayAnswerPasswordLabel(text)).toBe(false);
  });
});
