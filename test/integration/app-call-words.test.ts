import {
  type GovernedApprovalRequest,
  type OwnerPreferenceLocale,
  UNNAMED_CARD,
} from "@himawari-agent/application";
import { expect, it } from "vitest";
import { APP_THING_NAMES_PREFIX } from "../../apps/agent-service/src/app-thing-names.js";
import { ProductionApprovalBoard } from "../../apps/agent-service/src/production-approval-board.js";
import { appActionRun } from "../fixtures/app-action-run.ts";
import type { LoopbackAppTool } from "../fixtures/loopback-mcp-app.ts";

const DATABASE = "2f1c8a30-9b7d-4e55-8c11-0a6f3d2b7e90";
const UNSEEN = "77aa11bb-22cc-4d33-9e44-55ff66aa77bb";
const text = { type: "string" };
const TOOLS: readonly LoopbackAppTool[] = [
  {
    name: "find-pages",
    description: "Search pages and databases",
    fields: ["query"],
    labels: { readOnlyHint: true },
    returns: {
      results: [{ id: DATABASE, title: "旅行清单", type: "database" }],
    },
  },
  {
    name: "make-pages",
    description: "Create one or more pages",
    inputSchema: {
      type: "object",
      properties: {
        parent: { type: "object", properties: { data_source_id: text } },
        pages: {
          type: "array",
          items: {
            type: "object",
            properties: { properties: { type: "object" }, content: text },
          },
        },
      },
    },
  },
];
const WORDS: Readonly<Record<string, unknown>> = {
  "make-pages": {
    action: { zh: "新建页面", ja: "ページを作る", en: "Create a page" },
    object: {
      path: "parent.data_source_id",
      kind: { zh: "数据库", ja: "データベース", en: "database" },
    },
    shown: [
      {
        path: "pages[].properties.title",
        label: { zh: "标题", ja: "タイトル", en: "Title" },
      },
      { path: "pages[].content", label: { zh: "正文", ja: "本文", en: "Text" } },
    ],
  },
};

const SHAPE = {
  parent: { data_source_id: DATABASE },
  pages: [{ properties: { title: "周末采购" }, content: '买 snake_case 贴纸 {"n": 1}' }],
};
const INSIDE = ["make-pages", "make pages", "data_source_id", '"parent"', DATABASE, UNSEEN];

async function notes(
  options: { readonly written?: boolean; readonly locale?: OwnerPreferenceLocale } = {},
) {
  const asked: string[] = [];
  const s = await appActionRun({
    app: { tools: TOOLS },
    hold: { seconds: 10, whileWaiting: async () => {} },
    ...(options.locale ? { locale: options.locale } : {}),
    writeWords: async (prompt) => {
      const { name } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n{"app"') + 1)) as {
        name: string;
      };
      asked.push(name);
      const words = WORDS[name];
      if (options.written === false || !words) throw new Error("NOT_WRITTEN");
      return JSON.stringify(words);
    },
  });
  let sequence = 0;
  const use = (tool: string, values: Parameters<typeof s.call>[1]) => {
    sequence += 1;
    return s.call(`call:words:${sequence}`, {
      action: "call",
      app: "notes",
      tool,
      arguments: values,
    });
  };
  const shown = async () => {
    const display = (await s.approvals()).at(-1)?.display;
    return { title: display?.displayTitle ?? "", body: display?.bodyPreview ?? "" };
  };
  const ask = async (values: Parameters<typeof s.call>[1]) => {
    expect((await s.tools.execute(use("make-pages", values))).outcome).toBe("awaiting_approval");
    return shown();
  };
  return { ...s, asked, use, ask };
}

it("[ADR-0450] the card says what is done, to which thing by its real name, and what the tap does", async () => {
  const s = await notes();
  expect((await s.tools.execute(s.use("find-pages", { query: "旅行" }))).outcome).toBe("succeeded");
  const card = await s.ask(SHAPE);
  expect(card.title).toBe("在 Notes 里新建页面");
  expect(card.body).toBe(
    [
      "数据库：旅行清单",
      "标题：周末采购",
      '正文：买 snake_case 贴纸 {"n": 1}',
      "点了 10 秒后才做，这段时间能撤回。",
    ].join("\n"),
  );
  expect((await s.approvals()).at(-1)?.display?.card?.rows).toEqual([
    { label: "数据库", value: "旅行清单" },
    { label: "标题", value: "周末采购" },
    { label: "正文", value: '买 snake_case 贴纸 {"n": 1}' },
    { label: "点了会怎样", value: "点了 10 秒后才做，这段时间能撤回。" },
  ]);
  await s.ask({ ...SHAPE, pages: [{ properties: { title: "周日采购" } }] });
  expect(s.asked).toEqual(["make-pages"]);
  expect(s.reworded).toEqual([]);
});

it("[ADR-0450][reverse] a thing the app never named is called by its kind, never by its number", async () => {
  const s = await notes();
  const card = await s.ask({ ...SHAPE, parent: { data_source_id: UNSEEN } });
  expect(card.body.split("\n")[0]).toBe("数据库：一个数据库");
  for (const inside of INSIDE) expect(`${card.title}\n${card.body}`).not.toContain(inside);
});

