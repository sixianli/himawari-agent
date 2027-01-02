import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = path.resolve(import.meta.dirname, "../..");
const GATE = path.join(ROOT, "scripts/operations/prep-time-gate.mjs");
const registered = JSON.parse(readFileSync(path.join(ROOT, "ci/prep-time-targets.json"), "utf8"));
const LONG_AGO = "2026-01-01T00:00:00Z";
const targets = {
  ...registered,
  countRoundsFrom: LONG_AGO,
  recallPick: { ...registered.recallPick, countRoundsFrom: LONG_AGO },
};
const [owner, background] = targets.groups;
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const HOUR_MS = 3_600_000;
const rounds = (prefix, prep, { count = targets.minimumRounds, hoursAgo = 1 } = {}) =>
  Array.from({ length: count }, (_, index) => ({
    id: `${prefix}${index}`,
    status: "completed",
    created_at: new Date(Date.now() - hoursAgo * HOUR_MS).toISOString(),
    request_ms: prep,
  }));
const spoken = (
  first,
  { count = targets.minimumRounds, tools = 1, before = 0, answer = 9000 } = {},
) =>
  rounds("run:", owner.medianMs, { count }).map((round) => ({
    ...round,
    first_text_ms: first,
    tools,
    tools_before_text: before,
    answer_ms: answer,
  }));

function gate(phases, judged = targets, words = []) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "prep-time-gate-"));
  directories.push(directory);
  const log = path.join(directory, "ops.log");
  writeFileSync(
    log,
    [
      "OPS_FROM main",
      ...phases.map((phase) => `OPS_TIMELINE_PHASE ${JSON.stringify(phase)}`),
      ...words.map((row) => `OPS_TIMELINE_WORDS ${JSON.stringify(row)}`),
      "OPS_DONE run-timeline",
    ].join("\n"),
  );
  const limits = path.join(directory, "targets.json");
  writeFileSync(limits, JSON.stringify(judged));
  const child = spawnSync(process.execPath, [GATE, log, limits], { encoding: "utf8" });
  return { status: child.status, output: child.stdout + child.stderr };
}

describe("中途说的话几秒读到的生产门槛 [ADR-0418] [I-261228-tr1q]", () => {
  const limit = targets.wordsHeardMs;
  const said = (row = {}) => ({
    message: "message:pink",
    job: "run:game",
    meant: "this_job",
    said_at: new Date(Date.now() - HOUR_MS).toISOString(),
    held: false,
    heard_ms: 2100,
    so_far_ms: HOUR_MS,
    job_status: "completed",
    ...row,
  });
  const judged = (...words) => gate(rounds("run:", owner.medianMs), targets, words);

  it("上限和服务器自己用的秒数是同一个", () => {
    const source = readFileSync(
      path.join(ROOT, "packages/application/src/ports/configuration.ts"),
      "utf8",
    );
    const seconds = Number(
      /key: "ownerHeardWithinSeconds".*defaultValue: (\d+)/u.exec(source)?.[1],
    );
    expect(limit).toBe(seconds * 1000);
  });

  it("12 月 27 日那句 47 秒才读到会红，5 秒内读到就过", () => {
    const late = judged(said({ heard_ms: 47_000 }));
    expect(late.status).toBe(1);
    expect(late.output).toContain("WORDS_HEARD_LATE message:pink");
    expect(late.output).toContain("I-261228-tr1q");
    const ok = judged(said(), said({ meant: "job_done", heard_ms: limit }));
    expect(ok.output).toContain("WORDS_HEARD_OK 中途改活的 2 句");
    expect(ok.status).toBe(0);
  });

  it("一直没读到也红；停不下来的那一步、另一件事、那件活自己停了都不算", () => {
    expect(judged(said({ heard_ms: null, job_status: "running" })).status).toBe(1);
    const excused = judged(
      said({ held: true, heard_ms: 60_000 }),
      said({ meant: "something_else", heard_ms: null }),
      said({ meant: "not_sure", heard_ms: null }),
      said({ heard_ms: null, job_status: "cancelled" }),
      said({ heard_ms: null, so_far_ms: 1200, job_status: "running" }),
    );
    expect(excused.output).toContain("WORDS_HEARD_OK");
    expect(excused.status).toBe(0);
  });

  it("表读不出来就红，生产上还没有这张表时只说还没上线", () => {
    expect(judged("ERROR database is malformed").status).toBe(1);
    const before = judged("ERROR no such table: owner_word_receipts");
    expect(before.output).toContain("WORDS_HEARD_NOT_DEPLOYED");
    expect(before.status).toBe(0);
  });
});

