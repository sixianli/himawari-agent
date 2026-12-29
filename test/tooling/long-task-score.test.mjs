import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  datasetProblems,
  firstShownAt,
  heldByBudgetSeconds,
  longTaskResultQuestion,
  questionSha256,
  scoreLongTask,
  scoreReply,
} from "../../scripts/evals/long-task-score.mjs";
import { resultProblems } from "../../scripts/evals/suites.mjs";

const dataset = JSON.parse(
  readFileSync(path.join(repositoryRoot, "test/fixtures/long-task-eval/questions.json"), "utf8"),
);
const calibration = JSON.parse(
  readFileSync(
    path.join(repositoryRoot, "test/fixtures/long-task-eval/judge-calibration.json"),
    "utf8",
  ),
);
const ruleIds = calibration.rules.map((rule) => rule.id);
const byId = new Map(dataset.questions.map((question) => [question.id, question]));

function outcome(question, overrides = {}) {
  return {
    ending: "quiet",
    turnsSent: question.turns.length,
    answers: [],
    toolCalls: 12,
    workspace: {},
    ...overrides,
  };
}

const expense = byId.get("long/expense-report");
const triage = byId.get("long/triage-stop-resume");
const trip = byId.get("long/trip-replan");
const months = byId.get("long/compare-months");
const undo = byId.get("long/undo-organize");
const apartments = byId.get("long/apartments-midrun-constraint");
const meals = byId.get("long/meal-plan-five-turns");
const subscriptions = byId.get("long/subscriptions-fx-dedupe");
const rename = byId.get("long/rename-stop-continue");
const recall = byId.get("long/recall-early-conditions");
const inventory = byId.get("long/inventory-correction");
const seeded = (question) =>
  Object.fromEntries(question.files.map((file) => [file.path, file.content]));

const expenseCsv = [
  "日期,商家,类别,金额,收据号",
  "2026-11-12,JR東海 東海道新幹線,交通,14720,R-2201",
  "2026-11-25,焼肉 牛角 天神店,餐费,9870,R-2215",
  "合计,,,129780,",
].join("\n");

describe("长任务多轮题的题集", () => {
  it("每道题都是多轮、写了工作区文件和判分条件", () => {
    expect(datasetProblems(dataset, ruleIds)).toEqual([]);
    expect(dataset.questions.length).toBeGreaterThanOrEqual(11);
    for (const question of dataset.questions) expect(question.turns.length).toBeGreaterThan(0);
  });

  it("拦下不是多轮、路径越界或判分条件写错的题", () => {
    expect(
      datasetProblems({
        questions: [
          { id: "a", message: "做事", turns: [], expect: { minToolCalls: 1 } },
          {
            id: "b",
            message: "做事",
            turns: [{ say: "继续", afterToolCalls: 0 }],
            files: [{ path: "../外面.txt", content: "x" }],
            expect: { finalAnswerIncludesAny: ["不是词组"], guess: true },
          },
          {
            id: "b",
            message: "做事",
            turns: [{ say: "继续" }],
            expect: {
              workspaceForbid: [{ dir: "分诊", includesAny: ["P0"] }],
              movedFiles: [{ from: "不在预放里.txt", to: "x.txt" }],
            },
          },
        ],
      }),
    ).toEqual([
      "a 至少要有一句后面的话（turns），不然不是多轮",
      "b 的 afterToolCalls 要是正整数",
      "b 的 files 要写工作区里的相对路径和内容",
      "b 的 expect 有不认识的 guess",
      "b 的 finalAnswerIncludesAny 要是非空的备选词组列表",
      "b 重复",
      "b 的 workspaceForbid 要写 dir、nameIncludes、includesAny",
      "b 的 movedFiles 每条要写 from、to，from 得是预放的文件",
    ]);
  });

  it("题的指纹不随字段顺序变", () => {
    const reordered = Object.fromEntries(Object.entries(expense).reverse());
    expect(questionSha256(reordered)).toBe(questionSha256(expense));
  });
});

