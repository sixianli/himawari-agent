import { fixedTimeZone } from "@himawari-agent/application";
import {
  CONVERSATION_RECALL_HEADER,
  CONVERSATION_RECALL_MORE,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import {
  type ConversationLine,
  type ConversationTurnHit,
  conversationRecallText,
  conversationRecallTokens,
  recalledTokens,
} from "../src/index.js";

const LIMIT = conversationRecallTokens(1_000_000);

function line(sequence: number, role: ConversationLine["role"], text: string): ConversationLine {
  return {
    messageId: `message-${sequence}`,
    sequence,
    role,
    committedAt: new Date(Date.UTC(2026, 10, 1, 0, sequence)).toISOString(),
    dataClassification: "private",
    text,
  };
}

function hit(
  sequence: number,
  asked: string,
  answered: string,
  around: Pick<ConversationTurnHit, "before" | "after"> = {},
): ConversationTurnHit {
  const lines = [line(sequence, "owner", asked), line(sequence + 1, "agent", answered)];
  return {
    turn: {
      id: `turn:main:${sequence}`,
      threadId: "main",
      firstSequence: sequence,
      lastSequence: sequence + 1,
      startedAt: lines[0]?.committedAt,
      endedAt: lines[1]?.committedAt,
    },
    lines,
    score: 1,
    ...around,
  } as unknown as ConversationTurnHit;
}

const shown = (hits: readonly ConversationTurnHit[], maximumTokens = LIMIT) =>
  conversationRecallText(hits, { maximumTokens, timeZone: fixedTimeZone("Asia/Tokyo") })?.text ??
  "";
const more = (sequence: number) =>
  renderPrompt(CONVERSATION_RECALL_MORE, { sequence: String(sequence) });
const longAnswer = (topic: string) =>
  `${topic}分三步走。${"先把要带的东西列出来，再核对时间。".repeat(20)}${topic}的最后一句。`;
const longQuestion = (topic: string) =>
  `${topic}怎么安排？${"我想把每一步都问清楚，别漏掉。".repeat(20)}${topic}就问到这里。`;

describe("[ADR-0406-D1] 找回的旧对话：用户的话全留，长回答只留开头", () => {
  const closest = hit(1, longQuestion("搬家"), longAnswer("搬家"));
  const second = hit(11, longQuestion("体检"), longAnswer("体检"));

  it("最相关的一段连回答都给全文，其余的长回答只给开头，并写明从第几条打开", () => {
    const text = shown([closest, second]);
    expect(text).toContain(longAnswer("搬家"));
    expect(text).not.toContain(more(2));
    expect(text).toContain("你：体检分三步走。");
    expect(text).not.toContain("体检的最后一句");
    expect(text).toContain(more(12));
  });

  it("用户的话再长也一字不少", () => {
    const text = shown([closest, second]);
    expect(text).toContain(longQuestion("搬家"));
    expect(text).toContain(longQuestion("体检"));
  });

  it("反向：短回答照原样给，不加“后面还有”", () => {
    const text = shown([closest, hit(11, "体检几点", "上午九点，空腹去。")]);
    expect(text).toContain("你：上午九点，空腹去。");
    expect(text).not.toContain(more(12));
  });

  it("最相关那段又是另一段的前后文时，先出现的那处给的也是全文", () => {
    const text = shown([closest, hit(-1, "周末做什么", "先收拾屋子。", { after: closest.lines })]);
    expect(text).toContain(longAnswer("搬家"));
    expect(text.split("搬家的最后一句")).toHaveLength(2);
    expect(text).not.toContain(more(2));
  });

  it("前后各一轮里的长回答也只给开头", () => {
    const text = shown([{ ...closest, after: second.lines }]);
    expect(text).toContain(more(12));
    expect(text).not.toContain("体检的最后一句");
  });
});

describe("[ADR-0412-D7] 每一段旧对话各自带着真正附出去的那段字", () => {
  const turnsOf = (hits: readonly ConversationTurnHit[]) =>
    conversationRecallText(hits, { maximumTokens: LIMIT, timeZone: fixedTimeZone("Asia/Tokyo") })
      ?.turns ?? [];

  it("每段只有自己的内容，拼起来就是附给主模型的正文", () => {
    const hits = [
      hit(1, longQuestion("搬家"), longAnswer("搬家")),
      hit(11, "体检几点", longAnswer("体检")),
    ];
    const [moving, checkup] = turnsOf(hits).map(({ text }) => text);
    expect(moving).toContain(longAnswer("搬家"));
    expect(moving).not.toContain("体检");
    expect(checkup).toContain("用户：体检几点");
    expect(checkup).not.toContain("体检的最后一句");
    expect(shown(hits).endsWith([moving, checkup].join("\n\n"))).toBe(true);
  });

  it("反向：整段都已经随另一段附过的，不再带字", () => {
    const later = hit(11, "体检几点", "上午九点。");
    const texts = turnsOf([{ ...hit(1, "搬家怎么安排", "分三步走。"), after: later.lines }, later]);
    expect(texts.map(({ text }) => text.length > 0)).toEqual([true, false]);
  });
});

describe("[ADR-0406-D2] 一轮最多附 9,000 token，中文英文一样算", () => {
  const many = (asked: string, answered: string) =>
    Array.from({ length: 400 }, (_, index) =>
      hit(index * 2 + 1, `${index} ${asked}`, `${index} ${answered}`),
    );

  it.each([
    ["中文", "明天去哪里吃饭比较好，顺便看看天气".repeat(4), "去河边那家。".repeat(60)],
    [
      "英文",
      "Where should we eat tomorrow and what is the weather like ".repeat(6),
      "The place by the river is quiet and opens at six. ".repeat(40),
    ],
  ])("%s附满也不超过上限，而且真的用到了大半", (_name, asked, answered) => {
    const text = shown(many(asked, answered));
    expect(recalledTokens(text)).toBeLessThanOrEqual(9_000);
    expect(recalledTokens(text)).toBeGreaterThan(7_000);
  });

  it("放不下时先不附最不相关的", () => {
    const hits = many("明天去哪里吃饭比较好，顺便看看天气".repeat(4), "去河边那家。".repeat(60));
    const text = shown(hits, 2_000);
    expect(text).toContain("用户：0 明天");
    expect(text).not.toContain("用户：399 明天");
  });

  it("最相关那段的回答自己就超过上限时，退成只给开头，用户的话还在", () => {
    const text = shown([hit(1, "把整本手册念一遍", "手册内容。".repeat(4_000))]);
    expect(text).toContain("用户：把整本手册念一遍");
    expect(text).toContain(more(2));
    expect(recalledTokens(text)).toBeLessThanOrEqual(9_000);
  });

  it("窗口小的模型不超过窗口的 2%，窗口再大也不变多", () => {
    expect(conversationRecallTokens(128_000)).toBe(2_560);
    expect(conversationRecallTokens(1_000_000)).toBe(9_000);
    expect(conversationRecallTokens(4_000_000)).toBe(9_000);
    expect(conversationRecallTokens(undefined)).toBe(9_000);
  });
});

describe("[ADR-0406-D4] 附的那段话开头说清哪里不全、怎么看全文", () => {
  it("写明用户的话是全文、长回答只有开头、要细节先打开", () => {
    expect(CONVERSATION_RECALL_HEADER.text).toContain("用户的话都是全文");
    expect(CONVERSATION_RECALL_HEADER.text).toContain("后面还有");
    expect(CONVERSATION_RECALL_HEADER.text).toContain("读了全文再答，不凭开头猜");
  });
});
