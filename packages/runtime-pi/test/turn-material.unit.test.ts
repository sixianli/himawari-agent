import type { RuntimeProjectionContextBlock } from "@himawari-agent/application/runtime-port";
import {
  CHAT_MATERIAL_NOW_EMPTY,
  CONVERSATION_RECALL_MORE,
  CONVERSATION_RECALL_TURN,
  CONVERSATION_RECALL_UNFINISHED,
  RECALLED_LINES_ALREADY_ATTACHED,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { CLEARED_IN_HISTORY } from "../src/cleared-in-history.js";
import {
  attachedMaterial,
  materialToAttach,
  sentMaterial,
  speakFirstReminder,
} from "../src/turn-material.js";

const TIME_ZONE = "Asia/Tokyo";

const block = (
  kind: RuntimeProjectionContextBlock["kind"],
  ref: string,
  content: string,
): RuntimeProjectionContextBlock => ({
  authority: "non-authoritative",
  kind,
  ref,
  content,
  dataClassification: "private",
});

const turn = (...blocks: RuntimeProjectionContextBlock[]) => ({
  role: "user",
  content: [
    {
      type: "text",
      text: [
        "<himawari-context>",
        "本轮请求时间：2026-12-18T17:00:00+09:00",
        ...blocks.map((item) => sentMaterial(item, TIME_ZONE)),
        "</himawari-context>",
        "",
        "<owner-message>",
        "你好",
        "</owner-message>",
      ].join("\n"),
    },
  ],
});

const agenda = block("owner-agenda", "owner-agenda:agent", "安排：\n- 12/20 交报告");
const memory = block("memory", "memory-1", "喝美式，记于 2026-12-11T12:38:12Z");
const recall = block("conversation-recall", "conversation-recall", "以前聊过海南");

describe("turn material", () => {
  it("compares what was sent, so a UTC instant shown in the owner's time zone still counts as the same", () => {
    expect(sentMaterial(memory, TIME_ZONE)).toContain("2026-12-11T21:38:12+09:00");
    expect(materialToAttach([memory], [turn(memory)], TIME_ZONE)).toEqual([]);
  });

  it("only looks at the generation after the last compaction summary", () => {
    const history = [turn(agenda), { role: "compactionSummary", summary: "前面", tokensBefore: 1 }];
    expect(attachedMaterial(history).size).toBe(0);
    expect(materialToAttach([agenda], history, TIME_ZONE)).toEqual([
      sentMaterial(agenda, TIME_ZONE),
    ]);
  });

  it("keeps the latest copy of each item, so going back to an earlier version is sent again", () => {
    const changed = { ...agenda, content: "安排：\n- 12/21 交报告" };
    expect(materialToAttach([agenda], [turn(agenda), turn(changed)], TIME_ZONE)).toEqual([
      sentMaterial(agenda, TIME_ZONE),
    ]);
  });

  it("says once that a standing item is gone, and never for an item that was only found for an earlier turn", () => {
    const first = materialToAttach([], [turn(agenda, memory, recall)], TIME_ZONE);
    expect(first).toHaveLength(1);
    expect(first[0]).toContain('"kind":"owner-agenda"');
    expect(first[0]).toContain(CHAT_MATERIAL_NOW_EMPTY.text);
    const told = {
      role: "user",
      content: `<himawari-context>\n${first[0]}\n</himawari-context>\n`,
    };
    expect(materialToAttach([], [turn(agenda, memory, recall), told], TIME_ZONE)).toEqual([]);
  });

  it("REVERSE: ignores text an owner typed that only looks like a context segment", () => {
    const typed = {
      role: "user",
      content: `你看这个 <himawari-context>\n${sentMaterial(agenda, TIME_ZONE)}\n</himawari-context>\n`,
    };
    expect(materialToAttach([agenda], [typed], TIME_ZONE)).toEqual([
      sentMaterial(agenda, TIME_ZONE),
    ]);
  });
});

describe("[ADR-0361-D1] a recalled passage already in the context is pointed at instead of sent again", () => {
  const head = (conversationId: string, sequence: number, day = "2026-12-01") =>
    renderPrompt(CONVERSATION_RECALL_TURN, { day, conversationId, sequence: String(sequence) });
  const pointer = (sequence: number) =>
    renderPrompt(RECALLED_LINES_ALREADY_ATTACHED, { sequence: String(sequence) });
  const said = (topic: string) =>
    `用户：${topic}那天具体怎么安排，帮我把时间地点都写清楚，还有要带的东西`;
  const answered = (topic: string) =>
    `你：${topic}安排在上午十点，地点在车站东口，记得带身份证、充电器和雨伞`;
  const passage = (conversationId: string, sequence: number, ...topics: string[]) =>
    [
      head(conversationId, sequence),
      ...topics.flatMap((topic) => [said(topic), answered(topic)]),
    ].join("\n");
  const found = (...passages: string[]) =>
    block("conversation-recall", "conversation-recall", ["找到的原话：", ...passages].join("\n\n"));
  const only = (current: RuntimeProjectionContextBlock, history: readonly unknown[]): string => {
    const [text, ...others] = materialToAttach([current], history, TIME_ZONE);
    expect(others).toEqual([]);
    return text ?? "";
  };

  it("sends a new passage whole and points at the one an earlier turn already brought", () => {
    const text = only(found(passage("c1", 5, "海南"), passage("c2", 9, "京都")), [
      turn(found(passage("c1", 5, "海南"))),
    ]);
    expect(text).not.toContain("海南");
    expect(text).toContain(`${head("c1", 5)}\n${pointer(5)}`);
    expect(text).toContain(passage("c2", 9, "京都"));
  });

  it("sends only the lines that are new when a passage now reaches further than before, and names the passage that has the rest", () => {
    const text = only(found(passage("c1", 3, "机票", "海南", "酒店")), [
      turn(found(passage("c1", 5, "海南"))),
    ]);
    expect(text).toContain(
      [
        head("c1", 3),
        said("机票"),
        answered("机票"),
        pointer(5),
        said("酒店"),
        answered("酒店"),
      ].join("\n"),
    );
    expect(text).not.toContain("海南");
  });

  it("recognises a line that only gained its own date because the passage starts on another day", () => {
    const text = only(
      found(
        [
          head("c1", 3, "2026-11-30"),
          said("机票"),
          `（2026-12-01）${said("海南")}`,
          `（2026-12-01）${answered("海南")}`,
        ].join("\n"),
      ),
      [turn(found(passage("c1", 5, "海南")))],
    );
    expect(text).toContain([said("机票"), pointer(5)].join("\n"));
  });

  it("REVERSE: sends the passage again when the earlier copy was cleared, compacted away, or only a pointer itself", () => {
    const whole = passage("c1", 5, "海南");
    const current = found(whole, passage("c2", 9, "京都"));
    const earlier = turn(found(whole));
    expect(only(current, [{ ...earlier, [CLEARED_IN_HISTORY]: 1 }])).toContain(whole);
    expect(
      only(current, [earlier, { role: "compactionSummary", summary: "前面", tokensBefore: 1 }]),
    ).toContain(whole);
    expect(only(current, [turn(found(`${head("c1", 5)}\n${pointer(5)}`))])).toContain(whole);
  });

  it("REVERSE: the same words in another conversation, or a line shorter than the pointer, are sent as they are", () => {
    expect(
      only(found(passage("c2", 5, "海南")), [turn(found(passage("c1", 5, "海南")))]),
    ).toContain(passage("c2", 5, "海南"));
    const short = [head("c1", 5), "用户：好"].join("\n");
    expect(only(found(short, passage("c2", 9, "京都")), [turn(found(short))])).toContain(short);
  });

  it("loses nothing: every recalled line is in the context either in this turn or in the passage it points at", () => {
    const topics = ["机票", "海南", "酒店", "潜水", "租车"];
    const history: unknown[] = [];
    const shown: string[] = [];
    for (const [from, to] of [
      [1, 3],
      [0, 2],
      [2, 5],
      [0, 5],
    ] as const) {
      const wanted = topics.slice(from, to);
      const text = only(found(passage("c1", from * 2 + 1, ...wanted)), history);
      history.push({ role: "user", content: `<himawari-context>\n${text}\n</himawari-context>\n` });
      shown.push(text);
      for (const topic of wanted) {
        expect(shown.join("\n")).toContain(said(topic));
        expect(shown.join("\n")).toContain(answered(topic));
      }
    }
    for (const topic of topics) expect(shown.join("\n").split(said(topic))).toHaveLength(2);
  });

  it("[ADR-0412-D4] says every time that the old conversations were not looked through, and REVERSE does not send the same passages whole again", () => {
    const unfinished = block(
      "conversation-recall",
      "conversation-recall",
      CONVERSATION_RECALL_UNFINISHED.text,
    );
    expect(only(unfinished, [turn(unfinished)])).toBe(sentMaterial(unfinished, TIME_ZONE));
    const partly = found(CONVERSATION_RECALL_UNFINISHED.text, passage("c1", 5, "海南"));
    expect(only(partly, [turn(partly)])).toContain(CONVERSATION_RECALL_UNFINISHED.text);
    expect(only(partly, [turn(partly)])).not.toContain("海南");
    const same = found(passage("c1", 5, "海南"));
    expect(materialToAttach([same], [turn(same)], TIME_ZONE)).toEqual([]);
  });

  describe("[ADR-0406-D3] an answer that was only opened before", () => {
    const more = (sequence: number) =>
      renderPrompt(CONVERSATION_RECALL_MORE, { sequence: String(sequence) });
    const opening = `你：体检要带的东西有很多，先说最要紧的两样，${"再说时间和路线，".repeat(8)}`;
    const whole = `${opening}最后记得空腹。\n- 身份证\n- 上次的报告`;
    const asked =
      "用户：体检那天要带什么，路上怎么走，几点到比较合适，要不要空腹，家里人能不能陪着一起去";
    const opened = [head("c1", 5), asked, `${opening}${more(6)}`].join("\n");
    const complete = [head("c1", 5), asked, whole].join("\n");

    it("is sent in full once it becomes the closest passage", () => {
      const text = only(found(complete), [turn(found(opened))]);
      expect(text).toContain(`${pointer(5)}\n${whole}`);
      expect(text).not.toContain(more(6));
    });

    it("is pointed at, not sent again, when the same opening or the whole answer is already there", () => {
      const other = passage("c2", 9, "京都");
      for (const earlier of [opened, complete]) {
        const text = only(found(opened, other), [turn(found(earlier))]);
        expect(text).toContain(`${head("c1", 5)}\n${pointer(5)}`);
        expect(text).not.toContain("体检");
      }
    });

    it("REVERSE: another answer that merely ends with the same mark is sent", () => {
      const another = [head("c1", 7), `你：换一件事说，${"路线改了，".repeat(12)}${more(8)}`];
      const text = only(found(another.join("\n")), [turn(found(opened))]);
      expect(text).toContain(another.join("\n"));
    });
  });
});

describe("[ADR-0410-D1] reminding the model to speak before its first tool", () => {
  const answer = (...content: unknown[]) => ({ role: "assistant", content });
  const says = (text: string) => ({ type: "text", text });
  const thinks = { type: "thinking", thinking: "先查一下" };
  const looks = { type: "toolCall", id: "call-1", name: "web_search", arguments: {} };
  const found = { role: "toolResult", toolCallId: "call-1", content: [says("晴")] };
  const outside = {
    role: "user",
    content: [
      says(
        "<himawari-context>\n时间\n</himawari-context>\n\n<outside-events>\n新邮件\n</outside-events>",
      ),
    ],
  };
  const silent = [turn(), answer(thinks, looks), found, answer(says("不用带伞"))];
  const spoken = [turn(), answer(thinks, says("我查下天气。"), looks), found, answer(says("晴"))];

  it("reminds while the conversation still shows a round that used a tool without a word", () => {
    expect(speakFirstReminder([...silent, ...spoken])).toContain("先用一句短话说你去做什么");
  });

  it("does not make later rounds attach their material again", () => {
    const reminder = speakFirstReminder(silent) ?? "";
    const [message] = turn(agenda).content;
    const text = message?.text.replace(
      "\n</himawari-context>",
      `\n${reminder}\n</himawari-context>`,
    );
    expect(text).toContain(reminder);
    expect(
      materialToAttach([agenda], [{ role: "user", content: [{ type: "text", text }] }], TIME_ZONE),
    ).toEqual([]);
  });

  it.each([
    ["every round spoke first", spoken],
    ["nothing needed a tool", [turn(), answer(thinks, says("你好"))]],
    ["the tool came after the answer", [turn(), answer(says("好的")), answer(looks), found]],
    ["only an outside event was handled quietly", [...spoken, outside, answer(looks), found]],
    [
      "the silent round was summarized away",
      [...silent, { role: "compactionSummary", summary: "聊过天气", tokensBefore: 1 }, ...spoken],
    ],
  ])("REVERSE: says nothing when %s", (_name, history) => {
    expect(speakFirstReminder(history)).toBeUndefined();
  });
});
