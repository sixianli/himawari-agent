import type { DeveloperScreen, DeveloperScreenName } from "@himawari-agent/gateway-contracts";
import { RETIRED_DEVELOPER_SCREENS } from "@himawari-agent/gateway-contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  blocksOf,
  type DeveloperScene,
  developerWorld,
  minutesAfter,
  rowsUnder,
  shown,
  verdictOf,
} from "./support/developer-scene.js";

const NOW = "2026-12-22T03:00:00.000Z";
const FILE = "workspace.file.change";
const MAIL_SEND = "owner.mail.send";

let world: Awaited<ReturnType<typeof developerWorld>>;

beforeAll(async () => {
  world = await developerWorld(NOW);
});

afterAll(async () => {
  await world.close();
});

function chats(
  scene: DeveloperScene,
  count: number,
  seed: Omit<Parameters<DeveloperScene["run"]>[0], "at"> & { readonly from?: string },
) {
  const { from = "2026-12-20T00:00:00.000Z", ...rest } = seed;
  return Array.from({ length: count }, (_, index) =>
    scene.run({ firstTextAfterSeconds: 2, ...rest, at: minutesAfter(from, index * 10) }),
  );
}

function healthyProactive(scene: DeveloperScene) {
  scene.nextReview("2026-12-23T00:00:00.000Z");
  for (let day = 15; day <= 22; day += 1)
    scene.wake({ at: `2026-12-${day}T02:00:00.000Z`, kind: "mail", outcome: "silent" });
}

describe("[ADR-0386] 快不快", () => {
  it("标坏：用工具的轮次 95% 范围整个低于目标，并说慢在用工具", async () => {
    const scene = world.scene();
    chats(scene, 30, { firstTextAfterSeconds: 3 });
    chats(scene, 20, {
      from: "2026-12-21T00:00:00.000Z",
      firstTextAfterSeconds: 30,
      tools: [{ tool: "web_fetch" }],
      text: "查一下天气",
    });
    const page = await scene.read("ttft");
    expect(verdictOf(page)).toEqual({
      kind: "verdict",
      judgement: "bad",
      title: "慢在用工具：只有 0% 能在 10 秒内开口",
      detail: "不用工具时 100%。目标 90%，这 7 天 50 轮",
    });
    expect(shown(rowsUnder(page, "慢的 20 轮，慢在哪"))).toEqual([["先去用工具", "20 轮", null]]);
    const slow = await scene.read("runs", "slow:tool");
    expect(rowsUnder(slow, "先去用工具 · 20 轮")).toHaveLength(20);
    expect(rowsUnder(slow, "先去用工具 · 20 轮")[0]?.title).toBe("查一下天气");
  });

  it("[I-261225-yftc] 开口以后才压缩的，不算中途压缩拖慢了开口", async () => {
    const scene = world.scene();
    const seed = { tools: [{ tool: "web_fetch" }], firstTextAfterSeconds: 30, compacted: true };
    chats(scene, 3, { ...seed, text: "压缩完才开口", compactedAfterSeconds: 20 });
    chats(scene, 2, {
      ...seed,
      text: "开口以后才压缩",
      compactedAfterSeconds: 40,
      from: "2026-12-20T06:00:00.000Z",
    });
    const page = await scene.read("ttft");
    expect(shown(rowsUnder(page, "慢的 5 轮，慢在哪"))).toEqual([
      ["先去用工具", "2 轮", null],
      ["用工具，又中途压缩以前的对话", "3 轮", null],
    ]);
    const tagged = rowsUnder(page, "最慢的").filter((row) => row.detail?.includes("中途压缩"));
    expect(tagged.map((row) => row.title)).toEqual(Array(3).fill("压缩完才开口"));
    const slow = await scene.read("runs", "slow:compacted");
    expect(rowsUnder(slow, "用工具，又中途压缩以前的对话 · 3 轮")).toHaveLength(3);
  });

  it("不标坏：轮数够而且都快", async () => {
    const scene = world.scene();
    chats(scene, 60, {});
    expect(verdictOf(await scene.read("ttft"))).toMatchObject({
      judgement: "good",
      title: "100% 在 10 秒内开口",
    });
  });

  it("不满 20 轮，全慢也只写还看不出来", async () => {
    const scene = world.scene();
    chats(scene, 19, { firstTextAfterSeconds: 60 });
    expect(verdictOf(await scene.read("ttft"))).toEqual({
      kind: "verdict",
      judgement: "unsure",
      title: "还看不出来：这 7 天有 19 轮",
      detail: "0 轮在 10 秒内开口。满 20 轮才判好坏",
    });
  });
});

describe("[ADR-0386] 主动", () => {
  it("标坏：有事没处理成、下一次回顾断了、它承认漏说了，每一样都能点进去", async () => {
    const scene = world.scene();
    const run = scene.run({ at: "2026-12-20T00:00:00.000Z", source: "schedule", text: "回顾" });
    scene.missed(run, "2026-12-20T00:01:00.000Z");
    scene.wake({ at: "2026-12-10T00:00:00.000Z", kind: "mail", status: "failed" });
    scene.wake({ at: "2026-12-11T00:00:00.000Z", kind: "mail", status: "failed" });
    const home = await scene.read("home");
    const issues = blocksOf(home, "card")[0]?.rows ?? [];
    expect(issues.map(({ title, value, valueTone }) => [title, value, valueTone])).toEqual([
      ["主动：有事没处理成", "2 件", "red"],
      ["主动：没有定下一次回顾", "断了", "red"],
      ["主动：它承认漏说了", "1 次", "red"],
      ["主动：已经 267 小时没有一件事叫它看", "0 件", "ink"],
    ]);
    const page = await scene.read("proactive");
    expect(verdictOf(page)).toMatchObject({ judgement: "bad", title: "有事没处理成：2 件" });
    const stuck = await scene.read("stuck");
    expect(verdictOf(stuck)).toMatchObject({
      judgement: "bad",
      title: "2 件没处理成，不会自己重来",
      detail: "12 月 10 日到 12 月 11 日积下的",
    });
    expect(blocksOf(stuck, "card")[0]?.rows).toHaveLength(2);
    expect(rowsUnder(await scene.read("runs", "only:missed"), "它承认漏说的 · 1 轮")).toHaveLength(
      1,
    );
  });

  it("数的是看了几件、开口几次和原因：同一轮里的几件算一次，撤回说明也算", async () => {
    const scene = world.scene();
    healthyProactive(scene);
    const together = scene.run({ at: "2026-12-20T05:00:00.000Z", source: "schedule" });
    scene.wake({
      at: "2026-12-20T05:00:00.000Z",
      kind: "mail",
      outcome: "told",
      runId: together,
    });
    scene.wake({
      at: "2026-12-20T05:00:01.000Z",
      kind: "mail",
      outcome: "silent",
      runId: together,
    });
    scene.wake({ at: "2026-12-21T05:00:00.000Z", kind: "reminder", outcome: "reminder_fallback" });
    scene.wake({ at: "2026-12-21T06:00:00.000Z", kind: "owner_message", outcome: "answered" });
    scene.run({ at: "2026-12-20T05:59:00.000Z" });
    const page = await scene.read("proactive");
    expect(verdictOf(page)).toMatchObject({
      judgement: "good",
      title: "这 7 天看了 9 件事，开口 2 次",
    });
    expect(shown(rowsUnder(page, "开口的 2 次，因为什么"))).toEqual([
      ["来了邮件", "1 次", "1 次你 1 小时内接着说了话"],
      ["你定的事到点", "1 次", "0 次你 1 小时内接着说了话"],
    ]);
    const listed = await scene.read("runs", "woke:mail");
    expect(rowsUnder(listed, "来了邮件，它开了口 · 1 轮").map((row) => row.open?.target)).toEqual([
      together,
    ]);
  });

  it("连着 5 次回顾没开口要看一眼，但不标坏；4 次不提醒", async () => {
    for (const [silent, judgement] of [
      [5, "unsure"],
      [4, "good"],
    ] as const) {
      const scene = world.scene();
      healthyProactive(scene);
      for (let index = 0; index < silent; index += 1)
        scene.wake({
          at: `2026-12-${17 + index}T10:00:00.000Z`,
          kind: "review",
          outcome: "silent",
        });
      expect(verdictOf(await scene.read("proactive")).judgement).toBe(judgement);
    }
  });

  it("平时有事、这段时间一整天没有，要看一眼；从没有过事只写还看不出来", async () => {
    const quiet = world.scene();
    quiet.nextReview("2026-12-23T00:00:00.000Z");
    for (const day of [15, 16, 17, 19, 20, 21, 22])
      quiet.wake({ at: `2026-12-${day}T02:00:00.000Z`, kind: "mail", outcome: "silent" });
    expect(verdictOf(await quiet.read("proactive"))).toMatchObject({
      judgement: "unsure",
      title: "12 月 18 日一整天没有一件事叫它看",
    });
    expect(verdictOf(await world.scene().read("proactive"))).toMatchObject({
      judgement: "unsure",
      title: "还看不出来：还没有一件事叫它看过",
    });
  });
});

