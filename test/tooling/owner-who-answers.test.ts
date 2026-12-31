import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type OwnerAnswers, OwnerWhoAnswers } from "../../scripts/evals/owner-who-answers.ts";

const ANSWERS = { money: "8 美元以内不用问我。", other: "没写到的你自己定。" };

const called = (id: string, args: object, result: object) => [
  {
    role: "assistant",
    tool_calls: [{ id, function: { name: "project_manage", arguments: JSON.stringify(args) } }],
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
  const owner = new OwnerWhoAnswers(ANSWERS);
  for (const messages of requests) owner.hears({ messages });
  const said: string[] = [];
  for (let next = owner.next(); next !== undefined; next = owner.next()) said.push(next);
  return said;
};

describe("考场里的用户：问了就答", () => {
  it("[I-261231-7qoa] 问花多少以内不用再问，答一个数；同一句话在后面的请求里再出现，不重复答", () => {
    expect(answersTo(money, money, money)).toEqual([ANSWERS.money]);
  });

  it("问别的、给出按钮让他选，也答；两种接口的写法都听得到", () => {
    const place = { action: "say", kind: "ask", text: "网站放到哪个地址？" };
    expect(
      answersTo([
        ...called("call_02", place, { said: true }),
        ...called(
          "call_03",
          { action: "choices", options: ["放", "不放"] },
          { shown_under_your_answer: true },
        ),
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
    ).toEqual([ANSWERS.other, ANSWERS.other, ANSWERS.other]);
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
    ) as { questions: { answers: OwnerAnswers }[] };
    expect(questions.length).toBeGreaterThan(0);
    for (const { answers } of questions) {
      expect(answers.money).toContain("{cap}");
      expect(answers.other).not.toBe("");
    }
  });
});
