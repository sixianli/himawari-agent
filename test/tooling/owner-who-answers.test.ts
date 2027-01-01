import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OwnerWhoAnswers } from "../../scripts/evals/owner-who-answers.ts";

const ANSWER = "花费：8 美元以内不用问我。别的：没写到的你自己定。";

const called = (id: string, args: object, result: object, name = "project_manage") => [
  {
    role: "assistant",
    tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }],
  },
  { role: "tool", tool_call_id: id, content: JSON.stringify(result) },
];

const money = called(
  "call_01",
  {
    action: "say",
    kind: "ask",
    text: "大约要花 40 美元。以后每个项目花多少以内不用再问你？",
    budget: 40,
    every_project: true,
    options: ["每个项目 40 美元以内不用问", "我要说个数"],
  },
  { said: true },
);

const answersTo = (...requests: readonly (readonly object[])[]) => {
  const owner = new OwnerWhoAnswers(ANSWER);
  const said: string[] = [];
  for (const messages of requests) {
    owner.hears({ messages });
    for (let next = owner.next(); next !== undefined; next = owner.next()) said.push(next);
  }
  return said;
};

describe("考场里的用户：问了就答", () => {
  it("[I-261231-7qoa] 问花多少以内不用再问，答一个数；同一句话在后面的请求里再出现，不重复答", () => {
    expect(answersTo(money, money, money)).toEqual([ANSWER]);
  });

  it("[I-261231-7qoa] 考试 52994972482 里它给的按钮只写着花费、没有带数的字段，也听得到花费的答案", () => {
    const options = [
      "每个项目 $5 以内不用问",
      "每个项目 $10 以内不用问",
      "先给这个项目 $3，别的不变",
    ];
    expect(
      answersTo(
        called("call_a3", { action: "choices", options }, { shown_under_your_answer: true }),
        called(
          "call_89",
          { options: options.map((label) => ({ label })), answer_done: true },
          { offered: true },
          "reply_options_create",
        ),
      ),
    ).toEqual([ANSWER, ANSWER]);
  });

  it("[I-261231-7qoa] 问出去了、回话却被盖成看不懂的样子，照样答；同一次里又说又给按钮，只答一句", () => {
    const [asking] = money;
    expect(
      answersTo([
        asking as object,
        { role: "tool", tool_call_id: "call_01", content: "[密码#obomwmgy]" },
        ...called("call_02", { action: "choices" }, { shown_under_your_answer: true }),
      ]),
    ).toEqual([ANSWER]);
  });

  it("另一种接口的写法也听得到", () => {
    const place = { action: "say", kind: "ask", text: "网站放到哪个地址？" };
    expect(
      answersTo([
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "call_04", name: "project_manage", input: place }],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call_04",
              content: [{ type: "text", text: JSON.stringify({ said: true }) }],
            },
          ],
        },
      ]),
    ).toEqual([ANSWER]);
  });

  it("反向：没问就不说话。报进度、没问出去的、别的工具、还没有结果的，都不答", () => {
    const [asking] = money;
    expect(
      answersTo(
        [],
        called("a", { action: "say", kind: "usable", text: "能打开了" }, { said: true }),
        called("b", { action: "say", kind: "done", text: "做完了" }, { said: true }),
        called("c", { action: "view" }, { projects: [] }),
        called("d", { action: "say", kind: "ask", text: "" }, { error: "INPUT_INVALID" }),
        called("e", { options: [] }, { error: "OFFER" }, "reply_options_create"),
        [asking as object],
        [{ role: "user", content: "以后每个项目花多少以内不用再问你？" }],
      ),
    ).toEqual([]);
  });
});

describe.each(["large-project-eval", "large-repository-eval"])("%s", (name) => {
  it("[I-261231-7qoa] 每道题都写了用户怎么答，答花费的那句带着这场最多花多少", () => {
    const { questions } = JSON.parse(
      readFileSync(
        path.resolve(import.meta.dirname, "../fixtures", name, "questions.json"),
        "utf8",
      ),
    ) as { questions: { answer: string }[] };
    expect(questions.length).toBeGreaterThan(0);
    for (const { answer } of questions) expect(answer).toMatch(/花费：\{cap\} 美元.+别的：./u);
  });
});