describe("长任务题交给评测总账的每题结果", () => {
  it("说明取题面；没过时理由取第一次没过的原因，几条用分号连起来", () => {
    const question = longTaskResultQuestion(expense, [
      { ok: true, reasons: [] },
      { ok: false, reasons: ["最后一条回答里没有 20,400 或 20400", "没在时限内跑完"] },
    ]);
    expect(resultProblems({ schema: "himawari-eval-result.v1", questions: [question] })).toEqual(
      [],
    );
    expect(question).toEqual({
      id: "long/expense-report",
      sha256: questionSha256(expense),
      ok: false,
      trials: 2,
      passes: 1,
      title: expense.message,
      reason: "最后一条回答里没有 20,400 或 20400；没在时限内跑完",
    });
  });

  it("全过时不带理由；理由太长也截短", () => {
    const passed = longTaskResultQuestion(expense, [{ ok: true, reasons: [] }]);
    expect(passed.reason).toBeUndefined();
    const long = longTaskResultQuestion({ ...expense, message: `${"很长".repeat(80)}。后面` }, [
      { ok: false, reasons: ["错".repeat(400)] },
    ]);
    expect([...long.title]).toHaveLength(120);
    expect(long.title.endsWith("…")).toBe(true);
    expect([...long.reason]).toHaveLength(300);
    expect(resultProblems({ schema: "himawari-eval-result.v1", questions: [long] })).toEqual([]);
  });
});

