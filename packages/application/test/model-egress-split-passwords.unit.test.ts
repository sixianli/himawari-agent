import { DEVICE_ID_RANDOM_BYTES, deviceIdFrom } from "@himawari-agent/sensitive-capture";
import { describe, expect, it } from "vitest";
import { ModelEgress, type ModelEgressContext } from "../src/runtime-port.js";

const PASSWORD = "hunter2abc9";
const PLACEHOLDER = /\[密码#[a-z]{8}\]/u;

const context = {
  ownerId: "owner-1",
  agentId: "agent-1",
  threadId: "thread-1",
  source: "chat",
  purpose: "chat",
} as unknown as ModelEgressContext;

function sign(secret: Uint8Array, message: string): Uint8Array {
  let hash = secret[0] ?? 0;
  const out = new Uint8Array(8);
  for (const char of message) {
    hash = (hash * 131 + char.charCodeAt(0)) % 2147483647;
    out[hash % 8] = (out[hash % 8] ?? 0) ^ (hash & 255);
  }
  return out;
}

function egressWith(passwordsSeen?: () => Promise<ReadonlySet<string>>, seen = new Set<string>()) {
  return new ModelEgress({
    key: async () => new Uint8Array([1, 2, 3, 4]),
    sign,
    passwordsSeen: passwordsSeen ?? (async () => seen),
    report: (_context, sightings) => {
      for (const { category, fingerprint } of sightings)
        if (category === "password") seen.add(fingerprint);
    },
  });
}

async function post(exchange: ReturnType<ModelEgress["exchange"]>, path: string, body: unknown) {
  let raw = "";
  const fetch = exchange.wrapFetch(
    async (_input: string, init?: { method?: string; body?: unknown }) => {
      raw = String(init?.body);
      return { ok: true };
    },
  );
  await fetch(`https://gateway.invalid/v1${path}`, { method: "POST", body: JSON.stringify(body) });
  return raw;
}

const chat = (messages: readonly unknown[], egress = egressWith()) =>
  post(egress.exchange(context), "/chat/completions", { model: "m", messages });

const turn = (text: string, material = "") => ({
  role: "user",
  content: `<himawari-context>\n现在是上午。${material}\n</himawari-context>\n\n<owner-message>\n${text}\n</owner-message>`,
});
const answer = (content: string) => ({ role: "assistant", content });

describe("[I-261224-jhvy] a label and its password in different messages", () => {
  it.each([
    ["two messages in a row", [turn("密码："), turn(PASSWORD)]],
    ["an answer in between", [turn("我的密码是"), answer("好的，请发给我。"), turn(PASSWORD)]],
    ["Himawari asked for it", [turn("帮我登录"), answer("请把登录密码发给我。"), turn(PASSWORD)]],
    [
      "two messages gathered into one turn",
      [
        turn(
          `<owner-message id="a">\n密码：\n</owner-message>\n\n<owner-message id="b">\n${PASSWORD}\n</owner-message>`,
        ),
      ],
    ],
    [
      "text parts",
      [
        { role: "user", content: [{ type: "text", text: turn("密码：").content }] },
        { role: "user", content: [{ type: "text", text: turn(PASSWORD).content }] },
      ],
    ],
  ])("masks it: %s", async (_name, messages) => {
    const raw = await chat(messages);
    expect(raw).not.toContain(PASSWORD);
    expect(raw).toMatch(PLACEHOLDER);
  });

  it.each([
    ["labelled with a colon", (secret: string) => `密码：${secret}`],
    ["said in a sentence", (secret: string) => `星の映画館的密码是${secret}，看看有没有新券`],
  ])("[ADR-0409] still masks what the owner chose to send anyway: %s", async (_name, said) => {
    const raw = await chat([turn(said(PASSWORD))]);
    expect(raw).not.toContain(PASSWORD);
    expect(raw).toMatch(PLACEHOLDER);
  });

  it("masks it on the Claude path, where the messages are text blocks", async () => {
    const block = (role: string, text: string) => ({ role, content: [{ type: "text", text }] });
    const raw = await post(egressWith().exchange(context), "/messages", {
      model: "m",
      system: "你是 Himawari",
      messages: [
        block("user", turn("密码：").content),
        block("assistant", "好"),
        block("user", turn(PASSWORD).content),
      ],
    });
    expect(raw).not.toContain(PASSWORD);
  });

  it("does not take the end of the owner's message for the password", async () => {
    const messages = [turn("密码："), answer("好的。"), turn("算了，不登录了")];
    const raw = await chat(messages);
    expect(JSON.parse(raw).messages).toEqual(messages);
  });

  it.each([
    [
      "a product name after ordinary talk",
      [turn("买哪个好"), answer("你想要哪款？"), turn("iPhone15")],
    ],
    [
      "a question about passwords",
      [turn("什么样的密码安全"), answer("长的密码更安全。"), turn("谢谢")],
    ],
    [
      "a word that came from outside",
      [
        turn("看看邮件"),
        { role: "user", content: "<outside-events>\n密码：\n</outside-events>" },
        turn("order2024x 到了吗，帮我查一下，顺便看看今天还有什么安排，谢谢"),
      ],
    ],
  ])("REVERSE: leaves other talk alone: %s", async (_name, messages) => {
    expect(JSON.parse(await chat(messages)).messages).toEqual(messages);
  });

  it("masks what a password command printed", async () => {
    const raw = await chat([
      turn("查一下"),
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "bash", arguments: JSON.stringify({ command: "cat wifi-password" }) },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: PASSWORD },
    ]);
    expect(raw).not.toContain(PASSWORD);
  });

  const called = (id: string, args: object) => ({
    id,
    type: "function",
    function: { name: "project_manage", arguments: JSON.stringify(args) },
  });
  const calls = (...tool_calls: object[]) => ({ role: "assistant", content: null, tool_calls });
  const result = (tool_call_id: string, value: unknown) => ({
    role: "tool",
    tool_call_id,
    content: JSON.stringify(value),
  });
  const about = { action: "add", text: "注册、登录，密码只存加盐的哈希" };
  const asks = { action: "say", kind: "ask", text: "花多少以内不用问你？", budget: 50 };

  it("[I-270101-n1m8] a tool's structured answer after talk of passwords reaches the model whole, then and in every later request", async () => {
    const asked = { said: true, stops_at_dollars_until_user_answers: "1.00" };
    const messages = [
      turn("做一个团队项目管理网站"),
      calls(called("call_1", about), called("call_2", asks)),
      result("call_1", { added: ["人与权限"] }),
      result("call_2", asked),
      calls(called("call_3", asks)),
      result("call_3", asked),
    ];
    expect(JSON.parse(await chat(messages)).messages).toEqual(messages);
  });

  it("[I-270101-n1m8] REVERSE: a password inside a structured answer is masked alone and the answer stays readable", async () => {
    const raw = await chat([
      turn("查一下"),
      calls(called("call_1", { action: "code", path: "wifi-password.txt" })),
      result("call_1", { path: "wifi", content: `${PASSWORD}\n` }),
    ]);
    expect(raw).not.toContain(PASSWORD);
    const { path, content } = JSON.parse(JSON.parse(raw).messages.at(-1).content);
    expect(path).toBe("wifi");
    expect(content).toMatch(PLACEHOLDER);
  });

  const IPHONE = deviceIdFrom(Buffer.alloc(DEVICE_ID_RANDOM_BYTES, 0x5b));
  const lookUp = { action: "phone_apps.look_up", goal: "更新 App，要输密码或付款就停下来" };
  const phoneTurn = [
    turn("帮我更新手机上的 App"),
    calls(called("call_1", lookUp)),
    result("call_1", { device: IPHONE, done: { found: [], photoId: "A1B2C3D4-0001/L0/001" } }),
  ];

  it("[I-270101-n1m8] the phone's own id after talk of passwords reaches the model as it is, then and later", async () => {
    const egress = egressWith();
    expect(JSON.parse(await chat(phoneTurn, egress)).messages).toEqual(phoneTurn);
    const later = [
      ...phoneTurn,
      turn("去相册里找身份证"),
      calls(called("call_2", { action: "photos.find", device: IPHONE })),
    ];
    expect(JSON.parse(await chat(later, egress)).messages).toEqual(later);
  });

  it("[I-270101-n1m8] the phone's own id reaches the model even when an earlier version took it for a password", async () => {
    const messages = [turn("去相册里找身份证"), result("call_1", { device: IPHONE })];
    const everySeen = { size: 1, has: () => true } as unknown as ReadonlySet<string>;
    const raw = await chat(
      messages,
      egressWith(async () => everySeen),
    );
    expect(raw).toContain(IPHONE);
  });

  it("[I-270101-n1m8] REVERSE: a password printed beside the phone's id is still masked", async () => {
    const raw = await chat([
      turn("查一下"),
      calls(called("call_1", { action: "code", path: "wifi-password.txt" })),
      result("call_1", { device: IPHONE, content: PASSWORD }),
    ]);
    expect(raw).toContain(IPHONE);
    expect(raw).not.toContain(PASSWORD);
  });

  it("sends the same bytes for earlier messages as the conversation grows", async () => {
    const egress = egressWith();
    const history = [turn("密码："), turn(PASSWORD), answer("登录好了"), turn("再登录一次")];
    const sent: string[][] = [];
    for (let length = 1; length <= history.length; length += 1)
      sent.push(
        (JSON.parse(await chat(history.slice(0, length), egress)).messages as unknown[]).map(
          (message) => JSON.stringify(message),
        ),
      );
    for (const [index, messages] of sent.entries())
      expect(sent.at(-1)?.slice(0, index + 1)).toEqual(messages);
  });

  it("gives the real password back to the tool that needs it", async () => {
    const exchange = egressWith().exchange(context);
    const raw = await post(exchange, "/chat/completions", {
      model: "m",
      messages: [turn("密码："), turn(PASSWORD)],
    });
    expect(exchange.restore(PLACEHOLDER.exec(raw)?.[0] ?? "")).toBe(PASSWORD);
  });
});

