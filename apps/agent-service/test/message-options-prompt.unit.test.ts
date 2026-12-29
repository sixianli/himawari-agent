import { OWED_ABILITY_EVENT } from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { offerOptionsDescriptor } from "../src/production-message-options.js";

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

  it("puts what differs on the button and answers only what was asked", () => {
    expect(description).toContain("让不同的那一处写在按钮上");
    expect(description).toContain("选项只答回答里问的那一件");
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
