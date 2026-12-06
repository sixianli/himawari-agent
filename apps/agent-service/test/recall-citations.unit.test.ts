import {
  citedRecalledTurns,
  splitRecallCitations,
  withoutPendingRecallCitation,
} from "@himawari-agent/application";
import { describe, expect, it } from "vitest";

describe("recall citations", () => {
  it("takes the last line off the answer when it cites recalled segments, in any of the separators a model writes", () => {
    expect(
      splitRecallCitations("是《三体》。\n〔引用 thread-a#41，thread-b#2、 thread-c#3〕\n"),
    ).toEqual({
      answer: "是《三体》。",
      cited: [
        { conversationId: "thread-a", sequence: 41 },
        { conversationId: "thread-b", sequence: 2 },
        { conversationId: "thread-c", sequence: 3 },
      ],
    });
  });

  it("REVERSE: keeps an answer whose last line only looks like a citation, and never takes a line from the middle", () => {
    for (const text of [
      "是《三体》。",
      "是《三体》。\n〔引用 没有编号〕",
      "是《三体》。\n〔引用 thread-a#0〕",
      "是《三体》。\n〔引用 #4〕",
      "〔引用 thread-a#4〕\n后面还有话",
    ])
      expect(splitRecallCitations(text)).toEqual({ answer: text, cited: [] });
  });

  it("hides a citation line while it is still being streamed, from its first character on", () => {
    expect(withoutPendingRecallCitation("是《三体》。\n〔")).toBe("是《三体》。");
    expect(withoutPendingRecallCitation("是《三体》。\n〔引")).toBe("是《三体》。");
    expect(withoutPendingRecallCitation("是《三体》。\n〔引用 thread-a#4")).toBe("是《三体》。");
    expect(withoutPendingRecallCitation("是《三体》。\n〔引用 thread-a#4〕")).toBe("是《三体》。");
  });

  it("REVERSE: shows a finished line that starts like a citation but is not one, and every other last line", () => {
    expect(withoutPendingRecallCitation("见下：\n〔注〕原文如此")).toBe("见下：\n〔注〕原文如此");
    expect(withoutPendingRecallCitation("见下：\n〔引用 没有编号〕")).toBe(
      "见下：\n〔引用 没有编号〕",
    );
    expect(withoutPendingRecallCitation("是《三体》。")).toBe("是《三体》。");
  });

  it("lists a recalled turn when the citation names its own sequence or the head it was shown under, and REVERSE never another conversation's", () => {
    const turns = [
      { conversationId: "thread-a", sequence: 1 },
      { conversationId: "thread-a", sequence: 4, shownFrom: 1 },
      { conversationId: "thread-b", sequence: 4 },
    ];
    expect(citedRecalledTurns(turns, [{ conversationId: "thread-a", sequence: 4 }])).toEqual([
      turns[1],
    ]);
    expect(citedRecalledTurns(turns, [{ conversationId: "thread-a", sequence: 1 }])).toEqual([
      turns[0],
      turns[1],
    ]);
    expect(citedRecalledTurns(turns, [{ conversationId: "thread-c", sequence: 4 }])).toEqual([]);
    expect(citedRecalledTurns(turns, [])).toEqual([]);
  });
});
