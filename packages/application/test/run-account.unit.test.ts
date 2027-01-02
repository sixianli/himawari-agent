import { createAgentId, createOwnerId, createRunId } from "@himawari-agent/domain";
import { describe, expect, it } from "vitest";
import { phoneErrandTold } from "../src/services/phone-errand.js";
import {
  joinedWords,
  OWNER_TELL_TOOL_NAME,
  RESULTS_NOT_TOLD,
  RETAINED_RESULT_CHARACTERS,
  RunAccount,
  RunAccountReader,
  saidInMessage,
} from "../src/services/run-account.js";
import { stoppedByErrorSentence } from "../src/services/run-ending-words.js";

const text = (value: string) => ({ type: "text", text: value });
const call = (id: string, name = "browser", args: Record<string, unknown> = {}) => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});
const tell = (id: string, value: string) => call(id, OWNER_TELL_TOOL_NAME, { text: value });
const reply = (timestamp: number, content: readonly unknown[], stopReason = "toolUse") => ({
  role: "assistant",
  timestamp,
  stopReason,
  content,
});
const result = (toolCallId: string, errorCode: string | null = null) => ({
  role: "toolResult",
  toolCallId,
  isError: errorCode !== null,
  details: { productOutcome: errorCode === null ? "succeeded" : "failed", errorCode },
});
const accountOf = (...messages: readonly unknown[]) => {
  const account = new RunAccount();
  for (const message of messages) account.observe(message);
  return account;
};

