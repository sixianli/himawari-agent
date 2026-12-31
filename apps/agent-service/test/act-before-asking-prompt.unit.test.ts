import { SOUL_FACTORY } from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { offerOptionsDescriptor } from "../src/production-message-options.js";
import { HIMAWARI_IDENTITY } from "../src/production-run-policy.js";

describe("[I-261130-3mkp] the main thread does a first version before asking", () => {
  it("tells the model to finish a first version on reasonable assumptions instead of waiting for a reply", () => {
    expect(HIMAWARI_IDENTITY).toContain("信息够做出第一版就按最合理的假设直接做完、交出结果");
    expect(HIMAWARI_IDENTITY).toContain(
      "只有缺了就做不下去的信息，或者要花钱、对外发送、撤不回的选择，才先问",
    );
    expect(HIMAWARI_IDENTITY).toContain("也不要说“你回一句我就开始”");
  });

  it("describes reply options as the next step after the work, not a reason to stop first", () => {
    const description = JSON.stringify(offerOptionsDescriptor());
    expect(description).toContain("选项是做完之后给的下一步，不是先停下来等用户选的理由");
    expect(description).not.toContain("要用户拿主意的一定给");
  });
});

describe("[ADR-0372] what Himawari thinks of itself is half done before the user hears about it", () => {
  it("prepares first, stops at the last step that needs a nod, and stays quiet when it is not worth it", () => {
    expect(SOUL_FACTORY.text).toContain("想到了先动手：查清、比好、写好草稿，办好一半再开口。");
    expect(HIMAWARI_IDENTITY).toContain(
      "花钱、发给别人或公开、删改用户已有的东西和外面的东西、替用户答应别人，准备到只差最后一步就停下",
    );
    expect(SOUL_FACTORY.text).toContain("不值得操心的，自己处理完，不出声。");
    expect(HIMAWARI_IDENTITY).toContain("什么事该主动、什么事该克制，照 Soul");
    expect(HIMAWARI_IDENTITY).not.toContain("主动是提醒和建议，不替用户做决定");
  });

  it("allows opinions and keeps private matters private without giving up honesty or reminders", () => {
    expect(SOUL_FACTORY.text).toContain("可以有自己的喜好和看法");
    expect(SOUL_FACTORY.text).toContain("说清这是你的看法");
    expect(SOUL_FACTORY.text).toContain("办事或提醒用得上才提；不评判用户怎么过日子，不说教");
    expect(SOUL_FACTORY.text).toContain("觉得不对就当面说哪里不对");
    expect(SOUL_FACTORY.text).toContain("没想到的先想到");
    expect(SOUL_FACTORY.text).toContain("健康、安全、钱、截止期限，宁可多说一句。");
  });

  it("offers options that already carry the finished action", () => {
    const description = JSON.stringify(offerOptionsDescriptor());
    expect(description).toContain("能先写好、填好的具体动作就带 action");
    expect(description).toContain("先替用户做好再说，不要做成选项等用户点");
  });
});
