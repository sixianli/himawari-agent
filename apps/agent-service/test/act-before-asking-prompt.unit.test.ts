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
