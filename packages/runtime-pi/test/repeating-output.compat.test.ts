import { expect, it } from "vitest";
import { FIRST_LOOK, goesRoundInCircles } from "../src/repeating-output.js";

const WORDS = [
  ..."Tool Now Ok Emit Now Final Go Tool Now Stop Emit Now Send Invoke".split(" "),
  ..."Now Go Tool Now End Switch Now Emit Go Invoke Now Stop Send".split(" "),
];
const circles = (characters: number) => {
  let text = "";
  for (let at = 1; text.length < characters; at += 1)
    text += `${WORDS[at % WORDS.length]}. ${at}\n\n...\n\n`;
  return text.slice(0, characters);
};
const places = "东京 大阪 京都 名古屋 札幌 福冈 神户 横滨 仙台 广岛".split(" ");
const skies = ["晴", "多云", "小雨", "阴", "大风"];
const pick = (from: readonly string[], seed: number) =>
  from[Math.floor(Math.abs(Math.sin(seed) * 10_000)) % from.length];
const lines = (line: (at: number) => string) => Array.from({ length: 400 }, (_, at) => line(at));

it("[I-261231-h6ak] knows words that keep going round, also when a number counts up in them", () => {
  expect(goesRoundInCircles(circles(FIRST_LOOK))).toBe(true);
  expect(goesRoundInCircles("我去查一下。".repeat(600))).toBe(true);
  expect(goesRoundInCircles(`开头是正常的话。${circles(FIRST_LOOK)}`)).toBe(true);
});

it("[I-261231-h6ak] REVERSE: leaves long lists, number tables and code alone", () => {
  for (const written of [
    lines((at) => `${at + 1}. ${pick(places, at)}：${pick(skies, at * 7)}，最高 ${at % 31} 度`),
    lines((at) => `| ${at} | ${(at * 37) % 991} | ${(at * 91) % 9973} |`),
    ["```", ...lines((at) => `${at},${(at * 37) % 991},${(at * 91) % 9973}`)],
  ])
    expect(goesRoundInCircles(written.join("\n").slice(0, FIRST_LOOK))).toBe(false);
  expect(goesRoundInCircles("哈".repeat(200))).toBe(false);
});