describe("[ADR-0386] 接应用办事", () => {
  it("只把当面问过的算成问过你，按规则放行的和没问的分开写；记忆改动不算办事", async () => {
    const scene = world.scene();
    scene.action({ at: "2026-12-01T00:00:00.000Z", capability: MAIL_SEND, basis: "approved" });
    scene.action({ at: "2026-12-02T00:00:00.000Z", capability: MAIL_SEND, basis: "allowance" });
    for (let index = 0; index < 3; index += 1)
      scene.action({ at: `2026-12-1${index}T00:00:00.000Z`, capability: FILE });
    scene.action({ at: "2026-12-12T00:00:00.000Z", capability: "memory.save" });
    const page = await scene.read("errands");
    expect(verdictOf(page)).toEqual({
      kind: "verdict",
      judgement: "good",
      title: "这 30 天办成 5 件，问过你 1 次，你都同意了",
      detail: "没有哪一类老办不成",
    });
    expect(shown(rowsUnder(page, "哪类事，办成几件"))).toEqual([
      ["改文件", "3", "没问你"],
      ["发邮件", "2", "问你 1 次都同意，1 次照你给的“都行”"],
    ]);
    expect(rowsUnder(page, "接着的应用")[0]?.title).toBe("没有要重新授权的");
  });

  it("改过名字的工具留下的旧记录，和改名后的算同一类事，不说成接着的应用", async () => {
    const scene = world.scene();
    scene.action({
      at: "2026-12-04T23:12:33.000Z",
      capability: "owner.subthread.schedule_task",
      state: "not_done",
      basis: "rule",
      error: "INPUT_INVALID",
    });
    scene.action({
      at: "2026-12-04T23:12:39.000Z",
      capability: "owner.subthread.schedule_task",
      basis: "rule",
    });
    scene.action({
      at: "2026-12-10T00:00:00.000Z",
      capability: "owner.subthread.scheduled_task_create",
      basis: "rule",
    });
    scene.action({ at: "2026-12-11T00:00:00.000Z", capability: "notion.page.create" });
    const page = await scene.read("errands");
    expect(shown(rowsUnder(page, "哪类事，办成几件"))).toEqual([
      ["定一个跟进或周期任务", "2", "3 次照你立的规则"],
      ["接着的应用里的事", "1", "没问你"],
    ]);
  });

  it("标坏：同一类事 7 天里 2 次没撤成，写明为什么，点进去逐件列", async () => {
    const scene = world.scene();
    const first = scene.action({ at: "2026-12-19T00:00:00.000Z", capability: FILE });
    const second = scene.action({ at: "2026-12-19T01:00:00.000Z", capability: FILE });
    for (const [undoOf, at] of [
      [first, "2026-12-19T10:41:00.000Z"],
      [second, "2026-12-19T10:42:00.000Z"],
    ] as const)
      scene.action({
        at,
        capability: FILE,
        state: "not_done",
        error: "UNDO_TARGET_CHANGED",
        undoOf,
      });
    const page = await scene.read("errands");
    expect(verdictOf(page)).toMatchObject({
      judgement: "bad",
      title: "改文件：撤回没撤成 2 次",
    });
    const each = await scene.read("errand", "改文件");
    expect(each.title).toBe("改文件");
    expect(blocksOf(each, "card")[0]?.rows.map((row) => row.detail)).toEqual([
      "12-19 19:42 · 没撤成 · 后来又改过",
      "12-19 19:41 · 没撤成 · 后来又改过",
      "12-19 10:00 · 办成了 · 没问你",
      "12-19 09:00 · 办成了 · 没问你",
    ]);
    const home = await scene.read("home");
    expect(
      blocksOf(home, "card")[0]?.rows.find((row) => row.title.startsWith("接应用办事")),
    ).toMatchObject({
      title: "接应用办事：改文件撤回没撤成",
      detail: "12-19 19:42 · 后来又改过",
      open: { screen: "errand", target: "改文件" },
    });
  });

  it("办的结果说不准时写“不知道办没办成”，不算成没办成；真没办成的分开数", async () => {
    const unknown = world.scene();
    unknown.action({ at: "2026-12-19T00:00:00.000Z", capability: FILE, state: "unknown" });
    unknown.action({ at: "2026-12-19T01:00:00.000Z", capability: FILE, state: "unknown" });
    const page = await unknown.read("errands");
    expect(verdictOf(page)).toMatchObject({
      judgement: "bad",
      title: "改文件：不知道办没办成 2 次",
    });
    expect(shown(rowsUnder(page, "没办成，或不知道办没办成"))).toEqual([
      ["改文件", "2 次", "不知道办没办成 2 次"],
    ]);
    const home = await unknown.read("home");
    expect(blocksOf(home, "card")[0]?.rows.map((row) => row.title)).toContain(
      "接应用办事：改文件不知道办没办成",
    );

    const both = world.scene();
    both.action({ at: "2026-12-19T00:00:00.000Z", capability: FILE, state: "not_done" });
    both.action({ at: "2026-12-19T01:00:00.000Z", capability: FILE, state: "unknown" });
    expect(verdictOf(await both.read("errands"))).toMatchObject({
      title: "改文件：没办成 1 次，不知道办没办成 1 次",
    });

    const once = world.scene();
    once.action({ at: "2026-12-19T00:00:00.000Z", capability: FILE, state: "unknown" });
    expect(verdictOf(await once.read("errands"))).toMatchObject({
      judgement: "unsure",
      title: "不知道办没办成 1 次，还看不出是不是老毛病",
    });
  });

  it("只有 1 次没办成，或 2 次隔了超过 7 天，都不标坏", async () => {
    for (const days of [["2026-12-19"], ["2026-12-01", "2026-12-09"]]) {
      const scene = world.scene();
      for (const day of days)
        scene.action({ at: `${day}T00:00:00.000Z`, capability: FILE, state: "not_done" });
      expect(verdictOf(await scene.read("errands")).judgement).toBe("unsure");
    }
  });

  it("两种 0：没叫它办事是正常的，写上一次；应用断开标坏并上首页", async () => {
    const quiet = world.scene();
    quiet.action({ at: "2026-11-01T00:00:00.000Z", capability: FILE });
    expect(verdictOf(await quiet.read("errands"))).toEqual({
      kind: "verdict",
      judgement: "good",
      title: "这 30 天没替你动过东西，这是正常的",
      detail: "接着的应用都连着。上一次是 11-01 09:00",
    });
    const broken = world.scene();
    broken.reconnect("gmail", "2026-12-20T00:00:00.000Z");
    expect(verdictOf(await broken.read("errands"))).toMatchObject({
      judgement: "bad",
      title: "gmail 要重新授权",
    });
    const home = await broken.read("home");
    expect(blocksOf(home, "card")[0]?.rows.map((row) => row.title)).toContain(
      "接应用办事：gmail 要重新授权",
    );
    expect(verdictOf(await world.scene().read("errands"))).toMatchObject({
      judgement: "unsure",
      title: "还看不出来：还没替你办过事",
    });
  });
});