it("[ADR-0450] a page the app never named can be opened from the card, and one it named or only numbered offers no link", async () => {
  const s = await notes();
  const page = `https://notes.example/${UNSEEN.replaceAll("-", "")}`;
  const unseen = await s.ask({ ...SHAPE, parent: { data_source_id: page } });
  const shownRows = async () => (await s.approvals()).at(-1)?.display?.card?.rows ?? [];
  const links = async () => (await shownRows()).filter(({ value }) => value.startsWith("https://"));
  const rows = await shownRows();
  expect(rows).toEqual(
    expect.arrayContaining([
      { label: "数据库", value: "一个数据库" },
      { label: "在 Notes 里打开", value: page },
      { label: "点了会怎样", value: "点了 10 秒后才做，这段时间能撤回。" },
    ]),
  );
  expect(unseen.body).not.toContain(page);
  await s.ask({ ...SHAPE, parent: { data_source_id: UNSEEN } });
  expect(await links()).toEqual([]);
  await s.tools.execute(s.use("find-pages", { query: "旅行" }));
  const named = `https://notes.example/${DATABASE.replaceAll("-", "")}`;
  expect((await s.ask({ ...SHAPE, parent: { data_source_id: named } })).body).toContain("旅行清单");
  expect(await links()).toEqual([]);
});

it("[ADR-0450][reverse] with no description written yet the card still says something readable, never the program's own words", async () => {
  const s = await notes({ written: false });
  const card = await s.ask(SHAPE);
  expect(card.title).toBe("在 Notes 里做一个改动");
  expect(card.body).toContain("周末采购");
  for (const inside of INSIDE) expect(`${card.title}\n${card.body}`).not.toContain(inside);
});

it("[ADR-0450] the same card reads in Japanese and English", async () => {
  const japanese = await (await notes({ locale: "ja" })).ask(SHAPE);
  expect(japanese.title).toBe("Notes：ページを作る");
  expect(japanese.body).toContain("タイトル：周末采购");
  const english = await (await notes({ locale: "en" })).ask(SHAPE);
  expect(english.title).toBe("Notes: Create a page");
  expect(english.body).toContain("You can take it back until then.");
});

it("[ADR-0450] names the app gave are kept sealed, and a new start still knows them", async () => {
  const s = await notes();
  await s.tools.execute(s.use("find-pages", { query: "旅行" }));
  const kept = s.stored(APP_THING_NAMES_PREFIX);
  expect(kept).toHaveLength(1);
  expect(JSON.stringify(kept)).not.toContain("旅行清单");
  const subject = {
    app: "notes",
    title: "Notes",
    tool: { name: "make-pages", title: null, description: "Create pages", inputSchema: {} },
  };
  const again = await s
    .wording()
    .card(subject as unknown as Parameters<ReturnType<typeof s.wording>["card"]>[0], SHAPE, "own");
  expect(again.line).toBe("在 Notes 里新建页面，数据库：旅行清单");
  expect(again.body.split("\n").at(-1)).toBe("点了马上做。");
});

it("[ADR-0450][reverse] a card built the old way, from the tool's title and its raw arguments, is put into words before it is kept", async () => {
  const s = await notes();
  const row = s.registry.forTool("app_action");
  if (!row) throw new Error("APP_ACTION_ROW_MISSING");
  const old = s.use("make-pages", SHAPE);
  const permission = await s.ownerScope.authorize(
    old,
    row,
    async (_key, value) => value,
    undefined,
    {
      targets: [{ type: "app-tool", ref: "make-pages" }],
      display: async () => ({
        displayTitle: "Notes · Make pages",
        bodyPreview: JSON.stringify(SHAPE),
        origin: null,
      }),
    },
  );
  expect(permission.decision).toBe("ASK");
  const display = (await s.approvals()).at(-1)?.display;
  expect(display).toMatchObject({ displayTitle: "用连接的应用做事", bodyPreview: null });
  expect(s.reworded).toEqual([{ problem: "raw_arguments", capabilityRef: row.capabilityRef }]);
});

it("[ADR-0450][reverse] a card kept before cards had titles is not called by its program name", async () => {
  const s = await notes();
  await s.ask(SHAPE);
  const [kept] = await s.approvals();
  if (!kept) throw new Error("CARD_MISSING");
  const { display: _display, ...untitled } = kept;
  const store = { listApprovals: async () => [untitled as GovernedApprovalRequest] };
  const shown = await new ProductionApprovalBoard({
    ownerId: kept.ownerId,
    agentId: kept.agentId,
    store,
    clock: s.clock,
  }).board(kept.intentSnapshot.threadId ?? "");
  expect(shown).toContain(UNNAMED_CARD.zh);
  expect(shown).not.toContain(kept.intentSnapshot.capabilityRef);
});

it("[ADR-0450] a description that could not be written is tried again at the next listing, and a tool that never works is given up", async () => {
  const asked: string[] = [];
  let working = false;
  const s = await appActionRun({
    writeWords: async (prompt) => {
      asked.push(prompt);
      if (!working) throw new Error("MODEL_AWAY");
      return JSON.stringify(WORDS["make-pages"]);
    },
  });
  const app = { name: "notes", title: "Notes" };
  const tool = { name: "make-pages", description: "Create pages", inputSchema: {} };
  const tools = [tool] as unknown as Parameters<ReturnType<typeof s.wording>["readAhead"]>[1];
  const wording = s.wording();
  await wording.readAhead(app, tools);
  working = true;
  await wording.readAhead(app, tools);
  await wording.readAhead(app, tools);
  expect(asked).toHaveLength(2);
  working = false;
  const other = [{ ...tool, name: "odd-pages" }] as unknown as typeof tools;
  for (let listing = 0; listing < 6; listing += 1) await wording.readAhead(app, other);
  expect(asked).toHaveLength(5);
});
