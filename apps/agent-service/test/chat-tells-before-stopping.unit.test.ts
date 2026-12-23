import {
  INBOX_UNTOLD_RESULTS_PREFACE,
  OWNER_TELL,
  OWNER_TELL_FIRST,
  SUBTHREAD_IDENTITY,
  UNTOLD_RESULTS_EVENT,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { HIMAWARI_IDENTITY } from "../src/production-run-policy.js";

const ruleOf = (identity: string) =>
  identity.split("\n").filter((line) => line.includes("会让你停下来等"));

describe("[ADR-0397] the model is told to say what it already has before it stops for the owner", () => {
  it("gives the main thread one rule that covers a yes, a hand-over and a sign-in, results good and bad", () => {
    const rules = ruleOf(HIMAWARI_IDENTITY);
    expect(rules).toHaveLength(1);
    for (const part of [
      "点头、接手或登录",
      "同一次回复里",
      "成的、没成的都说",
      "接下来要用户做什么",
    ])
      expect(rules[0]).toContain(part);
  });

  it("holds even when the owner asked for everything at the end, and asks for nothing when nothing is new", () => {
    const [rule] = ruleOf(HIMAWARI_IDENTITY);
    expect(rule).toContain("用户说过“最后一起告诉我”也要先说");
    expect(rule).toContain("没有新结果就直接发起那一步");
  });

  it("[reverse] leaves a subthread, which cannot talk to the owner, without that rule", () => {
    expect(ruleOf(SUBTHREAD_IDENTITY.text)).toEqual([]);
  });

  it("says the same thing in the tool and in the reminder, and sends a subthread to its own tool", () => {
    for (const { text } of [OWNER_TELL, OWNER_TELL_FIRST]) {
      expect(text).toContain("成的、没成的都说");
      expect(text).toContain("同一次回复里");
    }
    expect(OWNER_TELL_FIRST.text).toContain("main_thread_notify");
    expect(OWNER_TELL_FIRST.text).toContain("还没有去问用户");
  });

  it("after a break only asks for what was never said, and redoes nothing", () => {
    expect(INBOX_UNTOLD_RESULTS_PREFACE.text).toContain("直接显示给用户");
    expect(UNTOLD_RESULTS_EVENT.text).toContain("已经对用户说过的不要重复");
    expect(UNTOLD_RESULTS_EVENT.text).toContain("不重做任何一步");
  });
});
