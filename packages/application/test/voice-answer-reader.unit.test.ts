import { VoiceAnswerReader } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";

const REST = "……剩下的写在聊天里了。";

function reads(...soFar: readonly string[]): string[] {
  const reader = new VoiceAnswerReader(REST);
  return soFar.map((text) => reader.writing("one", text, false));
}

describe("[I-261229-diyc] 回答边写边念", () => {
  it("只念写完整的句子，每句只念一次", () => {
    expect(
      reads("周", "周六有", "周六有展。门", "周六有展。门票两千", "周六有展。门票两千。要"),
    ).toEqual(["", "", "周六有展。", "", "门票两千。"]);
  });

  it("[ADR-0428-D2] 一句写完了，后面接着什么还不知道时先不念；接着往下写，或者这段写完了，才念", () => {
    expect(reads("停了。", "停了。\n", "（不出声。）", "停了。……")).toEqual(["", "", "", ""]);
    const reader = new VoiceAnswerReader(REST);
    expect(reader.writing("one", "停了。", false)).toBe("");
    expect(reader.writing("one", "停了。", true)).toBe("停了。");
    expect(reader.writing("one", "停了。还", false)).toBe("");
  });

  it("链接、代码没写完就不念，网址里的问号不算一句", () => {
    expect(reads("看[这里。那", "看[这里。那里](https://a.example/x?y=1)。好")).toEqual([
      "",
      "看这里。那里。",
    ]);
    expect(reads("```\n第一行。\n", "```\n第一行。\n```\n跑完了。好")).toEqual(["", "跑完了。"]);
    expect(reads("见 https://a.example/x?y", "见 https://a.example/x?y=1 。好")).toEqual([
      "",
      "见 。",
    ]);
  });

  it("英文句号后面有空格才算一句，编号和小数不算", () => {
    expect(reads("It is 3.5 degrees. Take", "1. 先")).toEqual(["It is 3.5 degrees.", ""]);
  });

  it("写完后只念剩下的；存下来的字和写的时候差几个符号也认得", () => {
    const reader = new VoiceAnswerReader(REST);
    reader.writing("one", "有**两个**展。第一个", true);
    expect(reader.written("有两个展。第一个是浮世绘")).toEqual({
      partId: "one",
      text: "第一个是浮世绘",
    });
  });

  it("先说的那句不在最后的回答里，就把回答从头念", () => {
    const reader = new VoiceAnswerReader(REST);
    reader.writing("one", "我去查一下。", true);
    expect(reader.written("末班车是零点十分。").text).toBe("末班车是零点十分。");
  });

  it("被打断的那段不再念，打断的是先说的那句就照念答案", () => {
    const cut = new VoiceAnswerReader(REST);
    cut.writing("one", "有两个展。第一个", true);
    cut.stop("one");
    expect(cut.writing("one", "有两个展。第一个是浮世绘。", true)).toBe("");
    expect(cut.written("有两个展。第一个是浮世绘。").text).toBe("");
    expect(cut.stoppedInAnswer).toBe(true);
    const other = new VoiceAnswerReader(REST);
    other.writing("one", "我去查一下。", true);
    other.stop("one");
    expect(other.written("末班车是零点十分。").text).toBe("末班车是零点十分。");
    expect(other.stoppedInAnswer).toBe(false);
  });

  it("[I-261230-cn48] 打断的是先说的那句，后面一段还没写完一句就结束了，也照念后面那段", () => {
    const reader = new VoiceAnswerReader(REST);
    reader.writing("one", "我查查。", true);
    reader.stop("one");
    expect(reader.writing("two", "明天大风", true)).toBe("");
    expect(reader.written("我查查。\n\n明天大风")).toEqual({ partId: "two", text: "明天大风" });
    expect(reader.stoppedInAnswer).toBe(false);
  });

  it("太长的只念前面，补一句剩下的在聊天里，之后不再念", () => {
    const sentence = `${"字".repeat(99)}。`;
    const reader = new VoiceAnswerReader(REST);
    let soFar = "";
    let said = "";
    for (let count = 0; count < 9; count += 1) {
      soFar += sentence;
      said += reader.writing("one", soFar, true);
    }
    said += reader.written(soFar).text;
    expect(said.endsWith(REST)).toBe(true);
    expect(said.split(REST)).toHaveLength(2);
    expect([...said].length).toBeLessThanOrEqual(600 + REST.length);
  });
});
