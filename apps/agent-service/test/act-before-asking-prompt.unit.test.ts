import { OWED_ABILITY_EVENT } from "@himawari-agent/prompt-catalog";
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
    expect(HIMAWARI_IDENTITY).toContain("让用户知道这件事时已经办好一半，只差点一下头");
    expect(HIMAWARI_IDENTITY).toContain(
      "花钱、发给别人或公开、删改用户已有的东西和外面的东西、替用户答应别人，准备到只差最后一步就停下",
    );
    expect(HIMAWARI_IDENTITY).toContain("不值得用户操心的，自己处理完就不出声");
    expect(HIMAWARI_IDENTITY).not.toContain("主动是提醒和建议，不替用户做决定");
  });

  it("offers options that already carry the finished action", () => {
    const description = JSON.stringify(offerOptionsDescriptor());
    expect(description).toContain("能先写好、填好的具体动作就带 action");
    expect(description).toContain("先替用户做好再说，不要做成选项等用户点");
  });
});

describe("[ADR-0421] a message offers at most three choices and one way to decline", () => {
  const description = JSON.stringify(offerOptionsDescriptor());

  it("asks one question per set and keeps explaining out of the options", () => {
    expect(description).toContain("一组选项只回答一个问题，彼此不重叠");
    expect(description).toContain("讲解、展开、追问不做成选项");
    expect(description).not.toContain("给几个、给什么由你判断");
    expect(offerOptionsDescriptor()).toMatchObject({
      parameters: {
        properties: { options: { maxItems: 3 }, decline: { type: "string" } },
      },
    });
  });

  it("asks an open question in words instead of offering options", () => {
    expect(description).toContain(
      "答案是开放的（预算多少、哪天方便），或者一句话就问清了，就直接问，不给选项",
    );
  });

  it("asks about at most three owed things at a time", () => {
    expect(JSON.stringify(OWED_ABILITY_EVENT.segments)).toContain(
      "一次最多问 3 件，超过就先问最要紧的，其余接着欠、下次再问",
    );
  });
});