describe("[I-261223-74o2] the account of one run: what was said and what is still untold", () => {
  it("must tell first once a step has finished since Himawari last spoke, whatever the step's outcome", () => {
    expect(accountOf(reply(1, [call("a")])).mustTellFirst).toBe(false);
    expect(accountOf(reply(1, [call("a")]), result("a")).mustTellFirst).toBe(true);
    expect(accountOf(reply(1, [call("a")]), result("a", "TIMEOUT")).mustTellFirst).toBe(true);
  });

  it("[reverse] needs nothing told when no step finished, when it has just spoken, or when only a search for tools ran", () => {
    expect(accountOf().mustTellFirst).toBe(false);
    expect(
      accountOf(reply(1, [call("a")]), result("a"), reply(2, [tell("t", "没货"), call("b")]))
        .mustTellFirst,
    ).toBe(false);
    expect(
      accountOf(reply(1, [call("a")]), result("a"), reply(2, [text("没货"), call("b")]))
        .mustTellFirst,
    ).toBe(false);
    expect(accountOf(reply(1, [call("a", "tool_search")]), result("a")).mustTellFirst).toBe(false);
  });

  it("[reverse] does not count a step handed back undone, to be asked again with a card or other words, as a result", () => {
    const told = [reply(1, [call("a")]), result("a"), reply(2, [text("没货"), call("b")])];
    const refused = { ...result("b", "OUTBOUND_CONTENT_RETURNED") };
    expect(accountOf(...told, result("b", "BROWSER_CARD_WANTED")).mustTellFirst).toBe(false);
    expect(
      accountOf(...told, { ...refused, details: { ...refused.details, refused: true } })
        .mustTellFirst,
    ).toBe(false);
    expect(
      accountOf(reply(1, [call("a"), call("b")]), result("a"), result("b", "BROWSER_CARD_WANTED"))
        .mustTellFirst,
    ).toBe(true);
    expect(accountOf(...told, result("b", "BROWSER_TIMEOUT")).mustTellFirst).toBe(true);
  });

  it("[I-270102-wtfv] knows from the phone's own result that the last tap was left to the owner", () => {
    const back = (evidence: Record<string, unknown>) => ({
      ...result("a"),
      content: [text(JSON.stringify({ done: true, evidence, note: "看完了 {再说}" }))],
    });
    const stepsAfter = (message: unknown, name = "device_action") =>
      accountOf(reply(1, [call("a", name)]), message).steps.map(({ leftToOwner }) => leftToOwner);
    const ready = phoneErrandTold({ done: { stopped: "ready_to_pay", words: "乙店 4.3 元" } });
    expect(stepsAfter(back(ready))).toEqual([true]);
    expect(stepsAfter(back(ready), "browser_open")).toEqual([undefined]);
    expect(stepsAfter(back(phoneErrandTold({ done: { stopped: "boardGone" } })))).toEqual([
      undefined,
    ]);
    expect(stepsAfter(result("a"))).toEqual([undefined]);
  });

  it("counts a subthread's word to the main conversation as told", () => {
    expect(
      accountOf(
        reply(1, [call("a")]),
        result("a"),
        reply(2, [call("n", "main_thread_notify", { text: "没货" })]),
        result("n"),
      ).untold,
    ).toBe(false);
  });

  it("[ADR-0400] keeps what a subthread passed on to the main conversation apart from its own answer", () => {
    const account = accountOf(
      reply(1, [text("查到了。"), call("n", "main_thread_notify", { text: "三家都没货。" })]),
      result("n"),
    );
    expect(joinedWords(account.answered)).toBe("查到了。");
    expect(joinedWords(account.reported)).toBe("查到了。\n\n三家都没货。");
  });

  it("holds a stop only once: asked again in silence it goes through, and after another finished step it holds again", () => {
    const messages = [
      reply(1, [call("a")]),
      result("a"),
      reply(2, [call("stop-1")]),
      result("stop-1", RESULTS_NOT_TOLD),
    ];
    const held = accountOf(...messages);
    expect(held.mustTellFirst).toBe(false);
    expect(held.untold).toBe(true);
    expect(accountOf(...messages, reply(3, [call("stop-2")])).mustTellFirst).toBe(false);
    expect(accountOf(...messages, reply(3, [call("b")]), result("b")).mustTellFirst).toBe(true);
  });

  it("[I-270102-p4lj] knows a held step was never asked again when the run only said so, and forgets it once it is asked again or another step follows", () => {
    const held = [
      reply(1, [call("a")]),
      result("a"),
      reply(2, [call("stop-1")]),
      result("stop-1", RESULTS_NOT_TOLD),
    ];
    const said = reply(3, [text("等你接手。")], "stop");
    expect(accountOf(...held, said).heldStepDropped).toBe(true);
    expect(accountOf(...held, reply(3, [text("等你接手。"), call("stop-2")])).heldStepDropped).toBe(
      false,
    );
    expect(accountOf(...held, reply(3, [call("b")]), result("b"), said).heldStepDropped).toBe(
      false,
    );
    expect(accountOf(reply(1, [call("a")]), result("a"), said).heldStepDropped).toBe(false);
  });

  it("lets every stop in one reply share the one reminder", () => {
    const account = accountOf(
      reply(1, [call("a")]),
      result("a"),
      reply(2, [call("stop-1"), call("read-2"), call("stop-2")]),
      result("stop-1", RESULTS_NOT_TOLD),
      result("read-2"),
    );
    expect(account.mustTellFirst).toBe(false);
  });

  it("keeps all the words in the order they were said, counts a replayed reply once, and drops held steps from the list", () => {
    const paused = reply(2, [text("先说这些。"), tell("t", "前三家都没货。"), call("b")]);
    const account = accountOf(
      reply(1, [text("我去看五个网站。"), call("a"), call("stop")]),
      result("a"),
      result("stop", RESULTS_NOT_TOLD),
      paused,
      paused,
      result("t"),
      result("b", "TIMEOUT"),
      reply(3, [text("都看完了。")], "stop"),
    );
    expect(joinedWords(account.answered)).toBe(
      "我去看五个网站。\n\n先说这些。\n\n前三家都没货。\n\n都看完了。",
    );
    expect(account.steps.map(({ toolCallId, outcome }) => [toolCallId, outcome])).toEqual([
      ["a", "succeeded"],
      ["b", "failed"],
    ]);
  });

  it("keeps two answers written in the same millisecond apart, and still counts one of them once when it is replayed", () => {
    const first = reply(1, [text("美国的新闻。")], "stop");
    const second = reply(1, [text("中国的新闻。")], "stop");
    expect(joinedWords(accountOf(first, second, second).answered)).toBe(
      "美国的新闻。\n\n中国的新闻。",
    );
  });

  it("keeps a half-written last reply for a stopped run, never for a finished answer", () => {
    const account = accountOf(
      reply(1, [text("前三家都没货。"), call("a")]),
      reply(2, [text("第四家正在")], "aborted"),
    );
    expect(joinedWords(account.said)).toBe("前三家都没货。\n\n第四家正在");
    expect(joinedWords(account.answered)).toBe("前三家都没货。");
  });

  it("joins text pieces of one block as they are and separates them from told words", () => {
    expect(saidInMessage([text("前三"), text("家"), tell("t", "没货"), text("继续")])).toBe(
      "前三家\n\n没货\n\n继续",
    );
    expect(saidInMessage("not a list")).toBe("");
  });
});