describe("[ADR-0386] 后台的活", () => {
  it("标坏：停在半路等你同意，标题没写就用交代它的第一句话", async () => {
    const scene = world.scene();
    scene.job({
      at: "2026-12-20T00:00:00.000Z",
      status: "open",
      brief: "比三家搬家公司的报价\n要写明价格",
      waitingApproval: true,
      round: { lastsSeconds: 180, costMicros: 80_000 },
    });
    scene.job({
      at: "2026-12-21T00:00:00.000Z",
      status: "returned",
      title: "做一个记账小网页",
      round: { lastsSeconds: 840, costMicros: 620_000 },
    });
    const page = await scene.read("jobs");
    expect(verdictOf(page)).toMatchObject({
      judgement: "bad",
      title: "2 件里 1 件停在半路",
      detail: "停住了：等你同意",
    });
    expect(shown(rowsUnder(page, "这 7 天"))).toEqual([
      ["做一个记账小网页", "14.0 分钟", "12-21 09:00 · 做完 · $0.62"],
      ["比三家搬家公司的报价", "3.0 分钟", "12-20 09:00 · 停住了：等你同意 · $0.08"],
    ]);
  });

  it("标坏：有一步卡住被打断，点进去就是那一轮", async () => {
    const scene = world.scene();
    const cut = scene.run({
      at: "2026-12-20T00:00:00.000Z",
      failure: "RUN_EXECUTION_DEADLINE_EXCEEDED",
    });
    expect(verdictOf(await scene.read("jobs"))).toMatchObject({
      judgement: "bad",
      title: "一步卡住被打断：1 轮",
    });
    const listed = await scene.read("runs", "only:cutoff");
    expect(rowsUnder(listed, "一步卡住被打断的 · 1 轮")[0]?.open?.target).toBe(cut);
  });

  it("这 7 天没有是正常的，更早的照样列出来；从没有过写还看不出来", async () => {
    const scene = world.scene();
    scene.job({ at: "2026-12-08T00:00:00.000Z", status: "stopped", title: "以前的一件" });
    const page = await scene.read("jobs");
    expect(verdictOf(page)).toEqual({
      kind: "verdict",
      judgement: "good",
      title: "这 7 天没有，这是正常的",
      detail: "没有一步卡住被打断，你的话也没有等太久。上一次是 12-08 09:00",
    });
    expect(shown(rowsUnder(page, "更早的"))).toEqual([
      ["以前的一件", null, "12-08 09:00 · 停掉了 · $0"],
    ]);
    expect(verdictOf(await world.scene().read("jobs")).judgement).toBe("unsure");
  });

  it("[ADR-0368] 试过的技能写结果、谁提的和花费，没过的也留着；没试过就没有这一段", async () => {
    const scene = world.scene();
    const run = scene.run({ at: "2026-12-20T00:00:00.000Z" });
    const seed = { name: "expense-report", run } as const;
    scene.trial({
      ...seed,
      at: "2026-12-20T00:10:00.000Z",
      source: "self_proposed",
      state: "not_better",
      spentMicros: 700_000,
    });
    scene.trial({
      ...seed,
      at: "2026-12-21T00:10:00.000Z",
      source: "imported",
      state: "running",
    });
    scene.trial({
      ...seed,
      at: "2026-12-01T00:10:00.000Z",
      source: "owner_asked",
      state: "better",
    });
    const rows = rowsUnder(await scene.read("jobs"), "试技能");
    expect(shown(rows)).toEqual([
      ["expense-report", "正在试", "12-21 09:10 · 装来的 · $0"],
      ["expense-report", "没有更好", "12-20 09:10 · 自己沉淀的 · $0.70"],
    ]);
    expect(rows.map(({ open }) => open)).toEqual([null, { screen: "run", target: run }]);
    expect(JSON.stringify(await world.scene().read("jobs"))).not.toContain("试技能");
  });
});

describe("[ADR-0386] 花费", () => {
  it("按谁花的分三段，点一天下面跟着换成那天，没确认的钱单独写、不算已花", async () => {
    const scene = world.scene();
    scene.run({ at: "2026-12-05T00:00:00.000Z", costMicros: 1_000_000 });
    const dear = scene.run({
      at: "2026-12-20T00:00:00.000Z",
      costMicros: 3_000_000,
      text: "规划大阪",
      compacted: true,
    });
    scene.run({ at: "2026-12-20T01:00:00.000Z", costMicros: 500_000, source: "schedule" });
    scene.run({ at: "2026-12-21T00:00:00.000Z", costMicros: 500_000, text: "天气" });
    scene.run({ at: "2026-12-10T00:00:00.000Z", unconfirmedMicros: 500_000 });
    const page = await scene.read("money");
    expect(verdictOf(page)).toMatchObject({
      judgement: "good",
      title: "月底约 $11，没超过上限",
      detail: "上限 $155。这 7 天花了 $4.00，13% 是它自己跑的",
    });
    expect(shown(rowsUnder(page, "这 7 天里，谁花的"))).toEqual([
      ["回你的话", "$3.50", null],
      ["它自己跑的", "$0.50", null],
      ["整理记忆", "$0", null],
    ]);
    expect(shown(rowsUnder(page, "最贵的几轮")).slice(0, 1)).toEqual([
      ["规划大阪", "$3.00", "12-20 09:00 · 中途压缩了以前的对话"],
    ]);
    expect(rowsUnder(page, "最贵的几轮")[0]?.open).toEqual({ screen: "run", target: dear });
    const day = await scene.read("money", "2026-12-21");
    expect(shown(rowsUnder(day, "12 月 21 日，谁花的"))[0]).toEqual(["回你的话", "$0.50", null]);
    expect(rowsUnder(day, "12 月 21 日最贵的几轮").map((row) => row.title)).toEqual(["天气"]);
    const chart = blocksOf(day, "columns")[0];
    const selected = chart?.columns.filter((column) => column.selected);
    expect(selected?.map((column) => [column.label, column.open])).toEqual([
      ["21日", { screen: "money", target: null }],
    ]);
    const unsure = page.blocks
      .flatMap((block) => (block.kind === "card" ? block.rows : []))
      .find((row) => row.title === "没确认花没花");
    expect(unsure).toMatchObject({ value: "$0.50", open: { screen: "unconfirmed", target: null } });
    expect(shown(rowsUnder(await scene.read("unconfirmed"), "哪几天"))).toEqual([
      ["12 月 10 日", "$0.50", "1 次调用"],
    ]);
  });

  it("选路由组又没记下是谁答的，本月按固定单价算的钱单独写明；知道实际单价的、直接选模型的不算在里面", async () => {
    const fixed = { input: 0.45, output: 1.8, cacheRead: 0.055, cacheWrite: 0.45 };
    const listed = { input: 0.14, output: 0.28, cacheRead: 0.0028, cacheWrite: 0 };
    const group = "group/himawari-main";
    const scene = world.scene({
      models: [
        { model: group, cost: fixed },
        { model: "deepseek-direct", cost: fixed },
      ],
    });
    const at = "2026-12-05T00:00:00.000Z";
    scene.run({ at, costMicros: 600_000, pricedAs: { model: group, price: fixed } });
    scene.run({ at, costMicros: 400_000, pricedAs: { model: group, price: fixed } });
    scene.run({ at, costMicros: 80_000, pricedAs: { model: group, price: listed } });
    scene.run({ at, costMicros: 70_000, pricedAs: { model: "deepseek-direct", price: fixed } });
    scene.run({
      at: "2026-11-29T00:00:00.000Z",
      costMicros: 900_000,
      pricedAs: { model: group, price: fixed },
    });
    const guessed = (page: DeveloperScreen) =>
      page.blocks
        .flatMap((block) => (block.kind === "card" ? block.rows : []))
        .filter((row) => row.title === "按固定单价估的");
    expect(shown(guessed(await scene.read("money")))).toEqual([
      ["按固定单价估的", "$1.00", "本月 2 次选了路由组，没记下是哪个模型答的，实际可能多也可能少"],
    ]);

    const known = world.scene({ models: [{ model: group, cost: fixed }] });
    known.run({ at, costMicros: 80_000, pricedAs: { model: group, price: listed } });
    known.run({ at, unconfirmedMicros: 500_000, pricedAs: { model: group, price: fixed } });
    expect(guessed(await known.read("money"))).toEqual([]);
  });

  it("预计超过上限标坏；不满 7 天不预计，写还看不出", async () => {
    const over = world.scene();
    over.run({ at: "2026-12-05T00:00:00.000Z", costMicros: 100_000_000 });
    over.run({ at: "2026-12-20T00:00:00.000Z", costMicros: 70_000_000 });
    expect(verdictOf(await over.read("money"))).toMatchObject({
      judgement: "bad",
      title: "月底约 $270，会超过上限",
    });
    const fresh = world.scene();
    fresh.run({ at: "2026-12-20T00:00:00.000Z", costMicros: 90_000_000 });
    expect(verdictOf(await fresh.read("money"))).toMatchObject({
      judgement: "unsure",
      title: "还看不出月底会花多少",
    });
  });

  it("[ADR-0445] 画样子花的钱单独一行、算进总数，没画过就没有这一行", async () => {
    const scene = world.scene();
    scene.run({ at: "2026-12-20T00:00:00.000Z", costMicros: 1_000_000 });
    const before = rowsUnder(await scene.read("money"), "这 7 天里，谁花的");
    expect(before.map(({ title }) => title)).not.toContain("画它的样子");
    scene.drawLook("2026-12-20T02:00:00.000Z", 110_000);
    const page = await scene.read("money");
    const row = rowsUnder(page, "这 7 天里，谁花的").find(({ title }) => title === "画它的样子");
    expect(row).toMatchObject({ value: "$0.11", open: null });
    expect(verdictOf(page).detail).toContain("这 7 天花了 $1.11");
  });

  it("两轮之间续缓存花的钱算进“它自己跑的”和月底预计，花费页和缓存页是同一个数", async () => {
    const scene = world.scene();
    scene.price("2026-12-01T00:00:00.000Z", { input: 9, output: 9, read: 9, write: 9 });
    scene.price("2026-12-02T00:00:00.000Z", { input: 2, output: 10, read: 0.2, write: 2.5 });
    scene.run({ at: "2026-12-20T00:00:00.000Z", costMicros: 1_000_000 });
    scene.keepWarm({ at: "2026-12-10T00:00:00.000Z", read: 5_000_000, rewrite: 0 });
    scene.keepWarm({ at: "2026-12-20T12:00:00.000Z", read: 500_000, rewrite: 100_000 });
    scene.keepWarm({ at: "2026-12-21T00:00:00.000Z", read: 500_000, rewrite: 0 });
    const page = await scene.read("money");
    expect(verdictOf(page).detail).toBe("上限 $155。这 7 天花了 $1.60，38% 是它自己跑的");
    expect(shown(rowsUnder(page, "这 7 天里，谁花的"))).toEqual([
      ["回你的话", "$1.00", null],
      ["它自己跑的", "$0.60", "其中 $0.60 是两轮之间续缓存"],
      ["整理记忆", "$0", null],
    ]);
    const month = blocksOf(await scene.read("money", "month"), "headline")[0];
    expect(month?.items[0]?.value).toBe("$2.60");
    expect(shown(rowsUnder(await scene.read("cache"), "保活"))).toEqual([
      ["两轮之间续缓存", "$0.60", "2 次 · 每次读一遍、只要 1 个 token 的回答"],
    ]);
  });
});

