import { expect, it } from "vitest";
import { productionOpeningWords } from "../src/production-opening-words.js";

type Options = Parameters<typeof productionOpeningWords>[0];
const REQUEST = { runId: "run" } as Parameters<
  NonNullable<ReturnType<typeof productionOpeningWords>>["covered"]
>[0];
const SAID = "东门那家有货，西门那家我再核对一下。";
const ANSWER = "两家都有货，西门便宜 10 元。";

function verdicts(options: { viaCall?: boolean; fails?: boolean; configured?: boolean } = {}) {
  const asked: unknown[] = [];
  const failures: unknown[] = [];
  const words = productionOpeningWords({
    judge: {
      settings: () =>
        options.configured === false
          ? undefined
          : { modelRef: "judge", minConfidence: 900, timeoutMs: 4000 },
      judge: async (request: { data: unknown }) => {
        asked.push(request.data);
        if (options.fails) throw new Error("JUDGMENT_TIMED_OUT");
        return { choice: "covered", confidence: 950 };
      },
    } as unknown as Options["judge"],
    source: {
      read: async () => ({ viaCall: options.viaCall ?? false }),
    } as unknown as Options["source"],
    onFailure: (error) => void failures.push(error),
  });
  return { words, asked, failures };
}

it("[ADR-0390] compares what was said on the way with the written answer", async () => {
  const { words, asked } = verdicts();
  expect(await words?.covered(REQUEST, SAID, ANSWER)).toBe(true);
  expect(asked).toEqual([{ said: SAID, answer: ANSWER }]);
});

it("[ADR-0390] REVERSE: on a call, with a key in the answer, or when the judge fails, the words stay", async () => {
  const call = verdicts({ viaCall: true });
  expect(await call.words?.covered(REQUEST, SAID, ANSWER)).toBe(false);
  expect(call.asked).toEqual([]);
  const secret = verdicts();
  const key = ["sk", "proj", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6"].join("-");
  expect(await secret.words?.covered(REQUEST, SAID, `新的钥匙是 ${key}`)).toBe(false);
  expect(secret.asked).toEqual([]);
  const failing = verdicts({ fails: true });
  expect(await failing.words?.covered(REQUEST, SAID, ANSWER)).toBe(false);
  expect(failing.failures).toHaveLength(1);
  expect(verdicts({ configured: false }).words).toBeUndefined();
});
