import { describe, expect, it, vi } from "vitest";
import { PhoneCallsLive, type PhoneCommitment, type PhoneLiveCall } from "../src/index.js";

const offer: PhoneCommitment = {
  date: "2027-01-16",
  time: "20:30",
  people: 2,
  yenPerPerson: null,
  otherTerms: null,
};
const question = { offer, shopSaid: "20時半なら空いております。" };

function fixture() {
  const failures: unknown[] = [];
  let ids = 0;
  const live = new PhoneCallsLive({
    clock: { now: () => "2027-01-10T03:00:00.000Z" },
    newId: () => `question-${++ids}`,
    onFailure: (error) => failures.push(error),
  });
  const seen: (PhoneLiveCall | null)[] = [];
  return { live, failures, seen, watch: () => live.watch("call", (view) => seen.push(view)) };
}

describe("[ADR-0402] watching a call from the App", () => {
  it("shows a watcher where the call stands, every change after that, and that it is over", () => {
    const { live, seen, watch } = fixture();
    const call = live.begin("call", "鮨みなと");
    call.onStage("dialing");
    watch();
    expect(seen).toMatchObject([{ shop: "鮨みなと", stage: "dialing", talkingSince: null }]);
    call.onStage("talking");
    call.onSaid([{ speaker: "shop", words: "はい。" }]);
    expect(seen.at(-1)).toMatchObject({
      stage: "talking",
      talkingSince: "2027-01-10T03:00:00.000Z",
      said: [{ speaker: "shop", words: "はい。" }],
    });
    expect(live.calls()).toHaveLength(1);
    call.over();
    expect(seen.at(-1)).toBeNull();
    expect(live.calls()).toEqual([]);
  });

  it("counts the owner as watching only while a screen is open", () => {
    const { live, watch } = fixture();
    const { owner } = live.begin("call", "鮨みなと");
    expect(owner.watching()).toBe(false);
    const close = watch();
    const closeOther = live.watch("another call", () => undefined);
    expect(owner.watching()).toBe(true);
    close();
    close();
    expect(owner.watching()).toBe(false);
    closeOther();
  });

  it("puts the question on the screen with its deadline, and takes one answer to that question only", async () => {
    const { live, seen, watch } = fixture();
    const { owner } = live.begin("call", "鮨みなと");
    watch();
    const { signal } = new AbortController();
    const answer = owner.ask(question, { mostMs: 20_000, signal });
    expect(seen.at(-1)?.question).toEqual({
      ...question,
      id: "question-1",
      answerBy: "2027-01-10T03:00:20.000Z",
    });
    expect(live.answer("call", "question-0", true)).toBe(false);
    expect(live.answer("other", "question-1", true)).toBe(false);
    expect(live.answer("call", "question-1", true)).toBe(true);
    expect(live.answer("call", "question-1", false)).toBe(false);
    expect(await answer).toBe(true);
    expect(seen.at(-1)?.question).toBeNull();
  });

  it("takes the question away when it is too late to answer", async () => {
    const { live, seen, watch } = fixture();
    const { owner } = live.begin("call", "鮨みなと");
    watch();
    const wait = new AbortController();
    const answer = owner.ask(question, { mostMs: 20_000, signal: wait.signal });
    wait.abort();
    await expect(answer).rejects.toBeDefined();
    expect(seen.at(-1)?.question).toBeNull();
    expect(live.answer("call", "question-1", true)).toBe(false);
  });

  it("keeps the call going when a screen cannot be written to", () => {
    const { live, failures } = fixture();
    const call = live.begin("call", "鮨みなと");
    const watcher = vi.fn();
    watcher
      .mockImplementationOnce(() => undefined)
      .mockImplementation(() => {
        throw new Error("SCREEN_GONE");
      });
    live.watch("call", watcher);
    expect(() => call.onStage("ringing")).not.toThrow();
    expect(failures).toEqual([new Error("SCREEN_GONE")]);
  });
});