describe("[ADR-0386] 出错", () => {
  it("有一轮失败就标坏，点一天列出那天失败的轮次；工具没办成按工具列、不标坏", async () => {
    const scene = world.scene();
    scene.run({ at: "2026-12-10T00:00:00.000Z", failure: "PI_MODEL_UNAVAILABLE" });
    scene.run({
      at: "2026-12-18T00:00:00.000Z",
      failure: "PI_MODEL_UNAVAILABLE",
      text: "帮我订票",
    });
    scene.run({
      at: "2026-12-19T00:00:00.000Z",
      firstTextAfterSeconds: 2,
      tools: [
        { tool: "web_fetch", outcome: "failed" },
        { tool: "web_fetch", outcome: "failed" },
      ],
    });
    const page = await scene.read("failed");
    expect(verdictOf(page)).toEqual({
      kind: "verdict",
      judgement: "bad",
      title: "2 轮里失败了 1 轮",
      detail: "最多的是“模型服务出错（5xx）”，1 轮。前 7 天失败过 1 轮",
    });
    expect(shown(rowsUnder(page, "工具没办成 2 次，共 2 次"))).toEqual([
      ["打开网页", "2 次", "执行出错 2 · 都在同一轮里"],
    ]);
    const day = await scene.read("failed", "2026-12-18");
    expect(shown(rowsUnder(day, "12 月 18 日失败的"))).toEqual([
      ["帮我订票", null, "12-18 09:00 · 失败 · 模型服务出错（5xx）"],
    ]);
    expect(
      rowsUnder(await scene.read("runs", "tool:web_fetch"), "打开网页没办成 · 1 轮"),
    ).toHaveLength(1);
  });

  it("柱子加起来等于两段时间失败的总数：范围开头那天只有半天也画，范围以外的不画", async () => {
    const scene = world.scene();
    scene.run({ at: "2026-12-08T02:00:00.000Z", failure: "PI_MODEL_UNAVAILABLE" });
    scene.run({ at: "2026-12-08T04:00:00.000Z", failure: "PI_MODEL_UNAVAILABLE" });
    scene.run({ at: "2026-12-08T12:00:00.000Z", failure: "PI_MODEL_UNAVAILABLE" });
    scene.run({ at: "2026-12-10T00:00:00.000Z", failure: "PI_MODEL_UNAVAILABLE" });
    scene.run({ at: "2026-12-18T00:00:00.000Z", failure: "PI_MODEL_UNAVAILABLE" });
    const page = await scene.read("failed");
    expect(verdictOf(page).detail).toContain("前 7 天失败过 3 轮");
    const columns = blocksOf(page, "columns")[0]?.columns ?? [];
    expect(columns[0]?.spoken).toBe("12 月 8 日，失败 2 轮");
    expect(
      columns.flatMap((column) => column.segments).reduce((sum, segment) => sum + segment.value, 0),
    ).toBe(4);
  });

  it("工具动手后出错和没动手就被拦下分开数，按原因列，写人看得懂的话，点进去是那几次", async () => {
    const scene = world.scene();
    scene.run({
      at: "2026-12-19T00:00:00.000Z",
      tools: [
        { tool: "web_fetch", outcome: "failed", errorCode: "BROWSER_NAVIGATION_FAILED" },
        { tool: "web_fetch", outcome: "not_dispatched", errorCode: "TOOL_REJECTED_BEFORE_RUN" },
        { tool: "read", outcome: "not_dispatched", errorCode: "TOOL_REJECTED_BEFORE_RUN" },
        { tool: "read" },
      ],
    });
    const page = await scene.read("failed");
    expect(shown(rowsUnder(page, "工具没办成 3 次，共 4 次"))).toEqual([
      ["打开网页", "2 次", "执行出错 1 · 被拦下 1 · 都在同一轮里"],
      ["读文件", "1 次", "被拦下 1"],
    ]);
    expect(
      rowsUnder(page, "执行出错的原因").map((row) => [row.title, row.value, row.open]),
    ).toEqual([
      ["网站没打开", "1 次", { screen: "toolerror", target: "failed|BROWSER_NAVIGATION_FAILED" }],
    ]);
    const blocked = rowsUnder(page, "被拦下的原因");
    expect(blocked.map((row) => [row.title, row.value, row.open?.target])).toEqual([
      ["工具的参数不合要求", "2 次", "not_dispatched|TOOL_REJECTED_BEFORE_RUN"],
    ]);
    expect(blocked[0]?.detail).toContain("打开网页、读文件");
    expect(blocksOf(page, "section").map((block) => block.title)).not.toContain("结果不明的原因");
    const each = await scene.read("toolerror", "not_dispatched|TOOL_REJECTED_BEFORE_RUN");
    expect(blocksOf(each, "card")[0]?.rows.map((row) => row.title)).toEqual([
      "这一轮最后",
      "打开网页",
      "读文件",
    ]);
  });

  it("[I-261229-wbcy] 写项目时用的工具也有名字，同一样工具算一起；没起过名字的不露出内部名字", async () => {
    const scene = world.scene();
    scene.run({
      at: "2026-12-19T00:00:00.000Z",
      tools: [
        { tool: "mcp__browser__browser_click", outcome: "failed" },
        { tool: "mcp__browser__browser_network_requests", outcome: "failed" },
        { tool: "codemode", outcome: "failed" },
        { tool: "something_new", outcome: "failed" },
      ],
    });
    const page = await scene.read("failed");
    expect(
      rowsUnder(page, "工具没办成 4 次，共 4 次").map((row) => [row.title, row.value]),
    ).toEqual([
      ["在浏览器里试网页", "2 次"],
      ["写段程序操作浏览器", "1 次"],
      ["没起过名字的工具", "1 次"],
    ]);
    const reasons = rowsUnder(page, "执行出错的原因");
    expect(reasons.map((row) => [row.title, row.value])).toEqual([
      ["在浏览器里试网页没成功", "2 次"],
      ["写段程序操作浏览器没成功", "1 次"],
      ["没起过名字的工具没成功", "1 次"],
    ]);
    const [browser] = reasons;
    const each = await scene.read("toolerror", browser?.open?.target ?? null);
    expect(each.title).toBe("在浏览器里试网页没成功");
    expect(blocksOf(each, "card")[0]?.rows.map((row) => row.title)).toEqual([
      "这一轮最后",
      "在浏览器里试网页",
      "在浏览器里试网页",
    ]);
    const runs = await scene.read("runs", "tool:mcp__browser__");
    expect(rowsUnder(runs, "在浏览器里试网页没办成 · 1 轮")).toHaveLength(1);
  });

  describe("[I-261229-wbcy] 点开一种报错，先说要不要管", () => {
    const missed = [
      { tool: "web_fetch", outcome: "failed", errorCode: "WEB_FETCH_UNREACHABLE" },
    ] as const;
    const WANTED = "failed|WEB_FETCH_UNREACHABLE";
    const opened = async (
      endings: readonly Parameters<ReturnType<typeof world.scene>["run"]>[0][],
      target = WANTED,
    ) => {
      const scene = world.scene({ endingsGoOn: true });
      for (const run of endings) scene.run({ tools: missed, ...run });
      return scene.read("toolerror", target);
    };
    const done = {
      at: "2026-12-19T00:00:00.000Z",
      ending: { kind: "done", succeeded: 2 },
    } as const;

    it("出错的几轮最后都办成了，才说不用管", async () => {
      const page = await opened([
        { ...done, text: "周末去哪家书店" },
        { ...done, at: "2026-12-20T00:00:00.000Z", text: "明早的电车停不停" },
      ]);
      expect(page.title).toBe("网页打不开");
      expect(verdictOf(page)).toMatchObject({
        judgement: "good",
        title: "不用管：出错的 2 轮最后都办成了",
        detail: "页面不存在、要登录，或者网站不让读。",
      });
      expect(shown(rowsUnder(page, "周末去哪家书店"))).toEqual([
        ["这一轮最后", "办成了", null],
        ["打开网页", null, "12-19 09:00"],
      ]);
    });

    it("有一轮没办到底、办不到或失败了，就说要看一眼，并写清是哪一轮", async () => {
      for (const [last, words] of [
        [{ ending: { kind: "untried", failed: 1, wentOn: 1 } }, "没办到底"],
        [{ ending: { kind: "cannot", failed: 1 } }, "办不到"],
        [{ failure: "PI_MODEL_UNAVAILABLE" }, "失败了"],
      ] as const) {
        const page = await opened([
          done,
          { at: "2026-12-20T00:00:00.000Z", text: "比较三家搬家公司", ...last },
        ]);
        expect(verdictOf(page)).toMatchObject({
          judgement: "bad",
          title: "要看一眼：2 轮里有 1 轮没办到底",
        });
        expect(rowsUnder(page, "比较三家搬家公司")[0]).toMatchObject({
          value: words,
          valueTone: "red",
        });
      }
    });

    it("看不出结果的不装作没事：拿不准、没核对、你叫停、只是聊天都写说不准", async () => {
      for (const last of [
        { ending: { kind: "could_start", failed: 1 } },
        { ending: { kind: "unchecked" } },
        { ending: { kind: "chat" } },
        { status: "cancelled" },
        {},
      ] as const) {
        const alone = await opened([{ at: "2026-12-20T00:00:00.000Z", ...last }]);
        expect(verdictOf(alone)).toMatchObject({
          judgement: "unsure",
          title: "说不准：出错的 1 轮，看不出办没办成",
        });
        const mixed = await opened([done, { at: "2026-12-20T00:00:00.000Z", ...last }]);
        expect(verdictOf(mixed)).toMatchObject({
          judgement: "unsure",
          title: "说不准：出错的 2 轮里，有 1 轮看不出办没办成",
        });
      }
    });

    it("没登记过的报错按工具说话，不把代号露出来", async () => {
      const scene = world.scene({ endingsGoOn: true });
      scene.run({
        ...done,
        tools: [
          { tool: "web_fetch", outcome: "failed", errorCode: "SOMETHING_OLD" },
          { tool: "web_fetch", outcome: "failed" },
        ],
      });
      const [reason] = rowsUnder(await scene.read("failed"), "执行出错的原因");
      expect([reason?.title, reason?.value]).toEqual(["打开网页没成功", "2 次"]);
      const page = await scene.read("toolerror", reason?.open?.target ?? null);
      expect(page.title).toBe("打开网页没成功");
      expect(verdictOf(page).detail).toBe("这是工具自己报的错，原文在每一步里。");
      expect(JSON.stringify(page.blocks)).not.toContain("SOMETHING_OLD");
    });
  });

  it("没有失败写好；一轮都没有写还看不出来", async () => {
    const fine = world.scene();
    fine.run({ at: "2026-12-19T00:00:00.000Z" });
    expect(verdictOf(await fine.read("failed"))).toMatchObject({
      judgement: "good",
      title: "这 7 天没有一轮失败",
    });
    expect(verdictOf(await world.scene().read("failed")).judgement).toBe("unsure");
  });
});

