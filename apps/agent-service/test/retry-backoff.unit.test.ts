import { expect, it } from "vitest";
import { ModelOutageBreaker } from "../src/retry-backoff.js";

const began = Date.parse("2026-12-31T12:52:02.000Z");
const at = (seconds: number) => new Date(began + seconds * 1000).toISOString();
const breaker = () =>
  new ModelOutageBreaker({
    settings: () => ({ firstRetryMs: 60_000, longestRetryMs: 3_600_000 }),
    random: () => 0,
  });
const refusedAt = (model: ModelOutageBreaker, seconds: number) =>
  model.observe({ since: at(0), lastAt: at(seconds), httpStatus: 429, quotaExceeded: false });
const waitedAfter = (model: ModelOutageBreaker, seconds: number) =>
  (Date.parse(model.nextTrialAt() as string) - Date.parse(at(seconds))) / 1000;

const IN_ONE_RUN = [0, 2, 6, 14, 30, 62, 122, 182, 242];

it("[I-261231-3tpp] 一轮里连着被拒 9 次，也只看断了多久：断了 4 分钟就等 5 分钟，不是等一小时", () => {
  const model = breaker();
  for (const seconds of IN_ONE_RUN) refusedAt(model, seconds);
  expect(waitedAfter(model, 242)).toBe(302);
  expect(model.allows(at(543))).toBe(false);
  expect(model.allows(at(544))).toBe(true);
});

it("[I-261231-3tpp] 几处同时在问，和只有一处在问，等的一样久", () => {
  const [one, many] = [breaker(), breaker()];
  refusedAt(one, 0);
  refusedAt(one, 242);
  for (let seconds = 0; seconds <= 242; seconds += 1) refusedAt(many, seconds);
  expect(many.nextTrialAt()).toBe(one.nextTrialAt());
});

it("反向：一直不通，每试一次照旧多等一倍，最多一小时；一通就不等", () => {
  const model = breaker();
  const waits: number[] = [];
  for (let seconds = 0; waits.length < 9; seconds += waits.at(-1) as number) {
    refusedAt(model, seconds);
    waits.push(waitedAfter(model, seconds));
  }
  expect(waits.map((seconds) => seconds / 60)).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60]);
  model.observe(null);
  expect(model.down()).toBe(false);
  expect(model.nextTrialAt()).toBeNull();
  expect(model.allows(at(0))).toBe(true);
});

it("断着的时候重启服务，接着原来的等，不从头打起", () => {
  const before = breaker();
  for (const seconds of IN_ONE_RUN) refusedAt(before, seconds);
  const after = breaker();
  refusedAt(after, 242);
  expect(after.nextTrialAt()).toBe(before.nextTrialAt());
});