describe("[I-261223-74o2] the sentence that says where an error stopped the run", () => {
  const step = (activity: string, outcome: "succeeded" | "failed" | "unfinished", index = 0) => ({
    toolCallId: `${activity}-${index}`,
    name: "browser",
    arguments: { activity },
    outcome,
  });

  it("names the step it stopped at, what is done and what did not work, in the owner's language", () => {
    const steps = [
      step("看 A 站", "succeeded"),
      step("看 B 站", "failed"),
      step("看 C 站", "unfinished"),
    ];
    expect(stoppedByErrorSentence(steps, "zh-CN")).toBe(
      "这件事做到「看 C 站」这一步时出错，停下了。已经做完：看 A 站。没做成：看 B 站。",
    );
    expect(stoppedByErrorSentence(steps, "en")).toBe(
      "An error stopped this at “看 C 站”. Finished: 看 A 站. Didn’t work: 看 B 站.",
    );
    expect(stoppedByErrorSentence(steps, "ja")).toBe(
      "「看 C 站」のところでエラーが起き、止まりました。終わったこと：看 A 站。できなかったこと：看 B 站。",
    );
  });

  it("does not list a step as failed when a later try worked, and says how many there were when it names only the latest", () => {
    expect(
      stoppedByErrorSentence([step("看 A 站", "failed"), step("看 A 站", "succeeded", 1)], "zh-CN"),
    ).toBe("这件事做到这里出错，停下了。已经做完：看 A 站。");
    const many = Array.from({ length: 12 }, (_, index) =>
      step(`看第 ${index + 1} 家`, "succeeded"),
    );
    expect(stoppedByErrorSentence(many, "zh-CN")).toBe(
      "这件事做到这里出错，停下了。已经做完 12 步，最近的是：看第 5 家、看第 6 家、看第 7 家、看第 8 家、看第 9 家、看第 10 家、看第 11 家、看第 12 家。",
    );
  });

  it("[reverse] says nothing when the run never took a step", () => {
    expect(stoppedByErrorSentence([], "zh-CN")).toBe("");
  });
});

describe("[I-261223-74o2] reading the account back from what was stored", () => {
  function stored(messages: readonly unknown[]) {
    const payloads = new Map<string, unknown>();
    const events = messages.map((message, index) => {
      const role = (message as { role: string }).role;
      payloads.set(`message:${index}`, message);
      payloads.set(`envelope:${index}`, {
        phase: "ended",
        role,
        payloadRef: `message:${index}`,
      });
      return {
        sequence: index + 1,
        eventType: "runtime.message",
        payloadRef: `envelope:${index}`,
      };
    });
    const reads: number[] = [];
    const reader = new RunAccountReader({
      ownerId: createOwnerId("owner"),
      agentId: createAgentId("agent"),
      trace: {
        readRun: async (_runId, after, limit) => {
          reads.push(after);
          return events.filter(({ sequence }) => sequence > after).slice(0, limit) as never;
        },
      },
      payloads: {
        get: async (ref) =>
          (payloads.has(ref)
            ? { ref, contentType: "application/json", dataClassification: "private" }
            : undefined) as never,
      },
      protector: {
        unprotect: async ({ payload }) =>
          new TextEncoder().encode(JSON.stringify(payloads.get(payload.ref))),
      },
    });
    const add = (message: unknown, marks: Record<string, unknown> = {}) => {
      const index = events.length;
      payloads.set(`message:${index}`, message);
      payloads.set(`envelope:${index}`, {
        phase: "ended",
        role: (message as { role: string }).role,
        payloadRef: `message:${index}`,
        ...marks,
      });
      events.push({
        sequence: index + 1,
        eventType: "runtime.message",
        payloadRef: `envelope:${index}`,
      });
    };
    return { reader, reads, add };
  }

  it("rebuilds the same account after a restart and only reads what is new the next time", async () => {
    const f = stored([
      reply(1, [text("我去看。"), call("a", "browser", { activity: "看 A 站" })]),
      result("a"),
    ]);
    const runId = createRunId("run-errand");
    const first = await f.reader.read(runId);
    expect(joinedWords(first.said)).toBe("我去看。");
    expect(first.untold).toBe(true);
    expect(first.steps[0]?.arguments).toEqual({ activity: "看 A 站" });
    f.add(reply(2, [tell("t", "A 站没货。")]));
    const second = await f.reader.read(runId);
    expect(joinedWords(second.said)).toBe("我去看。\n\nA 站没货。");
    expect(second.untold).toBe(false);
    expect(f.reads).toEqual([0, 2]);
    f.reader.forget(runId);
    await f.reader.read(runId);
    expect(f.reads.at(-1)).toBe(0);
  });

  it("keeps what each step gave back, with the middle of a long one left out, the same after a restart", async () => {
    const long = `开头${"字".repeat(RETAINED_RESULT_CHARACTERS)}结尾`;
    const messages = [
      reply(1, [call("a", "write", { path: "sea-merge.html" }), call("b"), call("c")]),
      { ...result("a"), content: [text("已写好 sea-merge.html，11752 字节")] },
      { ...result("b", "TIMEOUT"), content: [text(long)] },
    ];
    const live = accountOf(...messages).stepsWithResults;
    expect(live.map(({ name, outcome }) => [name, outcome])).toEqual([
      ["write", "succeeded"],
      ["browser", "failed"],
      ["browser", "unfinished"],
    ]);
    expect(live[0]?.result).toBe("已写好 sea-merge.html，11752 字节");
    expect(live[1]?.result).toHaveLength(RETAINED_RESULT_CHARACTERS);
    expect(live[1]?.result).toMatch(/^开头字+\n…\n字+结尾$/u);
    expect(live[2]?.result).toBe("");
    const f = stored(messages);
    expect((await f.reader.read(createRunId("run-game"))).stepsWithResults).toEqual(live);
  });

  it("[ADR-0400] leaves out words the owner was never shown, and counts them once they are shown", async () => {
    const f = stored([reply(1, [text("没查到。")], "stop")]);
    const runId = createRunId("run-news");
    const words = reply(2, [text("我想不出别的路。")], "stop");
    f.add(words, { unshown: true });
    expect(joinedWords((await f.reader.read(runId)).answered)).toBe("没查到。");
    f.add(words);
    expect(joinedWords((await f.reader.read(runId)).answered)).toBe("没查到。\n\n我想不出别的路。");
  });
});