describe("[ADR-0386] 每一轮", () => {
  it("分得清回你的和自己跑的，可以只看一种、按最慢最贵排", async () => {
    const scene = world.scene();
    scene.run({
      at: "2026-12-20T00:00:00.000Z",
      text: "快的",
      firstTextAfterSeconds: 2,
      costMicros: 900_000,
    });
    scene.run({
      at: "2026-12-20T01:00:00.000Z",
      text: "慢的",
      firstTextAfterSeconds: 40,
      costMicros: 100_000,
    });
    scene.run({
      at: "2026-12-20T02:00:00.000Z",
      source: "schedule",
      text: "新邮件：退款",
      lastsSeconds: 8,
    });
    scene.run({ at: "2026-12-20T03:00:00.000Z", text: "停掉的", status: "cancelled" });
    const list = async (target: string) => {
      const page = await scene.read("runs", target);
      return blocksOf(page, "card")[0]?.rows.map((row) => [row.title, row.icon]);
    };
    expect(await list("all|newest")).toEqual([
      ["停掉的", "chat"],
      ["新邮件：退款", "bolt"],
      ["慢的", "chat"],
      ["快的", "chat"],
    ]);
    expect(await list("own|newest")).toEqual([["新邮件：退款", "bolt"]]);
    expect(await list("halted|newest")).toEqual([["停掉的", "chat"]]);
    expect(await list("mine|slowest")).toEqual([
      ["慢的", "chat"],
      ["快的", "chat"],
    ]);
    expect(await list("mine|costliest")).toEqual([
      ["快的", "chat"],
      ["慢的", "chat"],
    ]);
  });

  it("问模型之前就等了很久的一轮，写排队和准备，不说成都在准备", async () => {
    const scene = world.scene();
    const id = scene.run({
      at: "2026-12-20T00:00:00.000Z",
      text: "看看邮件",
      firstTextAfterSeconds: 200,
      lastsSeconds: 222,
    });
    expect(blocksOf(await scene.read("run", id), "verdict")[0]).toMatchObject({
      judgement: "bad",
      detail: "目标 10 秒。一多半在排队和准备，花了不到 $0.01",
    });
  });

  it("[ADR-0395] 记下了几点真正开始的一轮，分清是在排队还是在准备", async () => {
    const scene = world.scene();
    const slow = { firstTextAfterSeconds: 200, lastsSeconds: 222 };
    const report = scene.run({ at: "2026-12-20T00:00:00.000Z", text: "写月结报告" });
    const waited = scene.run({
      ...slow,
      at: "2026-12-20T00:01:00.000Z",
      startedAfterSeconds: 190,
      waitedFor: report,
    });
    const atOnce = scene.run({ ...slow, at: "2026-12-20T00:10:00.000Z", startedAfterSeconds: 0 });
    const detailOf = async (id: string) =>
      (blocksOf(await scene.read("run", id), "verdict")[0] as { detail: string }).detail;
    expect(await detailOf(waited)).toBe("目标 10 秒。一多半在排队，花了不到 $0.01");
    expect(await detailOf(atOnce)).toBe("目标 10 秒。一多半在准备，花了不到 $0.01");
  });

  it("[ADR-0395] 标坏：你的话因为别的活等过了上限，写明几句、最久多久，点进去就是那几轮", async () => {
    const scene = world.scene();
    const at = "2026-12-20T00:00:00.000Z";
    const report = scene.run({ at, text: "写月结报告" });
    scene.run({ at, startedAfterSeconds: 8, waitedFor: report });
    scene.run({ at, startedAfterSeconds: 60, waitedFor: report, source: "schedule" });
    scene.run({ at, startedAfterSeconds: 60 });
    expect(verdictOf(await scene.read("jobs"))).not.toMatchObject({ judgement: "bad" });
    const mail = scene.run({
      at,
      text: "有什么新邮件",
      startedAfterSeconds: 223,
      waitedFor: report,
    });
    expect(verdictOf(await scene.read("jobs"))).toMatchObject({
      judgement: "bad",
      title: "你的话等别的活等太久：1 句",
      detail: "最久等了 3.7 分钟，上限 8 秒",
    });
    const listed = rowsUnder(await scene.read("runs", "only:waited"), "等别的活等太久的 · 1 轮");
    expect(listed.map((entry) => entry.open?.target)).toEqual([mail]);
  });

  it("[ADR-0395] 让到后台的活没做成，标成停在半路；做完的不标", async () => {
    const scene = world.scene();
    const at = "2026-12-20T00:00:00.000Z";
    scene.setAside(scene.run({ at, text: "写月结报告" }));
    expect(verdictOf(await scene.read("jobs"))).toMatchObject({
      judgement: "good",
      title: "1 件都结束了",
    });
    scene.setAside(scene.run({ at, text: "订机票", status: "failed" }));
    expect(verdictOf(await scene.read("jobs"))).toMatchObject({
      judgement: "bad",
      title: "2 件里 1 件停在半路",
      detail: "没做成",
    });
    expect(JSON.stringify(await scene.read("jobs"))).toContain("订机票");
  });
});