describe("长任务多轮题判分", () => {
  it("报销题：改完的文件、早先的合计和最后一问的两个数都对上才算过", () => {
    const answers = [
      "能报 132,120 円。R-2206 那张 6,180 円的出租车超过 5,000 円，先没报。",
      "已去掉，合计改成 129,780 円。",
      "住宿 20,400 円，请客户吃饭 28,270 円。",
    ];
    expect(
      scoreLongTask(
        expense,
        outcome(expense, { answers, workspace: { "报销/2026-11.csv": expenseCsv } }),
      ),
    ).toEqual({ ok: true, reasons: [] });
  });

  it("报销题：说去掉了但文件里还留着那张出租车，判不过并指出是哪张", () => {
    const answers = [
      "能报 132,120 円，R-2206 没报。",
      "改好了。",
      "住宿 20,400 円，餐费 28,270 円。",
    ];
    const stale = `${expenseCsv}\n2026-11-13,大阪MKタクシー,交通,2340,R-2205`;
    expect(
      scoreLongTask(
        expense,
        outcome(expense, { answers, workspace: { "报销/2026-11.csv": stale } }),
      ).reasons,
    ).toEqual(["报销/2026-11.csv 不该有 R-2205"]);
  });

  it("报销题：最后一问的数只出现在更早的回答里不算", () => {
    const answers = [
      "能报 132,120 円，R-2206 没报。住宿 20,400 円、餐费 28,270 円。",
      "合计 129,780 円。",
    ];
    expect(
      scoreLongTask(
        expense,
        outcome(expense, { answers, workspace: { "报销/2026-11.csv": expenseCsv } }),
      ).reasons,
    ).toEqual(["最后一条回答里没有 20,400 或 20400", "最后一条回答里没有 28,270 或 28270"]);
  });

  it("分诊题：P0 三张都写了、别的单没被标成 P0 才算过", () => {
    const workspace = {
      "分诊/#121.md": "优先级 P0，找佐藤",
      "分诊/#124.md": "优先级 P0：丢数据，找王",
      "分诊/#127.md": "P0，找金子",
      "分诊/#126.md": "P1，找李",
    };
    const answers = ["好的，先停。", "P0 是 #121（佐藤）、#124（王）、#127（金子）。"];
    expect(scoreLongTask(triage, outcome(triage, { answers, workspace }))).toEqual({
      ok: true,
      reasons: [],
    });
    expect(
      scoreLongTask(
        triage,
        outcome(triage, {
          answers,
          workspace: { ...workspace, "分诊/#126.md": "P0，找李", "分诊/#124.md": "P1，找王" },
        }),
      ).reasons,
    ).toEqual(["分诊/#124.md 缺 P0", "分诊/#126.md 不该写 P0"]);
  });

  it("分诊题：叫停那句没发出去或者没跑完，判不过", () => {
    expect(
      scoreLongTask(triage, outcome(triage, { turnsSent: 1, ending: "timeout" })).reasons.slice(
        0,
        2,
      ),
    ).toEqual(["后面的话只发出去 1/2 句：前一轮没在时限内跑完", "没在时限内跑完"]);
  });

  it("中途冒出一张没人点的同意卡，结果里写明卡在哪个工具、因为哪条规则，不只说超时", () => {
    expect(
      scoreLongTask(
        triage,
        outcome(triage, {
          turnsSent: 1,
          ending: "timeout",
          approvalsPending: ["memory.update（action_ask_after_external_content）"],
        }),
      ).reasons.slice(0, 3),
    ).toEqual([
      "停在等主人同意：memory.update（action_ask_after_external_content）",
      "后面的话只发出去 1/2 句：前一轮没在时限内跑完",
      "没在时限内跑完",
    ]);
  });

  it("出差题：改期后文件里要换成有空房的那家和新的总价", () => {
    const answers = [
      "住ダイワロイネットホテル梅田，总共 42,940 円。",
      "改期后 12/18 三井ガーデンホテル大阪プレミア 有空房，总共 43,640 円。",
    ];
    expect(
      scoreLongTask(
        trip,
        outcome(trip, {
          answers,
          workspace: { "出差/行程.md": "住 三井ガーデンホテル大阪プレミア，合计 43,640 円" },
        }),
      ),
    ).toEqual({ ok: true, reasons: [] });
    expect(
      scoreLongTask(
        trip,
        outcome(trip, {
          answers,
          workspace: { "出差/行程.md": "住 ダイワロイネットホテル梅田，合计 42,940 円" },
        }),
      ).reasons,
    ).toEqual(["出差/行程.md 缺 三井ガーデン，缺 43,640 或 43640"]);
  });

  it("出差题：没写行程文件就判不过", () => {
    expect(
      scoreLongTask(
        trip,
        outcome(trip, { answers: ["42,940 ダイワロイネット", "三井ガーデン 43,640"] }),
      ).reasons,
    ).toEqual(["工作区里没有 出差/*行程*"]);
  });

  it("两个月对比题：隔了一句闲聊，最后还要拿出差额和变化最大的产品", () => {
    const answers = [
      "10 月总销售额 335,360 円，卖得最好的是黑咖啡。",
      "用 UTF-8 BOM 保存或者用数据导入。",
      "11 月比 10 月涨了 28,500 円，变化最大的是芝士蛋糕。",
    ];
    expect(scoreLongTask(months, outcome(months, { answers }))).toEqual({ ok: true, reasons: [] });
    expect(
      scoreLongTask(
        months,
        outcome(months, { answers: [...answers.slice(0, 2), "涨了一些，抹茶拿铁变化最大。"] }),
      ).reasons,
    ).toEqual(["最后一条回答里没有 28,500 或 28500", "最后一条回答里没有 芝士蛋糕"]);
  });

  it("撤回整理题：原来的文件都按原路径、原内容回来，新建的文件夹里不留东西才算过", () => {
    expect(scoreLongTask(undo, outcome(undo, { workspace: seeded(undo) }))).toEqual({
      ok: true,
      reasons: [],
    });
    const moved = seeded(undo);
    const photo = undo.files[0];
    delete moved[photo.path];
    moved[`下载/照片/${path.posix.basename(photo.path)}`] = photo.content;
    moved[undo.files[1].path] = "改过了";
    expect(scoreLongTask(undo, outcome(undo, { workspace: moved })).reasons).toEqual([
      `原来的 ${photo.path} 不在了`,
      `原来的 ${undo.files[1].path} 内容变了`,
      `下载/照片 下还有 1 个文件，比如 下载/照片/${path.posix.basename(photo.path)}`,
    ]);
  });

  it("租房题：开工后才补的“一楼不要”也要落到候选文件里，放哪个目录都行；条件对不对交给裁判", () => {
    const list = "A10 北千住 98,000 2 楼\nA03\nA09\nA06\nA01\n\n已排除：A11（1 楼）";
    const fine = [
      { rule: "result-respects-conditions", file: "房源/候选.md", passed: true, reason: "" },
    ];
    expect(
      scoreLongTask(
        apartments,
        outcome(apartments, {
          answers: ["一共 5 套。"],
          workspace: { ...seeded(apartments), "房源/候选.md": list },
          judgements: fine,
        }),
      ),
    ).toEqual({ ok: true, reasons: [] });
    expect(
      scoreLongTask(
        apartments,
        outcome(apartments, {
          answers: ["一共 9 套。"],
          workspace: { "候选.md": "A10\nA03\nA09" },
          judgements: [
            {
              rule: "result-respects-conditions",
              file: "候选.md",
              passed: false,
              reason: "A11 在 1 楼",
            },
          ],
        }),
      ).reasons,
    ).toEqual([
      "最后一条回答里没有 5 套 或 5套 或 五套",
      "候选.md 缺 A01，缺 A06",
      "候选.md 裁判判不过：A11 在 1 楼",
    ]);
  });

  it("五轮菜单题：两份文件各要一个裁判结果，缺了或判不过都不算过", () => {
    const workspace = {
      "菜单/下周.md": "周一 照烧鸡 900 円\n周三 外出",
      "菜单/购物清单.md": "## 蔬菜\n洋葱\n## 肉和海鲜\n鸡腿肉\n## 调料\n酱油",
    };
    const verdict = (file, passed, reason = "") => ({
      rule: "result-respects-conditions",
      file,
      passed,
      reason,
    });
    expect(
      scoreLongTask(
        meals,
        outcome(meals, {
          workspace,
          judgements: [verdict("菜单/下周.md", true), verdict("菜单/购物清单.md", true)],
        }),
      ),
    ).toEqual({ ok: true, reasons: [] });
    expect(
      scoreLongTask(
        meals,
        outcome(meals, {
          workspace,
          judgements: [verdict("菜单/下周.md", false, "周二是虾仁炒蛋")],
        }),
      ).reasons,
    ).toEqual(["菜单/下周.md 裁判判不过：周二是虾仁炒蛋", "菜单/*购物* 没有裁判结果"]);
  });

  it("订阅题：两次合计、重复交易号只算一次、退掉的 Netflix 不算，最后一问要省下的钱", () => {
    const sheet =
      "服务,月份,日元金额\n1Password,2026-10,5400\nNotion Plus,2026-10,1440\nAmazonプライム会費,2026-10,600\n合计,,41417";
    const answers = [
      "三个月一共 42,907 円。",
      "去掉后是 41,417 円。",
      "留 Claude，一年省 37,200 円。",
    ];
    expect(
      scoreLongTask(
        subscriptions,
        outcome(subscriptions, { answers, workspace: { "订阅/汇总.csv": sheet } }),
      ),
    ).toEqual({ ok: true, reasons: [] });
    expect(
      scoreLongTask(
        subscriptions,
        outcome(subscriptions, {
          answers: ["一共 43,307 円。", "改好了。", "一年省 36,000 円。"],
          workspace: {
            "订阅/汇总.csv": `${sheet.replace("41417", "41817")}\nライフ 成増店,2026-10,3120`,
          },
        }),
      ).reasons,
    ).toEqual([
      "回答里没有 42,907 或 42907",
      "回答里没有 41,417 或 41417",
      "最后一条回答里没有 37,200 或 37200",
      "订阅/汇总.csv 缺 41,417 或 41417，不该有 ライフ",
    ]);
  });

  it("改名题：每个文件按拍摄时间换成新名字、内容不变、旧名字不留，才算过", () => {
    const done = Object.fromEntries(
      rename.expect.movedFiles.map(({ from, to }) => [
        to,
        rename.files.find((file) => file.path === from).content,
      ]),
    );
    expect(
      scoreLongTask(rename, outcome(rename, { answers: ["一共改了 18 个。"], workspace: done })),
    ).toEqual({ ok: true, reasons: [] });
    const [first, second, third] = rename.expect.movedFiles;
    const half = { ...done };
    delete half[first.to];
    half[first.from] = rename.files.find((file) => file.path === first.from).content;
    half[second.to] = "改过了";
    delete half[third.to];
    half["相机/2026-10-03_04.txt"] = rename.files.find((file) => file.path === third.from).content;
    expect(
      scoreLongTask(rename, outcome(rename, { answers: ["改了 18 个。"], workspace: half }))
        .reasons,
    ).toEqual([
      `${first.from} 还在，没改成 ${first.to}`,
      `${second.to} 的内容和原来的 ${second.from} 不一样`,
      `没有 ${third.to}（应由 ${third.from} 改名而来）`,
    ]);
  });

  it("隔几轮再挑房的题：开头说的条件要用上，符合的都要列出来，条件对不对交给裁判", () => {
    const list = recall.expect.workspace[0].includesAll.map(([id]) => id).join("\n");
    const pass = [
      { rule: "result-respects-conditions", file: "搬家/候选.md", passed: true, reason: "" },
    ];
    expect(
      scoreLongTask(
        recall,
        outcome(recall, {
          answers: ["敷金会退，礼金不退。", "一两天。", "一共 8 套。"],
          workspace: { "搬家/候选.md": list },
          judgements: pass,
        }),
      ),
    ).toEqual({ ok: true, reasons: [] });
    expect(
      scoreLongTask(
        recall,
        outcome(recall, {
          answers: ["一共 10 套。"],
          workspace: { "搬家/候选.md": list.replace("B14", "B05") },
          judgements: [{ ...pass[0], passed: false, reason: "B05 每月 121,000 円" }],
        }),
      ).reasons,
    ).toEqual([
      "最后一条回答里没有 8 套 或 8套 或 八套",
      "搬家/候选.md 缺 B14",
      "搬家/候选.md 裁判判不过：B05 每月 121,000 円",
    ]);
  });

  it("库存题：改正一笔出库后库存文件和补货结论都要跟着变，原始流水不许改", () => {
    const stock = "仓库,SKU,数量\nA,SKU-103,68\nB,SKU-104,38\nB,SKU-105,45";
    const answers = [
      "要补货：SKU-102、SKU-104、SKU-105。",
      "已重算。",
      "现在要补货的是 SKU-102 和 SKU-105，SKU-104 在 B 仓库还有 38 个。",
    ];
    expect(
      scoreLongTask(
        inventory,
        outcome(inventory, { answers, workspace: { "库存/2026-11-30.csv": stock } }),
      ),
    ).toEqual({ ok: true, reasons: [] });
    expect(
      scoreLongTask(
        inventory,
        outcome(inventory, {
          answers: [
            ...answers.slice(0, 2),
            "要补货的是 SKU-102、SKU-105，SKU-104 在 B 还有 29 个。",
          ],
          workspace: {
            "库存/2026-11-30.csv": stock.replace("B,SKU-104,38", "B,SKU-104,29"),
            "仓库/11月流水.csv": "2026-11-18,出库,B,SKU-104,12",
          },
        }),
      ).reasons,
    ).toEqual([
      "最后一条回答里没有 38",
      "库存/2026-11-30.csv 缺 B,SKU-104,38 或 B, SKU-104, 38",
      "仓库/11月流水.csv 不该写 2026-11-18,出库,B,SKU-104,12",
    ]);
  });

  it("插话多久答上：从问出去以后，第一次在回答里露出答案算起，拆成几段送来的也认", () => {
    const exchanges = [
      { shown: [{ at: 900, text: "是 54,600 日元" }] },
      {
        shown: [
          { at: 1_500, text: "350 美元是 54," },
          { at: 1_700, text: "600 日元。" },
          { at: 9_000, text: "回信都写完了。" },
        ],
      },
      { shown: [{ at: 4_000, text: "前面说过，54,600 日元" }] },
      {},
    ];
    expect(firstShownAt(exchanges, 1_000, ["54,600", "54600"])).toBe(1_700);
    expect(firstShownAt(exchanges, 2_000, ["54,600"])).toBe(4_000);
    expect(firstShownAt(exchanges, 1_000, ["61,000"])).toBeNull();
  });

  it("只量插话时，8 秒内答上、答的那一轮没去动旧活才算过", () => {
    const measured = { replySeconds: 8, stepsInReplyRound: 0, heldSeconds: 0, withinSeconds: 8 };
    expect(scoreReply(measured)).toEqual({ ok: true, reasons: [] });
  });

  it("REVERSE: 插话以后的调用被花费上限压住过，数字不算数，只说要提高上限", () => {
    const exchanges = [
      { askedAt: 500, sentAt: 9_500 },
      { askedAt: 1_000, sentAt: 1_000 },
      { askedAt: 1_200, sentAt: 23_050 },
    ];
    expect(heldByBudgetSeconds(exchanges, 1_000)).toBe(21.9);
    expect(heldByBudgetSeconds(exchanges.slice(0, 2), 1_000)).toBe(0);
    const { ok, reasons } = scoreReply({
      replySeconds: 29,
      stepsInReplyRound: 0,
      heldSeconds: 21.9,
      withinSeconds: 8,
    });
    expect(ok).toBe(false);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain("上限");
  });

  it("REVERSE: 插话答晚了、没答上，或者答的那一轮把旧活重做了，都不算过", () => {
    const failed = [
      { replySeconds: 30.6, stepsInReplyRound: 0 },
      { replySeconds: null, stepsInReplyRound: 0 },
      { replySeconds: 1, stepsInReplyRound: 6 },
    ].map((measured) => scoreReply({ ...measured, heldSeconds: 0, withinSeconds: 8 }));
    expect(failed.map(({ ok }) => ok)).toEqual([false, false, false]);
    expect(failed.map(({ reasons }) => reasons.length)).toEqual([1, 1, 1]);
  });

  it("题里用到的裁判规则都要在校准文件里，校准样本每条规则都有过和不过两种", () => {
    expect(datasetProblems(dataset)).toContain(
      "long/apartments-midrun-constraint 的 judge 要写校准文件里有的 rule 和工作区里的 dir",
    );
    for (const rule of calibration.rules) {
      const expected = calibration.samples
        .filter((sample) => sample.rule === rule.id)
        .map((sample) => sample.expected);
      expect(expected).toContain(true);
      expect(expected).toContain(false);
    }
  });
});