describe("回答前准备时间的生产门槛", () => {
  it("两类轮次都在上限以内时通过", () => {
    const result = gate([
      ...rounds("run:", owner.medianMs),
      ...rounds("run:inbox:", background.medianMs),
    ]);
    expect(result.output).toContain(`PREP_TIME_OK ${owner.name}`);
    expect(result.output).toContain(`PREP_TIME_OK ${background.name}`);
    expect(result.status).toBe(0);
  });

  it("只有后台轮变慢时红，而且说清是哪一类", () => {
    const result = gate([
      ...rounds("run:", owner.medianMs),
      ...rounds("run:inbox:", background.medianMs + 1),
    ]);
    expect(result.output).toContain(`PREP_TIME_OK ${owner.name}`);
    expect(result.output).toContain(`PREP_TIME_SLOW ${background.name}`);
    expect(result.status).toBe(1);
  });

  it("中位没变、最慢的一成变慢时也红", () => {
    const slow = Math.ceil(targets.minimumRounds * 0.2);
    const result = gate([
      ...rounds("run:", owner.medianMs, { count: targets.minimumRounds }),
      ...rounds("run:late", owner.p90Ms * 2, { count: slow }),
    ]);
    expect(result.output).toContain(`PREP_TIME_SLOW ${owner.name}：中位 ${owner.medianMs} 毫秒`);
    expect(result.status).toBe(1);
  });

  it("时间窗以外的慢轮不算，轮数不够时明说不判", () => {
    const result = gate([
      ...rounds("run:", owner.medianMs * 10, { hoursAgo: targets.windowHours + 1 }),
      ...rounds("run:inbox:", background.medianMs * 10, { count: targets.minimumRounds - 1 }),
    ]);
    expect(result.output).toContain(`PREP_TIME_TOO_FEW ${owner.name}：只有 0 轮`);
    expect(result.output).toContain(`PREP_TIME_TOO_FEW ${background.name}`);
    expect(result.status).toBe(0);
  });

  it("上限生效以前的慢轮不算，免得刚上线就被旧数据判红", () => {
    const result = gate(rounds("run:", owner.medianMs * 10, { hoursAgo: 5 }), {
      ...targets,
      countRoundsFrom: new Date(Date.now() - 4 * HOUR_MS).toISOString(),
    });
    expect(result.output).toContain(`PREP_TIME_TOO_FEW ${owner.name}：只有 0 轮`);
    expect(result.status).toBe(0);
  });

  it("没写上限从哪一刻生效时报错，不当成通过", () => {
    const result = gate(rounds("run:", owner.medianMs), {
      ...targets,
      countRoundsFrom: undefined,
    });
    expect(result.output).toContain("PREP_TIME_COUNT_ROUNDS_FROM_INVALID");
    expect(result.status).not.toBe(0);
  });

  const picked = (pick, prep = owner.medianMs) =>
    rounds("run:", prep + pick).map((round) => ({
      ...round,
      pick_ms: pick,
      picked_ms: pick,
      formed_ms: pick,
    }));

  it("[ADR-0412] 挑旧对话用的时间单独算：不超上限就不红，也不算进准备时间", () => {
    const result = gate(picked(targets.recallPick.medianMs));
    expect(result.output).toContain(`PREP_TIME_OK ${owner.name}：中位 ${owner.medianMs} 毫秒`);
    expect(result.output).toContain("RECALL_PICK_OK");
    expect(result.status).toBe(0);
  });

  it("[ADR-0412] REVERSE：挑得太慢会红；准备的其余部分变慢，也不会被挑旧对话盖住", () => {
    const slowPick = gate(picked(targets.recallPick.medianMs + 1));
    expect(slowPick.output).toContain("RECALL_PICK_SLOW");
    expect(slowPick.status).toBe(1);
    const slowRest = gate(picked(targets.recallPick.medianMs, owner.medianMs + 1));
    expect(slowRest.output).toContain(`PREP_TIME_SLOW ${owner.name}`);
    expect(slowRest.output).toContain("RECALL_PICK_OK");
    expect(slowRest.status).toBe(1);
  });

  const askedWhilePicking = [
    [641, 107, 142, 460],
    [960, 136, 191, 492],
    [890, 109, 140, 647],
    [1019, 145, 195, 710],
    [677, 109, 141, 573],
    [604, 125, 158, 559],
    [682, 115, 160, 624],
    [730, 126, 162, 727],
    [740, 130, 182, 698],
    [775, 100, 146, 580],
    [950, 154, 297, 765],
    [679, 98, 144, 478],
    [809, 104, 138, 476],
    [1010, 144, 176, 644],
    [715, 125, 173, 500],
  ];
  const realRounds = (slower = 0) =>
    rounds("run:", 0, { count: askedWhilePicking.length }).map((round, index) => {
      const [pick_ms, query_ms, formed_ms, request_ms] = askedWhilePicking[index];
      return {
        ...round,
        query_ms,
        pick_ms,
        picked_ms: query_ms + pick_ms,
        formed_ms,
        request_ms: request_ms + slower,
      };
    });

  it("[ADR-0429] [I-261222-tysi] 12-31 那 15 轮一边挑一边问，挑的时间不从准备里减，不再算出负数", () => {
    const result = gate(realRounds());
    expect(result.output).toContain(`PREP_TIME_OK ${owner.name}：中位 580 毫秒`);
    expect(result.status).toBe(0);
  });

  it("[ADR-0429] [I-261222-tysi] REVERSE：同样那 15 轮每轮真慢了 0.3 秒就红，不被挑旧对话盖住", () => {
    const result = gate(realRounds(300));
    expect(result.output).toContain(`PREP_TIME_SLOW ${owner.name}：中位 880 毫秒`);
    expect(result.status).toBe(1);
  });

  it("算出负的准备时间、或者不知道挑到什么时候时报错，不当成很快", () => {
    const negative = gate(
      picked(400).map((round, index) => (index === 0 ? { ...round, request_ms: 300 } : round)),
    );
    expect(negative.output).toContain("PREP_TIME_NEGATIVE run:0");
    expect(negative.status).not.toBe(0);
    const unknown = gate(picked(400).map(({ picked_ms: _, ...round }) => round));
    expect(unknown.output).toContain("PREP_TIME_PICKED_AT_MISSING run:0");
    expect(unknown.status).not.toBe(0);
  });

  it("[I-261229-z7fb] 才几轮、但每一轮都到了上限，当场红；有一轮挑成了就不算", () => {
    const { p90Ms } = targets.recallPick;
    const never = picked(p90Ms + 10).slice(0, 5);
    const broken = gate(never);
    expect(broken.output).toContain("RECALL_PICK_NEVER_ANSWERS");
    expect(broken.status).toBe(1);
    const once = gate(
      never.map((round, index) => (index === 0 ? { ...round, pick_ms: 400 } : round)),
    );
    expect(once.output).toContain("RECALL_PICK_TOO_FEW");
    expect(once.status).toBe(0);
  });

  it("挑旧对话只数修好以后的轮次；没写从几点数起就报错", () => {
    const before = gate(picked(targets.recallPick.p90Ms + 10), {
      ...targets,
      recallPick: {
        ...targets.recallPick,
        countRoundsFrom: new Date(Date.now() + HOUR_MS).toISOString(),
      },
    });
    expect(before.output).toContain("RECALL_PICK_TOO_FEW");
    const unset = gate(picked(400), {
      ...targets,
      recallPick: { ...targets.recallPick, countRoundsFrom: undefined },
    });
    expect(unset.output).toContain("RECALL_PICK_COUNT_ROUNDS_FROM_INVALID");
    expect(unset.status).not.toBe(0);
  });

  it("没写挑旧对话的上限时报错，不当成通过", () => {
    const result = gate(rounds("run:", owner.medianMs), { ...targets, recallPick: undefined });
    expect(result.output).toContain("RECALL_PICK_LIMIT_INVALID");
    expect(result.status).not.toBe(0);
  });

  const recovered = (count, options) =>
    rounds("run:", owner.medianMs, options).map((round, index) =>
      index === 0 ? { ...round, conversation_recoveries: count } : round,
    );

  it("[ADR-0405] 前一天有一轮的对话读不回、退了一轮，就红，说清是哪一轮；不受别的上限何时生效影响", () => {
    const result = gate(recovered(1), {
      ...targets,
      countRoundsFrom: new Date(Date.now() + HOUR_MS).toISOString(),
    });
    expect(result.output).toContain("CONVERSATION_STEPPED_BACK run:0");
    expect(result.output).toContain("I-261223-y4bh");
    expect(result.status).toBe(1);
  });

  it("[ADR-0405] REVERSE：没有退过、或者是更早以前退的，都不红", () => {
    for (const phases of [
      recovered(0),
      recovered(1, { hoursAgo: targets.conversationWindowHours + 1 }),
    ]) {
      const result = gate(phases);
      expect(result.output).toContain("CONVERSATION_OK");
      expect(result.output).not.toContain("CONVERSATION_STEPPED_BACK");
      expect(result.status).toBe(0);
    }
  });

  it("没写往回看多久时报错，不当成没有退过", () => {
    const result = gate(recovered(0), { ...targets, conversationWindowHours: undefined });
    expect(result.output).toContain("CONVERSATION_WINDOW_INVALID");
    expect(result.status).not.toBe(0);
  });

  it("读不到任何一轮的分段耗时时红，不当成没有变慢", () => {
    const result = gate([]);
    expect(result.output).toContain("PREP_TIME_NO_PHASES");
    expect(result.status).not.toBe(0);
  });

  it("要先查东西的回答里，先开口的不到九成就红", () => {
    const silent = Math.ceil(targets.minimumRounds * 0.2);
    const result = gate([
      ...spoken(targets.firstWords.medianMs),
      ...spoken(targets.firstWords.medianMs, { count: silent, before: 1 }),
    ]);
    expect(result.output).toContain("FIRST_WORDS_SILENT");
    expect(result.status).toBe(1);
  });

  it("第一个字太晚时红，都在上限以内时通过", () => {
    const late = gate(spoken(targets.firstWords.medianMs + 1));
    expect(late.output).toContain("FIRST_WORDS_SLOW");
    expect(late.status).toBe(1);
    const onTime = gate(spoken(targets.firstWords.medianMs));
    expect(onTime.output).toContain("FIRST_WORDS_OK");
    expect(onTime.status).toBe(0);
  });

  it("REVERSE：不用工具的回答不算进先开口的比例，后台来的事不算第一个字", () => {
    const result = gate([
      ...spoken(targets.firstWords.medianMs, { tools: 0 }),
      ...spoken(targets.firstWords.medianMs * 9).map((round) => ({
        ...round,
        id: round.id.replace("run:", "run:inbox:"),
      })),
    ]);
    expect(result.output).toContain("FIRST_WORDS_OK");
    expect(result.output).toContain("先开口：只有 0 轮");
    expect(result.status).toBe(0);
  });

  const queued = (
    waited_ms,
    { hoursAgo = 1, prep = owner.medianMs, waited_for = "run:job" } = {},
  ) =>
    rounds("run:", waited_ms + prep, { hoursAgo }).map((round, index) =>
      index === 0 ? { ...round, waited_ms, waited_for } : { ...round, request_ms: prep },
    );

  it("[I-261223-ow8q] 12-23 那样因为旧任务等了 222.8 秒的一轮，一轮就红，说清哪一轮、在等谁、等了多久", () => {
    const result = gate(queued(222_800));
    expect(result.output).toContain("WAITED_TOO_LONG run:0");
    expect(result.output).toContain("别的活 run:job 多等了 222800 毫秒（用户发的消息上限 8000）");
    expect(result.output).toContain("I-261223-ow8q");
    expect(result.output).toContain(`PREP_TIME_OK ${owner.name}：中位 ${owner.medianMs} 毫秒`);
    expect(result.status).toBe(1);
  });

  it("REVERSE：等得不超过上限、没在等别的活、或者上限生效以前的，都不算等过头", () => {
    for (const phases of [
      queued(owner.waitedForOthersMs),
      queued(222_800, { waited_for: null, prep: 0 }).map((round) => ({ ...round, request_ms: 1 })),
      queued(222_800, { hoursAgo: targets.windowHours + 1 }),
      queued(background.waitedForOthersMs).map((round) => ({
        ...round,
        id: round.id.replace("run:", "run:inbox:"),
      })),
    ]) {
      const result = gate(phases);
      expect(result.output).toContain("WAITED_OK");
      expect(result.status).toBe(0);
    }
  });

  it("没写等多久算过头时报错，不当成通过", () => {
    const result = gate(rounds("run:", owner.medianMs), {
      ...targets,
      groups: [{ ...owner, waitedForOthersMs: undefined }],
    });
    expect(result.output).toContain("PREP_TIME_WAITED_LIMIT_INVALID");
    expect(result.status).not.toBe(0);
  });

  it("真正的答案另外报，不拿第一句话充数", () => {
    const result = gate(spoken(targets.firstWords.medianMs, { answer: 12_345 }));
    expect(result.output).toContain("ANSWER_START_OK 要用工具的回答：中位 12345 毫秒");
    expect(result.status).toBe(0);
  });

  it("[ADR-0390] 第一句话及时、真正的答案却太晚时也红；轮数不够时不判", () => {
    const { medianMs, answerMedianMs, answerP90Ms } = targets.firstWords;
    const late = gate(spoken(medianMs, { answer: answerMedianMs + 1 }));
    expect(late.output).toContain("FIRST_WORDS_OK 第一个字");
    expect(late.output).toContain("ANSWER_START_SLOW");
    expect(late.status).toBe(1);
    const fewVeryLate = gate(
      spoken(medianMs).map((round, index) =>
        index % 4 === 0 ? { ...round, answer_ms: answerP90Ms + 1 } : round,
      ),
    );
    expect(fewVeryLate.output).toContain("ANSWER_START_SLOW");
    expect(fewVeryLate.status).toBe(1);
    const few = gate(
      spoken(medianMs, { answer: answerP90Ms * 2, count: targets.minimumRounds - 1 }),
    );
    expect(few.output).toContain("ANSWER_START_TOO_FEW");
    expect(few.status).toBe(0);
  });

  it("没写真正的答案最晚几点算慢时报错，不当成通过", () => {
    const result = gate(spoken(targets.firstWords.medianMs), {
      ...targets,
      firstWords: { ...targets.firstWords, answerP90Ms: undefined },
    });
    expect(result.output).toContain("ANSWER_START_LIMIT_INVALID");
    expect(result.status).not.toBe(0);
  });

  it("每天的工作流用只读的 run-timeline 取数，再交给这道门槛", () => {
    const workflow = parse(
      readFileSync(path.join(ROOT, ".github/workflows/prep-time.yml"), "utf8"),
    );
    const commands = workflow.jobs["prep-time"].steps.map((step) => step.run ?? "");
    const read = commands.findIndex((run) => run.includes('"ops run-timeline" > ops.log'));
    const judged = commands.findIndex((run) =>
      run.includes("node scripts/operations/prep-time-gate.mjs ops.log"),
    );
    expect(read).toBeGreaterThan(-1);
    expect(judged).toBeGreaterThan(read);
  });
});