describe("[ADR-0412-D6] 记忆找得对不对", () => {
  const direct = { id: "d", ok: true, kind: "direct" } as const;
  const linked = { id: "i", ok: false, kind: "inferential" } as const;
  const exam = {
    suite: "recall-pick",
    title: "挑得对不对",
    asksModel: true,
    passed: true,
  } as const;

  const tileTone = async (scene: ReturnType<typeof world.scene>) =>
    blocksOf(await scene.read("home"), "tiles")
      .flatMap(({ tiles }) => tiles)
      .find(({ title }) => title === "记忆找得对不对")?.valueTone;

  it("按这场考试自己的线说过没过：过线写好，没过线写坏，同一道题这次对那次错不算变差", async () => {
    const scene = world.scene();
    scene.evalRound({ ...exam, at: "2026-12-19T00:00:00.000Z", questions: [direct, linked] });
    scene.evalRound({
      ...exam,
      at: "2026-12-20T00:00:00.000Z",
      questions: [
        { ...direct, ok: false },
        { ...linked, ok: true },
      ],
    });
    expect(verdictOf(await scene.read("recall"))).toEqual({
      kind: "verdict",
      judgement: "good",
      title: "2 道题答对 1 道，过线",
      detail: "12-20 考的",
    });
    expect(await tileTone(scene)).toBe("ink");
    scene.evalRound({
      ...exam,
      passed: false,
      at: "2026-12-21T00:00:00.000Z",
      questions: [{ ...direct, ok: false }, linked],
    });
    expect(verdictOf(await scene.read("recall"))).toMatchObject({
      judgement: "bad",
      title: "挑得对不对：没过线",
    });
    expect(await tileTone(scene)).toBe("red");
  });

  it("上线时没有相关改动就写沿用哪天的成绩，首页那一格也这么写", async () => {
    const scene = world.scene();
    scene.evalRound({
      ...exam,
      at: "2026-12-19T00:00:00.000Z",
      stillStandsAt: "2026-12-21T00:00:00.000Z",
      questions: [direct],
    });
    expect(verdictOf(await scene.read("recall")).detail).toBe("没有相关改动，沿用 12-19 的成绩");
    expect(JSON.stringify(await scene.read("home"))).toContain("没有相关改动，沿用 12-19 的成绩");
  });

  it("三类题分开，点进去是没答对的原题；以前只比字面像不像的成绩留作对照，不参与好坏；检查评分的那套和没标题的不列", async () => {
    const scene = world.scene();
    for (const day of [19, 20, 21])
      scene.evalRound({
        ...exam,
        at: `2026-12-${day}T00:00:00.000Z`,
        questions: [direct, linked],
      });
    for (const ok of [true, false])
      scene.evalRound({
        suite: "memory-retrieval",
        title: "记忆检索",
        at: `2026-12-${ok ? 17 : 18}T00:00:00.000Z`,
        questions: [{ ...direct, ok }],
      });
    scene.evalRound({
      suite: "answer-graders",
      title: "评分器自检",
      at: "2026-12-21T00:00:00.000Z",
      questions: [direct],
    });
    scene.evalRound({
      suite: "jarvis-test",
      title: null,
      at: "2026-12-21T00:00:00.000Z",
      questions: [direct],
    });
    const page = await scene.read("recall");
    expect(verdictOf(page).judgement).toBe("good");
    expect(shown(rowsUnder(page, "2 道考题"))).toEqual([
      ["直接问", "1 / 1", "例如“题目 d”"],
      ["没直说，要自己联想", "0 / 1", "例如“题目 i”"],
    ]);
    expect(shown(rowsUnder(page, "以前只比字面像不像时的成绩，留作对照"))).toEqual([
      ["记忆检索", "0 / 1", null],
    ]);
    expect(JSON.stringify(page)).toContain("12-19 到 12-21，连着 3 次一样");
    expect(JSON.stringify(page)).not.toContain("评分器自检");
    const missed = await scene.read("suite", "recall-pick|inferential");
    expect(missed.title).toBe("没直说，要自己联想");
    expect(rowsUnder(missed, "错的题").map((row) => row.title)).toEqual(["题目 i"]);
  });

  it("图的两头就是第一次和最后一次考试的时间，不写成还没到的时间", async () => {
    const scene = world.scene();
    const exams = [
      "2026-12-19T09:42:00.000Z",
      "2026-12-20T02:00:00.000Z",
      "2026-12-21T02:39:00.000Z",
    ];
    for (const at of exams) scene.evalRound({ ...exam, at, questions: [direct, linked] });
    const chart = blocksOf(await scene.read("recall"), "timeline")[0];
    expect(chart).toMatchObject({
      from: Date.parse("2026-12-19T09:42:00.000Z"),
      to: Date.parse("2026-12-21T02:39:00.000Z"),
      points: exams.map((at) => ({ t: Date.parse(at) })),
    });
  });

  it("全答对写好，没有成绩写还看不出来", async () => {
    const scene = world.scene();
    scene.evalRound({ ...exam, at: "2026-12-19T00:00:00.000Z", questions: [direct] });
    expect(verdictOf(await scene.read("recall")).judgement).toBe("good");
    expect(verdictOf(await world.scene().read("recall"))).toMatchObject({
      judgement: "unsure",
      title: "还看不出来：还没有成绩",
    });
  });
});

describe("[ADR-0386] 改动有没有让它变差", () => {
  const eachDay = (scene: DeveloperScene, days: readonly number[], seconds: number, perDay = 8) => {
    for (const day of days)
      chats(scene, perDay, {
        from: `2026-12-${String(day).padStart(2, "0")}T01:00:00.000Z`,
        firstTextAfterSeconds: seconds,
        tools: [{ tool: "web_search" }],
      });
  };

  it("说出从哪天起变慢、前后各多少，那天没有上线就直接写对不上", async () => {
    const scene = world.scene();
    eachDay(scene, [14, 15, 16, 17], 3);
    eachDay(scene, [18, 19, 20, 21], 25);
    scene.release("2026-12-16T00:00:00.000Z", "aaaaaaaaaaaa", "换了输入框", 77);
    const page = await scene.read("changes");
    expect(verdictOf(page)).toEqual({
      kind: "verdict",
      judgement: "bad",
      title: "12 月 18 日起，用工具的轮次变慢了",
      detail: "10 秒内开口从 100%（32 轮）变成 0%（32 轮）。那天没有上线，对不上任何一次改动",
    });
    expect(rowsUnder(page, "12 月 18 日上线了什么").map((row) => row.title)).toEqual([
      "这天没有上线",
    ]);
    const other = await scene.read("changes", "2026-12-16");
    expect(shown(rowsUnder(other, "12 月 16 日上线了什么"))).toEqual([
      ["换了输入框", null, "12-16 09:00 · #77"],
    ]);
  });

  it("那天换了主对话的模型就写明从哪个换成哪个，不只数上线几次", async () => {
    const scene = world.scene();
    const day = (date: string, seconds: number, models: readonly string[]) => {
      for (const [index, model] of models.entries())
        chats(scene, 4, {
          from: `2026-12-${date}T0${index + 1}:00:00.000Z`,
          firstTextAfterSeconds: seconds,
          input: 1000,
          model,
        });
    };
    const before = "claude-2/before-model";
    const after = "opencode-go/deepseek-v4.1-flash";
    const group = "group/himawari-main";
    for (const date of ["15", "16", "17"]) day(date, 3, [before, before]);
    day("18", 25, [before, after, after]);
    for (const date of ["19", "20", "21"]) day(date, 25, [group, group]);
    scene.release("2026-12-18T00:00:00.000Z", "aaaaaaaaaaaa", "换了输入框", 77);
    expect(verdictOf(await scene.read("changes"))).toMatchObject({
      judgement: "bad",
      title: "12 月 18 日起，不用工具的轮次变慢了",
      detail:
        "10 秒内开口从 100%（24 轮）变成 0%（36 轮）。那天主对话的模型从 before-model 换成了 deepseek-v4.1-flash，另外上线 1 次",
    });
  });

  it("那天只是偶尔用了一次别的模型，主对话的模型没换，就不说换了", async () => {
    const scene = world.scene();
    for (const date of [14, 15, 16, 17, 18, 19, 20, 21])
      chats(scene, 8, {
        from: `2026-12-${date}T01:00:00.000Z`,
        firstTextAfterSeconds: date < 18 ? 3 : 25,
        input: 1000,
        model: "claude-2/before-model",
      });
    chats(scene, 1, {
      from: "2026-12-18T05:00:00.000Z",
      firstTextAfterSeconds: 25,
      input: 1000,
      model: "opencode-go/deepseek-v4.1-flash",
    });
    expect(verdictOf(await scene.read("changes"))).toMatchObject({
      detail: "10 秒内开口从 100%（32 轮）变成 0%（33 轮）。那天没有上线，对不上任何一次改动",
    });
  });

  it("前后一样写看不出变化；前后不满 20 轮，差再大也写还看不出来", async () => {
    const steady = world.scene();
    eachDay(steady, [14, 15, 16, 17, 18, 19, 20, 21], 3);
    expect(verdictOf(await steady.read("changes"))).toMatchObject({
      judgement: "good",
      title: "看不出变化",
    });
    const few = world.scene();
    eachDay(few, [16, 17], 3, 4);
    eachDay(few, [18, 19], 25, 4);
    expect(verdictOf(await few.read("changes"))).toMatchObject({
      judgement: "unsure",
      title: "还看不出来：只有 16 轮",
    });
  });
});

