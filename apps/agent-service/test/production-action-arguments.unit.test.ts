import {
  TOOL_MANAGE_PROJECT,
  TOOL_ONLINE_COMPUTER,
  TOOL_RESULT_ONLINE_REJECTED,
  TOOL_RUN_PROJECT,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import {
  type ActionArgumentsError,
  type ActionFields,
  type ArgumentFault,
  actionArguments,
  wrongArgument,
} from "../src/production-action-arguments.js";
import { ONLINE_FIELDS, onlineToolDescriptor } from "../src/production-online-work.js";
import {
  coordinatorToolDescriptor,
  MAIN_PROJECT_FIELDS,
  PROJECT_FIELDS,
  ProjectToolError,
  projectToolDescriptor,
  projectToolRejection,
} from "../src/production-project-work.js";

const TOOLS = [
  { descriptor: onlineToolDescriptor(), fields: ONLINE_FIELDS, text: TOOL_ONLINE_COMPUTER.text },
  {
    descriptor: projectToolDescriptor(),
    fields: MAIN_PROJECT_FIELDS,
    text: TOOL_MANAGE_PROJECT.text,
  },
  { descriptor: coordinatorToolDescriptor(), fields: PROJECT_FIELDS, text: TOOL_RUN_PROJECT.text },
] as const;

const problemsOf = (
  given: Record<string, unknown>,
  fields: Readonly<Record<string, ActionFields>>,
) => {
  try {
    actionArguments(given, fields);
    return [];
  } catch (error) {
    return (error as ActionArgumentsError).problems;
  }
};

describe("[I-261228-47ok] 按 action 分的工具，参数不对时说清是哪一栏", () => {
  it("线上那两次漏填的栏，一次全部指出来", () => {
    const brief = { action: "start", title: "拉仓库", objective: "拉下来", deliver: "交回" };
    expect(
      problemsOf({ ...brief, matter: "仓库", done_when: "拉到了", budget: 3 }, ONLINE_FIELDS),
    ).toEqual([
      { field: "background", problem: "missing" },
      { field: "avoid", problem: "missing" },
    ]);
    expect(
      problemsOf(
        { ...brief, background: "要用", avoid: "没有", done_when: "拉到了", files: ["a.html"] },
        ONLINE_FIELDS,
      ),
    ).toEqual([{ field: "matter", problem: "missing" }]);
  });

  it("反向：填全了不报；只有空白算没填；这个 action 用不到的栏指名要去掉", () => {
    const change = { action: "change", subthread: "t", text: "接着做" };
    expect(problemsOf(change, ONLINE_FIELDS)).toEqual([]);
    expect(problemsOf({ ...change, text: " \n" }, ONLINE_FIELDS)).toEqual([
      { field: "text", problem: "missing" },
    ]);
    expect(problemsOf({ ...change, title: "改" }, ONLINE_FIELDS)).toEqual([
      { field: "title", problem: "not_for_this_action" },
    ]);
    expect(problemsOf({ action: "toString" }, ONLINE_FIELDS)).toEqual([
      { field: "action", problem: "not_allowed_value" },
    ]);
    expect(problemsOf({ action: "view" }, PROJECT_FIELDS)).toEqual([]);
  });

  it("每个 action 必填的栏，参数表里有，工具说明里也写到", () => {
    for (const { descriptor, fields, text } of TOOLS) {
      if (!("parameters" in descriptor)) throw new Error("没有参数表");
      const { properties } = descriptor.parameters as unknown as {
        properties: Record<string, { enum?: readonly string[] }>;
      };
      expect(Object.keys(fields).sort()).toEqual([...(properties["action"]?.enum ?? [])].sort());
      const all = Object.values(fields).flatMap(({ required, optional }) => [
        ...required,
        ...optional,
      ]);
      expect(new Set([...all, "action"])).toEqual(new Set(Object.keys(properties)));
      for (const field of all) expect(text).toContain(field);
    }
  });

  it("说明里写的“每次都要填”和程序要的是同一份", () => {
    expect(TOOL_ONLINE_COMPUTER.text).toContain(
      `${ONLINE_FIELDS.start.required.join("、")} 这七栏每次都要填`,
    );
  });

  it("程序会写的每一种不对，退回的说明里都讲了是什么意思", () => {
    const explained = (note: string, faults: readonly ArgumentFault[]) => {
      expect(note).toContain("problems");
      for (const fault of faults) expect(note).toContain(`${fault} 是`);
    };
    const common = ["missing", "not_for_this_action", "not_allowed_value"] as const;
    const refused = projectToolRejection(wrongArgument("also.title", "used_twice"));
    expect(refused).toMatchObject({
      errorCode: "INPUT_INVALID",
      problems: [{ field: "also.title", problem: "used_twice" }],
    });
    explained(refused.note, [...common, "used_twice", "too_many"]);
    explained(TOOL_RESULT_ONLINE_REJECTED.text, common);
  });

  it("项目工具被退回时，带上现有几件事的名字或要打开的链接", () => {
    expect(projectToolRejection(new ProjectToolError("UNKNOWN_LINE", undefined, ["退出"]))).toEqual(
      expect.objectContaining({ errorCode: "UNKNOWN_LINE", lines: ["退出"] }),
    );
  });
});
