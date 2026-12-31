import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LookAgain } from "../src/look-again.ts";

const START = Date.parse("2026-12-31T06:35:39.000Z");
let clockBehindMs = 0;
let looks: string[] = [];
let again: LookAgain;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  clockBehindMs = 0;
  looks = [];
  const now = () => new Date(Date.now() - clockBehindMs).toISOString();
  again = new LookAgain({ now, look: () => looks.push(now()) });
});

afterEach(() => vi.useRealTimers());

const in15Minutes = new Date(START + 15 * 60_000).toISOString();

it("[I-261231-3tpp] 闹钟比时钟早响了千分之一秒：没到点就再等，到点一定看一次", () => {
  again.at(in15Minutes);
  clockBehindMs = 1;
  vi.advanceTimersByTime(15 * 60_000);
  expect(looks).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(looks).toEqual([in15Minutes]);
});

it("[I-261231-3tpp] 要等好几天的（每周额度），到点也会看，不是过一天看一眼就算完", () => {
  const nextWeek = new Date(START + 5 * 24 * 60 * 60_000).toISOString();
  again.at(nextWeek);
  vi.advanceTimersByTime(5 * 24 * 60 * 60_000 - 1);
  expect(looks).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(looks).toEqual([nextWeek]);
});

it("反向：同一个时刻说了几遍也只看一次，没说过的不看", () => {
  vi.advanceTimersByTime(60_000);
  expect(looks).toEqual([]);
  again.at(in15Minutes);
  again.at(in15Minutes);
  vi.advanceTimersByTime(60 * 60_000);
  expect(looks).toHaveLength(1);
});