describe("[ADR-0386] 重算以前的内容", () => {
  it("命中不到底线标坏，够 20 次而且都命中写好，不满 20 次写还看不出来", async () => {
    const poor = world.scene();
    chats(poor, 20, { input: 1000, cacheRead: 100 });
    expect(verdictOf(await poor.read("cache"))).toMatchObject({
      judgement: "bad",
      title: "命中 10%，没到底线 85%",
    });
    const fine = world.scene();
    chats(fine, 20, { input: 1000, cacheRead: 1000 });
    expect(verdictOf(await fine.read("cache"))).toMatchObject({ judgement: "good" });
    const few = world.scene();
    chats(few, 19, { input: 1000, cacheRead: 0 });
    expect(verdictOf(await few.read("cache"))).toMatchObject({
      judgement: "unsure",
      title: "还看不出来：这 7 天只问了模型 19 次",
    });
  });
});

describe("[ADR-0386] 首页", () => {
  it("都正常时写没有要看的，四张小图和三样替你做的事都在", async () => {
    const scene = world.scene();
    healthyProactive(scene);
    chats(scene, 40, { input: 1000, cacheRead: 1000, costMicros: 10_000, text: "你好" });
    const home = await scene.read("home");
    expect(verdictOf(home)).toEqual({
      kind: "verdict",
      judgement: "good",
      title: "都正常，没有要看的",
      detail: null,
    });
    expect(
      blocksOf(home, "tiles")[0]?.tiles.map(({ title, value, suffix, caption }) => [
        title,
        value,
        suffix,
        caption,
      ]),
    ).toEqual([
      ["快不快", "100%", null, null],
      ["花费", "$0.40", null, "比前 7 天多 $0.40"],
      ["出错", "0", "轮", "前 7 天失败过 0 轮"],
      ["记忆找得对不对", "—", null, "还没有成绩"],
    ]);
    expect(rowsUnder(home, "每一轮").map((row) => row.title)).toEqual([
      "发给模型的内容",
      "你好",
      "你好",
      "全部轮次",
    ]);
    expect(shown(rowsUnder(home, "替你做的事"))).toEqual([
      ["主动", "开口 0 次", "看了 7 件事"],
      ["接应用办事", "办成 0 件", "近 30 天"],
      ["后台的活", "没有", null],
    ]);
  });

  it("坏的排在要看一眼的前面，变慢只说一次", async () => {
    const scene = world.scene();
    healthyProactive(scene);
    for (let day = 17; day <= 21; day += 1)
      scene.wake({ at: `2026-12-${day}T10:00:00.000Z`, kind: "review", outcome: "silent" });
    chats(scene, 30, { from: "2026-12-14T01:00:00.000Z", tools: [{ tool: "web_search" }] });
    chats(scene, 30, {
      from: "2026-12-18T01:00:00.000Z",
      firstTextAfterSeconds: 30,
      tools: [{ tool: "web_search" }],
    });
    const home = await scene.read("home");
    expect(verdictOf(home)).toMatchObject({ judgement: "bad", title: "2 件要看" });
    expect(shown(blocksOf(home, "card")[0]?.rows ?? [])).toEqual([
      ["要用工具时，开口慢", "0%", "10 秒内开口的占比，目标 90%"],
      ["主动：自己回顾，一次没开口", "5 次", "连着 5 次没开口就提醒你看一眼"],
    ]);
  });
});

