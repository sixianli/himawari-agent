import { expect, it } from "vitest";
import { findAnswersHeldTooLate } from "../../clients/apple/scripts/check-held-answers.mjs";

const fake = (body) => `final class Fake {\n    func send() async {\n${body}\n    }\n}\n`;

it("reports the push fake that said it was called before it could be let go", () => {
  const late = fake(`        let first = lock.withLock { () -> Bool in
            calls += 1
            return calls == 1
        }
        if first {
            await withCheckedContinuation { continuation in
                lock.withLock { held = continuation }
            }
        }`);
  expect(findAnswersHeldTooLate(late)).toEqual([8]);
});

it("accepts a fake that counts and holds under one lock or looks again before it holds", () => {
  const together = fake(`        await withCheckedContinuation { continuation in
            lock.withLock {
                calls += 1
                held = continuation
            }
        }`);
  const looksAgain = fake(`        lock.withLock { opens += 1 }
        await withCheckedContinuation { wait in
            let open = lock.withLock { () -> Bool in
                if released { return true }
                gate = wait
                return false
            }
            if open { wait.resume() }
        }`);
  expect(findAnswersHeldTooLate(together)).toEqual([]);
  expect(findAnswersHeldTooLate(looksAgain)).toEqual([]);
});