describe("[ADR-0390] the words said before a step", () => {
  const looking = reply(1, [text("我先查一下日程"), call("a")]);
  const lookingOn = reply(2, [text("再看下路况"), call("b")]);
  const answer = reply(3, [text("下午三点有牙医")], "stop");
  const withdrawAll = (account: RunAccount) => {
    for (const words of account.saidBeforeSteps) account.withdraw(words);
  };

  it("are kept apart from the answer, and once withdrawn leave it standing alone", () => {
    const account = accountOf(looking, result("a"), lookingOn, result("b"), answer);
    expect(account.saidBeforeSteps).toEqual([
      { timestamp: 1, text: "我先查一下日程" },
      { timestamp: 2, text: "再看下路况" },
    ]);
    const [first] = account.saidBeforeSteps;
    if (first) account.withdraw(first);
    expect(joinedWords(account.answered)).toBe("再看下路况\n\n下午三点有牙医");
    withdrawAll(account);
    expect(joinedWords(account.answered)).toBe("下午三点有牙医");
    expect(joinedWords(account.said)).toBe("下午三点有牙医");
    expect(joinedWords(account.reported)).toBe("我先查一下日程\n\n再看下路况\n\n下午三点有牙医");
  });

  it("[I-261231-ik1j] count as well when the step is only looking for a tool", () => {
    const account = accountOf(
      reply(1, [text("我找一下能不能直接放出授权卡"), call("a", "tool_search")]),
      result("a"),
      answer,
    );
    expect(account.saidBeforeSteps).toEqual([
      { timestamp: 1, text: "我找一下能不能直接放出授权卡" },
    ]);
    withdrawAll(account);
    expect(joinedWords(account.answered)).toBe("下午三点有牙医");
  });

  it("[reverse] are never withdrawn when nothing else was said", () => {
    const account = accountOf(looking, result("a"));
    withdrawAll(account);
    expect(joinedWords(account.answered)).toBe("我先查一下日程");
  });

  it("[reverse] do not count when told on purpose, or when no step follows", () => {
    expect(accountOf(reply(1, [tell("t", "没货"), call("a")])).saidBeforeSteps).toEqual([]);
    expect(accountOf(reply(1, [text("好"), call("a", "reply_skip")])).saidBeforeSteps).toEqual([]);
    expect(accountOf(answer).saidBeforeSteps).toEqual([]);
  });
});