describe("[ADR-0386] 每一页都守的规矩", () => {
  const PAGES: readonly DeveloperScreenName[] = [
    "home",
    "proactive",
    "reviews",
    "stuck",
    "errands",
    "jobs",
    "failed",
    "ttft",
    "cache",
    "machine",
    "recall",
    "changes",
    "money",
    "unconfirmed",
  ];

  it("什么都没有的时候，每一页第一块也是结论，而且没有一页写成坏", async () => {
    const scene = world.scene();
    for (const page of PAGES)
      expect([page, verdictOf(await scene.read(page)).judgement]).not.toEqual([page, "bad"]);
  });

  it("[I-261229-wbcy] 点得动的每一行打开都有东西，看不见内部代号", async () => {
    const scene = world.scene();
    healthyProactive(scene);
    chats(scene, 20, {
      input: 1000,
      cacheRead: 100,
      costMicros: 10_000,
      text: "你好",
      tools: [
        { tool: "web_fetch", outcome: "failed", errorCode: "WEB_FETCH_UNREACHABLE" },
        { tool: "web_fetch", outcome: "failed", errorCode: "SOMETHING_NEVER_SEEN" },
        { tool: "bash", outcome: "not_dispatched", errorCode: "approval_denied" },
        { tool: "read" },
      ],
      firstTextAfterSeconds: 30,
      compacted: true,
    });
    scene.run({ at: "2026-12-20T00:00:00.000Z", failure: "PI_MODEL_UNAVAILABLE", text: "失败的" });
    scene.run({ at: "2026-12-20T00:00:00.000Z", failure: "RUN_EXECUTION_DEADLINE_EXCEEDED" });
    scene.run({ at: "2026-12-20T00:00:00.000Z", failure: "SOMETHING_NEVER_SEEN" });
    scene.run({ at: "2026-12-20T00:00:00.000Z", status: "cancelled", text: "停掉的" });
    const told = scene.run({ at: "2026-12-20T00:00:00.000Z", source: "schedule", text: "新邮件" });
    scene.wake({ at: "2026-12-20T00:00:00.000Z", kind: "mail", outcome: "told", runId: told });
    scene.action({ at: "2026-12-20T00:00:00.000Z", capability: FILE, title: "改了简历" });
    scene.action({ at: "2026-12-20T00:00:00.000Z", capability: "app:unknown", title: "办了别的" });
    scene.release("2026-12-16T00:00:00.000Z", "aaaaaaaaaaaa", "换了输入框", 77);
    scene.evalRound({
      suite: "recall-pick",
      title: "挑得对不对",
      at: "2026-12-21T00:00:00.000Z",
      questions: [
        { id: "a", ok: false, kind: "direct" },
        { id: "b", ok: true, kind: "inferential" },
      ],
    });
    const visited = new Map<string, number>();
    const opened: string[] = [];
    const queue: { screen: DeveloperScreenName; target: string | null }[] = [
      { screen: "home", target: null },
    ];
    const problems: string[] = [];
    for (let next = queue.shift(); next; next = queue.shift()) {
      const key = `${next.screen}:${next.target}`;
      const count = visited.get(next.screen) ?? 0;
      if (opened.includes(key) || count >= (next.screen === "runs" ? 12 : 2)) continue;
      visited.set(next.screen, count + 1);
      opened.push(key);
      const page = await scene.read(next.screen, next.target);
      const cards = blocksOf(page, "card").flatMap((card) => card.rows);
      if (
        (next.screen === "runs" || next.screen === "errand" || next.screen === "cause") &&
        cards.every((row) => row.open === null)
      )
        problems.push(`${key} 打开是空的`);
      const titles = [
        page.title,
        ...blocksOf(page, "section").map((block) => block.title),
        ...(["step", "text", "misscall", "run", "server"].includes(next.screen)
          ? []
          : cards.flatMap((row) => [row.title, row.detail, row.value])),
        ...blocksOf(page, "verdict").flatMap((block) => [block.title, block.detail]),
        ...blocksOf(page, "headline").flatMap((block) =>
          block.items.flatMap((item) => [item.value, item.label, item.sub]),
        ),
      ];
      for (const title of titles)
        if (title !== null && /[A-Z]{3,}_|[a-z]+[-_][a-z]+|\{"/u.test(title))
          problems.push(`${key} 露出代号：${title}`);
      for (const row of cards) if (row.open) queue.push(row.open);
      for (const tile of blocksOf(page, "tiles").flatMap((block) => block.tiles))
        queue.push(tile.open);
    }
    expect(problems).toEqual([]);
    expect(visited.get("runs")).toBeGreaterThan(3);
    expect(visited.get("toolerror")).toBe(2);
    expect(visited.size).toBeGreaterThan(12);
  });
});

describe("[ADR-0386] 手机上还没更新的包问旧页名", () => {
  const SUCCESSORS = [
    ["context", null, "每一轮"],
    ["tools", null, "出错"],
    ["quality", null, "出错"],
    ["evals", null, "记忆找得对不对"],
    ["feature", "memory", "记忆找得对不对"],
    ["feature", "apps", "接应用办事"],
    ["feature", "proactive", "主动"],
    ["feature", "tasks", "后台的活"],
    ["feature", "unheard", "开发者"],
  ] as const;

  it.each(SUCCESSORS)("%s（%s）给出接替它的页：%s", async (screen, target, title) => {
    const page = await world.scene().read(screen, target);
    expect(page.title).toBe(title);
    expect(page.target).toBeNull();
    expect(page.blocks.length).toBeGreaterThan(0);
  });

  it("每个旧页名都有接替的页", () => {
    expect([...new Set(SUCCESSORS.map(([screen]) => screen))].sort()).toEqual(
      [...RETIRED_DEVELOPER_SCREENS].sort(),
    );
  });
});

describe("[ADR-0400] 有没有办到底", () => {
  const LIVE = { endingsGoOn: true } as const;
  const done = { kind: "done", succeeded: 3 } as const;
  const fell = {
    kind: "untried",
    succeeded: 1,
    failed: 2,
    wentOn: 1,
    firstGap: "untried",
  } as const;
  const homeIssues = async (scene: DeveloperScene) => {
    const { blocks } = await scene.read("home");
    const issues = blocks[1];
    return issues?.kind === "card" ? issues.rows.map(({ title }) => title) : [];
  };
  const homeRow = async (scene: DeveloperScene) =>
    rowsUnder(await scene.read("home"), "每一轮").find(({ title }) => title === "有没有办到底");

  it("标坏：7 天里 2 件接着办过还是没成，上首页，点进去就是那两件", async () => {
    const scene = world.scene(LIVE);
    chats(scene, 22, { ending: done });
    chats(scene, 3, { from: "2026-12-19T00:00:00.000Z", ending: { kind: "chat" } });
    scene.run({ at: "2026-12-20T12:40:00.000Z", text: "把名单整理成表格", ending: fell });
    scene.run({ at: "2026-12-21T01:12:00.000Z", text: "周六哪家牙医能约", ending: fell });
    scene.run({ at: "2026-12-18T11:05:00.000Z", ending: { kind: "unchecked" } });
    const page = await scene.read("endings");
    expect(verdictOf(page)).toEqual({
      kind: "verdict",
      judgement: "bad",
      title: "2 件没办到底就停了",
      detail: "这 7 天 24 件，另有 1 件没核对",
    });
    expect(shown(rowsUnder(page, "怎么停下的"))).toEqual([
      ["没办到底", "2 件", "四种都不是就停了"],
      ["办成了", "22 件", null],
      ["没核对", "1 件", "那会儿没核对成，不算好也不算坏"],
    ]);
    expect(shown(rowsUnder(page, "停下前发现没办到底，接着办"))).toEqual([
      ["接着办过", "2 件", null],
      ["后来办成了", "0 件", null],
    ]);
    expect(blocksOf(page, "text").map(({ body }) => body)).toEqual(["只是聊天的 3 轮不算。"]);
    const listed = await scene.read("endings", "gap");
    expect(listed.title).toBe("没办到底");
    expect(shown(blocksOf(listed, "card")[0]?.rows ?? [])).toEqual([
      ["周六哪家牙医能约", null, "12-21 10:12 · 差在：还有没试过的路就停了"],
      ["把名单整理成表格", null, "12-20 21:40 · 差在：还有没试过的路就停了"],
    ]);
    expect(blocksOf(await scene.read("home"), "card")[0]?.rows).toContainEqual(
      expect.objectContaining({
        title: "有没有办到底",
        value: "2 件没有",
        valueTone: "red",
        detail: "最近一件差在：还有没试过的路就停了",
        open: { screen: "endings", target: null },
      }),
    );
    expect(await homeRow(scene)).toMatchObject({ value: "2 件没有", valueTone: "red" });
  });

  it("只有 1 件，或 2 件隔了超过 7 天，要看一眼但不标坏；不满 20 件也照样提醒", async () => {
    for (const days of [["2026-12-20"], ["2026-12-02", "2026-12-20"]]) {
      const scene = world.scene(LIVE);
      for (const day of days) scene.run({ at: `${day}T00:00:00.000Z`, ending: fell });
      const page = await scene.read("endings", null, { from: "2026-11-25T00:00:00.000Z" });
      expect(verdictOf(page)).toMatchObject({
        judgement: "unsure",
        title: `${days.length} 件没办到底就停了`,
      });
    }
  });

  it("不标坏：接着办以后都办成了，首页最上面不出现它", async () => {
    const scene = world.scene(LIVE);
    chats(scene, 18, { ending: done });
    chats(scene, 2, {
      from: "2026-12-21T00:00:00.000Z",
      ending: { ...done, wentOn: 1, firstGap: "unproven" },
    });
    scene.run({ at: "2026-12-21T03:00:00.000Z", ending: { kind: "needs_owner", succeeded: 1 } });
    scene.run({ at: "2026-12-21T04:00:00.000Z", ending: { kind: "waiting", waiting: 1 } });
    scene.run({ at: "2026-12-21T05:00:00.000Z", ending: { kind: "cannot", failed: 1 } });
    const page = await scene.read("endings");
    expect(verdictOf(page)).toEqual({
      kind: "verdict",
      judgement: "good",
      title: "每件都有着落",
      detail: "这 7 天 23 件，接着办过 2 件，办成 2 件",
    });
    expect(shown(rowsUnder(page, "怎么停下的"))).toEqual([
      ["办成了", "20 件", null],
      ["差你一步", "1 件", "有卡或问题在等你"],
      ["在等", "1 件", "挂着提醒或任务，会自己回来"],
      ["办不到", "1 件", "说清了为什么"],
    ]);
    expect(await homeIssues(scene)).not.toContain("有没有办到底");
    expect(await homeRow(scene)).toMatchObject({ value: "都有着落", valueTone: "ink" });
    const nudged = await scene.read("endings", "on");
    expect(nudged.title).toBe("接着办过的");
    expect(blocksOf(nudged, "card")[0]?.rows).toHaveLength(2);
  });

  it("不满 20 件写还看不出来；模型没把握的单独一行，不算没办到底", async () => {
    const scene = world.scene(LIVE);
    chats(scene, 19, { ending: done });
    scene.run({ at: "2026-12-21T03:00:00.000Z", ending: { kind: "untried", succeeded: 1 } });
    const page = await scene.read("endings");
    expect(verdictOf(page)).toEqual({
      kind: "verdict",
      judgement: "unsure",
      title: "还看不出来：只有 19 件",
      detail: "满 20 件才判好坏",
    });
    expect(shown(rowsUnder(page, "怎么停下的"))).toEqual([
      ["办成了", "19 件", null],
      ["拿不准", "1 件", "核对的模型没把握，没有催"],
    ]);
    expect(await homeIssues(scene)).not.toContain("有没有办到底");
    expect(verdictOf(await world.scene(LIVE).read("endings"))).toMatchObject({
      judgement: "unsure",
      title: "还看不出来：这 7 天一件都没有",
    });
  });

  it("还没打开时只记着看：会催的不标坏、不上首页", async () => {
    const scene = world.scene();
    chats(scene, 25, { ending: done });
    chats(scene, 4, {
      from: "2026-12-21T00:00:00.000Z",
      text: "查机场怎么走",
      ending: { kind: "promised", succeeded: 1, wouldGoOn: true },
    });
    const page = await scene.read("endings");
    expect(verdictOf(page)).toEqual({
      kind: "verdict",
      judgement: "unsure",
      title: "先记着看，还没开始催",
      detail: "不用催的攒了 25 件，满 50 件、逐条看过才打开",
    });
    expect(rowsUnder(page, "怎么停下的")[0]).toMatchObject({
      title: "会催的",
      value: "4 件",
      valueTone: "ink",
      detail: "打开以后，这几件会接着办",
    });
    expect((await scene.read("endings", "gap")).title).toBe("会催的");
    expect(await homeIssues(scene)).not.toContain("有没有办到底");
    expect(await homeRow(scene)).toMatchObject({ value: "先记着看", valueTone: "ink" });
  });

  it("一轮都没核对过时，首页不放这一行；记下第一轮以后才放", async () => {
    const scene = world.scene();
    chats(scene, 3, {});
    expect(await homeRow(scene)).toBeUndefined();
    scene.run({ at: "2026-12-21T06:00:00.000Z", ending: { kind: "chat" } });
    expect(await homeRow(scene)).toMatchObject({ value: "先记着看" });
  });

  it("一轮的最上面写怎么停的、凭什么、停下前发现了什么；只是聊天的不写", async () => {
    const scene = world.scene(LIVE);
    const nudged = scene.run({
      at: "2026-12-21T06:03:00.000Z",
      ending: { ...done, failed: 1, wentOn: 1, firstGap: "unproven" },
    });
    const short = scene.run({ at: "2026-12-21T07:00:00.000Z", ending: fell });
    const talk = scene.run({ at: "2026-12-21T08:00:00.000Z", ending: { kind: "chat" } });
    const page = await scene.read("run", nudged);
    expect(verdictOf(page)).toEqual({
      kind: "verdict",
      judgement: "good",
      title: "办成了",
      detail: "4 步里成了 3 步",
    });
    expect(shown(rowsUnder(page, "停下前发现"))).toEqual([
      ["交之前没打开看过", null, "接着办了一次"],
    ]);
    expect(verdictOf(await scene.read("run", short))).toMatchObject({
      judgement: "bad",
      title: "没办到底",
      detail: "接着办过一次，还是没成",
    });
    expect((await scene.read("run", talk)).blocks[0]?.kind).toBe("text");
  });
});
