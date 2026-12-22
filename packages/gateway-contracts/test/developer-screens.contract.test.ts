import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { developerScreenSnapshotPayloadSchema } from "../src/developer-screens.ts";

const row = {
  title: "失败",
  titleTone: "ink",
  detail: null,
  detailTone: "sub",
  value: "1 / 3 轮",
  valueTone: "red",
  swatch: null,
  icon: "bolt",
  bar: { share: 0.5, swatch: "first" },
  open: { screen: "failed", target: null },
  reveal: null,
};

function screen(blocks: unknown[]) {
  return { screen: "home", target: null, title: "开发者", range: null, blocks };
}

describe("developer screen contract", () => {
  it("accepts every kind of block the screens are drawn from", () => {
    const blocks = [
      { kind: "verdict", judgement: "unsure", title: "还看不出来", detail: "只有 9 轮" },
      {
        kind: "tiles",
        tiles: [
          {
            title: "花费",
            value: "$29.54",
            valueTone: "ink",
            suffix: null,
            caption: "比前 7 天多 $14.37",
            chart: {
              style: "columns",
              values: [1, null, 3],
              earlier: 1,
              minimum: 0,
              maximum: 3,
              target: null,
              swatch: "first",
              spoken: "每天花多少",
            },
            open: { screen: "money", target: null },
          },
        ],
      },
      {
        kind: "columns",
        title: "每天花多少",
        hint: "点一天，下面跟着变",
        maximum: 6000000,
        format: "usd",
        columns: [
          {
            label: "18日",
            spoken: "18日 $6.10",
            segments: [
              { swatch: "first", value: 2000000 },
              { swatch: "second", value: 4100000 },
            ],
            faded: false,
            selected: true,
            open: { screen: "money", target: "2026-12-18" },
          },
        ],
        legend: [{ swatch: "first", label: "回你的话" }],
      },
      { kind: "section", title: "要处理 1" },
      {
        kind: "card",
        rows: [row, { ...row, open: null, reveal: { threadId: "main", messageId: "msg-3" } }],
      },
      {
        kind: "headline",
        items: [
          {
            value: "20%",
            valueTone: "red",
            label: "对话里 10 秒内出第一个字",
            sub: null,
            subTone: "sub",
          },
        ],
      },
      {
        kind: "timeline",
        title: "CPU",
        header: "现在 12% · 最高 40%",
        from: 0,
        to: 10,
        points: [
          { t: 1, v: null },
          { t: 2, v: 0.4 },
        ],
        dots: false,
        minimum: 0,
        maximum: 1,
        target: null,
        redBelow: null,
        redAbove: 0.9,
        format: "percent",
        deploys: [],
      },
      {
        kind: "scatter",
        from: 0,
        to: 10,
        points: [
          {
            t: 3,
            ms: 12000,
            row,
            scale: 1,
            lead: "tool",
            parts: [
              { swatch: "prep", share: 0.1 },
              { swatch: "tool", share: 0.6 },
              { swatch: "model", share: 0.3 },
            ],
          },
        ],
        thresholdMs: 10000,
        deploys: [5],
        legend: [{ swatch: "tool", label: "先调工具" }],
      },
      { kind: "pairs", pairs: [{ key: "开始", value: "12-09 09:41:07", valueTone: "ink" }] },
      {
        kind: "text",
        label: "问题",
        body: "第一行\n第二行",
        style: "body",
        mark: { start: 0, length: 3 },
      },
      {
        kind: "stack",
        head: { left: "用时 9.2 秒", right: "花费 $0.0018" },
        bars: [
          {
            label: null,
            total: null,
            spoken: "用时 9.2 秒，其中模型 6.4 秒",
            scale: 1,
            segments: [{ swatch: "model", share: 0.7 }],
          },
        ],
        legend: [{ swatch: "model", label: "模型 6.4 秒" }],
        caption: "另外等你批准 12.0 秒，不算进用时",
      },
      {
        kind: "waterfall",
        ticks: [{ at: 0, label: "0s" }],
        rows: [
          {
            name: "模型 第 1 次",
            sub: "决定先查天气",
            depth: 0,
            bars: [{ left: 0, width: 0.2, swatch: "model", hatched: false }],
            marks: [0.08],
            label: "2.8 秒",
            open: { screen: "step", target: "run:1/model:1" },
          },
        ],
        legend: [{ swatch: "wait", label: "等你批准" }],
      },
      {
        kind: "context",
        used: "13%",
        total: "1.9 万 / 15 万",
        parts: [
          {
            swatch: "tools",
            name: "工具定义",
            count: "28 个",
            tokens: "1.5 万",
            share: "10%",
            width: 0.1,
            mark: "hit",
            items: [
              {
                name: "rule_create",
                tokens: "1,707",
                share: "1.1%",
                width: 0.11,
                mark: null,
                open: { screen: "text", target: "a".repeat(32) },
                items: [],
              },
              {
                name: "以前各轮附的资料",
                tokens: "9,700",
                share: "6.5%",
                width: 0.6,
                mark: null,
                open: null,
                items: [
                  {
                    name: "运行环境说明",
                    tokens: "9,700",
                    share: "6.5%",
                    width: 1,
                    mark: "hit",
                    open: { screen: "text", target: "b".repeat(32) },
                  },
                ],
              },
            ],
          },
        ],
        free: { tokens: "13.1 万", share: "87%" },
        lines: [{ key: "到这个数，自动压缩成摘要", value: "15 万" }],
      },
      {
        kind: "picker",
        options: [{ label: "全部 3", selected: true, open: { screen: "runs", target: "all" } }],
      },
      {
        kind: "frames",
        frames: [
          { name: "BubbleLayout.place(_:)", location: "BubbleLayout.swift:88", own: true },
          { name: "SwiftUICore", location: null, own: false },
        ],
      },
      {
        kind: "budget",
        days: 31,
        actual: [
          { day: 0, micros: 0 },
          { day: 8, micros: 23000000 },
        ],
        forecast: [
          { day: 8, micros: 23000000 },
          { day: 31, micros: 90000000 },
        ],
        capMicros: 155000000,
        capRed: false,
        labels: [{ day: 0, label: "12-01" }],
      },
    ];

    const parsed = developerScreenSnapshotPayloadSchema.parse(screen(blocks));

    expect(parsed.blocks.map((block) => block.kind)).toEqual([
      "verdict",
      "tiles",
      "columns",
      "section",
      "card",
      "headline",
      "timeline",
      "scatter",
      "pairs",
      "text",
      "stack",
      "waterfall",
      "context",
      "picker",
      "frames",
      "budget",
    ]);
  });

  it.each([
    ["a block kind the App does not draw", { kind: "pie", slices: [] }],
    [
      "a row whose tone is not one of the three",
      { kind: "card", rows: [{ ...row, valueTone: "green" }] },
    ],
    [
      "a maximum that is not a number",
      {
        kind: "columns",
        title: "花了多少",
        hint: null,
        columns: [],
        maximum: Number.NaN,
        format: "count",
        legend: [],
      },
    ],
    [
      "a way back to a chat message that names no message",
      {
        kind: "card",
        rows: [{ ...row, open: null, reveal: { threadId: "main", messageId: "" } }],
      },
    ],
    [
      "a link to a screen that does not exist",
      { kind: "card", rows: [{ ...row, open: { screen: "settings", target: null } }] },
    ],
    [
      "a stacked bar that VoiceOver would have no sentence for",
      {
        kind: "stack",
        head: null,
        bars: [{ label: "全部轮次", total: "24.9s", scale: 1, segments: [] }],
        legend: [],
        caption: null,
      },
    ],
  ])("refuses %s", (_, block) => {
    expect(() => developerScreenSnapshotPayloadSchema.parse(screen([block]))).toThrow(
      expect.objectContaining({ code: "CONTRACT_VALIDATION_ERROR" }),
    );
  });
});

describe("[ADR-0386] App 的演示页和服务器的契约一致", () => {
  const source = readFileSync(
    new URL(
      "../../../clients/apple/Sources/HimawariManage/Developer/DeveloperDemo.swift",
      import.meta.url,
    ),
    "utf8",
  );
  const pages = [...source.matchAll(/^ {8}"([^"\n]+)": #"""\n(.*?)\n {8}"""#/gmsu)].map(
    ([, name, json]) => ({ name, page: JSON.parse(json ?? "") as { payload: unknown } }),
  );

  it("两套演示数据都读得到", () => {
    expect(pages.filter(({ name }) => name === "home|")).toHaveLength(2);
    expect(pages.length).toBeGreaterThan(60);
  });

  it.each(pages)("$name 是服务器真会给的样子", ({ page }) => {
    expect(developerScreenSnapshotPayloadSchema.parse(page.payload)).toEqual(page.payload);
  });
});