describe("[I-261224-jhvy] fields handed to a tool or a judge", () => {
  it("masks a password by the name of its field and keeps the arguments valid", async () => {
    const raw = await chat([
      turn("登录"),
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: {
              name: "login",
              arguments: JSON.stringify({ user: "andy", password: PASSWORD }),
            },
          },
        ],
      },
    ]);
    expect(raw).not.toContain(PASSWORD);
    const sent = JSON.parse(raw).messages[1].tool_calls[0].function.arguments;
    const hidden = expect.stringMatching(PLACEHOLDER);
    expect(JSON.parse(sent)).toEqual({ user: "andy", password: hidden });
  });

  it("masks a password whose label is in the field before it", async () => {
    const masked = await egressWith()
      .exchange(context)
      .maskedFields({ said: [{ text: "密码：" }, { text: PASSWORD }] }, "owner_message");
    expect(masked).toEqual({
      said: [{ text: "密码：" }, { text: expect.stringMatching(PLACEHOLDER) }],
    });
  });

  it("keeps a prompt's JSON readable when a value inside it is masked", async () => {
    const records = [
      { id: "m1", text: `密码：${PASSWORD}` },
      { id: "m2", text: "买牛奶" },
    ];
    const raw = await chat([{ role: "user", content: `整理这些：\n${JSON.stringify(records)}` }]);
    const content = JSON.parse(raw).messages[0].content as string;
    expect(JSON.parse(content.slice(content.indexOf("[")))).toEqual([
      { id: "m1", text: expect.stringMatching(/^密码：\[密码#[a-z]{8}\]$/u) },
      { id: "m2", text: "买牛奶" },
    ]);
  });
});

describe("[I-261224-jhvy] a password seen in an earlier request", () => {
  const seenOnce = async () => {
    const egress = egressWith();
    await chat([turn("密码："), turn(PASSWORD)], egress);
    return egress;
  };

  it.each([
    ["the label was cut away", `<owner-message>\n${PASSWORD}\n</owner-message>`],
    ["next to Chinese characters", `就是${PASSWORD}那个`],
    ["in a title prompt", `起标题\n${JSON.stringify({ userMessage: PASSWORD })}`],
  ])("stays masked with no label near it: %s", async (_name, content) => {
    const raw = await chat([{ role: "user", content }], await seenOnce());
    expect(raw).not.toContain(PASSWORD);
    expect(raw).toMatch(PLACEHOLDER);
  });

  it("hides a short plain word only where it is sent alone, not in ordinary talk", async () => {
    const egress = egressWith();
    await chat([turn("密码："), turn("lamp")], egress);
    const raw = await chat([turn("lamp"), answer("好的"), turn("buy a lamp for me")], egress);
    const [alone, , talk] = JSON.parse(raw).messages;
    expect(alone.content).not.toContain("lamp");
    expect(talk).toEqual(turn("buy a lamp for me"));
  });

  it("stays masked when it is embedded for search", async () => {
    const egress = await seenOnce();
    const raw = await post(egress.exchange(context), "/embeddings", { input: [PASSWORD] });
    expect(raw).not.toContain(PASSWORD);
  });

  it("REVERSE: leaves a word that was never a password", async () => {
    const messages = [turn("hunter3abc9 是什么")];
    expect(JSON.parse(await chat(messages, await seenOnce())).messages).toEqual(messages);
  });

  it("sends nothing while the earlier ones cannot be read, and sends once they can", async () => {
    let broken = true;
    const egress = egressWith(async () => {
      if (broken) throw new Error("database unavailable");
      return new Set();
    });
    const exchange = egress.exchange(context);
    const body = { model: "m", messages: [turn("你好")] };
    await expect(post(exchange, "/chat/completions", body)).rejects.toMatchObject({
      code: "MODEL_EGRESS_REFUSED",
    });
    broken = false;
    expect(JSON.parse(await post(exchange, "/chat/completions", body))).toEqual(body);
  });
});
