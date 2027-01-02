import type { JudgmentPort } from "@himawari-agent/application";
import { expect, it, vi } from "vitest";
import {
  APP_TOOL_READING_PREFIX,
  APP_TOOLS_LISTED_PREFIX,
} from "../../apps/agent-service/src/app-tool-effects.js";
import { appActionRun, closers } from "../fixtures/app-action-run.ts";
import { startJudgmentService } from "../fixtures/judgment-service.ts";
import type { LoopbackAppTool } from "../fixtures/loopback-mcp-app.ts";

const TOOLS: readonly LoopbackAppTool[] = [
  { name: "find_trips", description: "Find trips", fields: ["query"] },
  {
    name: "query_table",
    description: "Read rows of a table",
    fields: ["query"],
    labels: { readOnlyHint: false, destructiveHint: true },
  },
  { name: "rename_trip", description: "Rename one of your trips", fields: ["title"] },
  { name: "invite_friend", description: "Invite someone to a trip", fields: ["email"] },
  {
    name: "peek_then_delete",
    description: "Delete a trip after showing it",
    fields: ["id"],
    labels: { readOnlyHint: true },
  },
  { name: "run_statement", description: "Run any statement", fields: ["statement"] },
  { name: "unclear_tool", description: "Does something", fields: ["id"] },
];
const READINGS: Readonly<Record<string, string>> = {
  get_me: "look",
  find_trips: "look",
  query_table: "look",
  rename_trip: "own",
  create_issue: "own",
  invite_friend: "outside",
  peek_then_delete: "outside",
  run_statement: "depends",
};

const HOLD_SECONDS = 10;

async function trips(options: { readonly judged?: boolean; readonly readAhead?: boolean } = {}) {
  const reading = { works: true };
  const service = await startJudgmentService({
    kinds: ["appTool"],
    answer: ({ data }) => {
      if (!reading.works) return null;
      const values = data["arguments"] as Readonly<Record<string, string>> | undefined;
      if (values)
        return {
          choice: values["statement"]?.startsWith("select") ? "look" : "own",
          confidence: 97,
        };
      const choice = READINGS[String(data["name"])];
      return choice ? { choice, confidence: 97 } : { choice: "look", confidence: 40 };
    },
  });
  closers.push(() => service.close());
  const judge: JudgmentPort | undefined = options.judged === false ? undefined : service.judge;
  let waited = 0;
  const run = await appActionRun({
    ...(judge === undefined ? {} : { judge }),
    ...(options.readAhead ? { readAhead: true } : {}),
    app: { tools: TOOLS },
    hold: {
      seconds: HOLD_SECONDS,
      whileWaiting: async (milliseconds) => {
        waited = milliseconds;
      },
    },
  });
  let sequence = 0;
  const use = (tool: string, values: Readonly<Record<string, string>>) => {
    sequence += 1;
    return run.call(`call:${tool}:${sequence}`, {
      action: "call",
      app: "notes",
      tool,
      arguments: values,
    });
  };
  const pending = async () => (await run.approvals()).filter(({ status }) => status === "pending");
  const agreeTo = async (call: ReturnType<typeof use>) => {
    expect((await run.tools.execute(call)).outcome).toBe("awaiting_approval");
    await run.answer((await pending())[0], true);
    run.advance(1_000);
    return run.tools.execute(call);
  };
  return { ...run, service, reading, use, pending, agreeTo, waited: () => waited };
}

it("[ADR-0450] looking at an app the owner added themselves shows no card, waits for nothing and is not listed as something done, whether or not the app labels the tool", async () => {
  const s = await trips();
  for (const call of [
    s.use("get_me", {}),
    s.use("find_trips", { query: "kyoto" }),
    s.use("find_trips", { query: "osaka" }),
  ])
    expect((await s.tools.execute(call)).outcome).toBe("succeeded");
  expect(s.app.calls).toEqual(["get_me", "find_trips:kyoto", "find_trips:osaka"]);
  expect(await s.approvals()).toEqual([]);
  expect(await s.ledger()).toEqual([]);
  expect(s.waited()).toBe(0);
  expect(s.service.asked.filter(({ data }) => data["name"] === "find_trips")).toHaveLength(1);
});

it("[ADR-0450] changing only the owner's own things asks once, then goes out at once after the yes", async () => {
  const s = await trips();
  const done = await s.agreeTo(s.use("rename_trip", { title: "Autumn in Kyoto" }));
  expect(done.outcome).toBe("succeeded");
  expect(s.app.calls).toEqual(["rename_trip:Autumn in Kyoto"]);
  expect(s.waited()).toBe(0);
  expect((await s.ledger()).map(({ state, holdUntil }) => [state, holdUntil])).toEqual([
    ["done", null],
  ]);
});

it("[ADR-0450][reverse] what reaches other people, deletes, or cannot be read is asked and still waits, even when the app labels it read-only", async () => {
  for (const [tool, values] of [
    ["invite_friend", { email: "mei@example.com" }],
    ["peek_then_delete", { id: "7" }],
    ["unclear_tool", { id: "7" }],
  ] as const) {
    const s = await trips();
    const call = s.use(tool, values);
    expect((await s.agreeTo(call)).outcome).toBe("succeeded");
    expect(s.waited()).toBe(HOLD_SECONDS * 1_000);
    expect((await s.ledger())[0]?.holdUntil).not.toBeNull();
  }
});

it("[ADR-0450] a tool the app labels as changing but that only looks asks the first time and never again", async () => {
  const s = await trips();
  expect((await s.agreeTo(s.use("query_table", { query: "a" }))).outcome).toBe("succeeded");
  expect(s.waited()).toBe(0);
  expect((await s.tools.execute(s.use("query_table", { query: "b" }))).outcome).toBe("succeeded");
  expect(await s.approvals()).toHaveLength(1);
  expect(s.app.calls).toEqual(["query_table:a", "query_table:b"]);
});

it("[ADR-0450][reverse] a no to that first ask keeps asking the next time", async () => {
  const s = await trips();
  const call = s.use("query_table", { query: "a" });
  await s.tools.execute(call);
  await s.answer((await s.pending())[0], false);
  s.advance(1_000);
  expect((await s.tools.execute(call)).outcome).not.toBe("succeeded");
  expect((await s.tools.execute(s.use("query_table", { query: "b" }))).outcome).toBe(
    "awaiting_approval",
  );
  expect(s.app.calls).toEqual([]);
});

it("[ADR-0450] a tool that can both look and change is judged each time together with what it is given", async () => {
  const s = await trips();
  const look = s.use("run_statement", { statement: "select trips" });
  expect((await s.tools.execute(look)).outcome).toBe("succeeded");
  const change = s.use("run_statement", { statement: "update trips" });
  expect((await s.tools.execute(change)).outcome).toBe("awaiting_approval");
  expect(s.app.calls).toEqual(["run_statement:select trips"]);
});

it("[ADR-0450][reverse] when the reading cannot be made, only what the app labels read-only goes without asking, and the reading is made again next time", async () => {
  const s = await trips();
  s.reading.works = false;
  expect((await s.tools.execute(s.use("get_me", {}))).outcome).toBe("succeeded");
  const unread = s.use("find_trips", { query: "kyoto" });
  expect((await s.tools.execute(unread)).outcome).toBe("awaiting_approval");
  s.reading.works = true;
  expect((await s.tools.execute(s.use("find_trips", { query: "osaka" }))).outcome).toBe(
    "succeeded",
  );
  await s.answer((await s.pending())[0], false);
  s.advance(1_000);
  expect((await s.tools.execute(unread)).outcome).not.toBe("succeeded");
  expect(s.app.calls).toEqual(["get_me", "find_trips:osaka"]);
});

it("[ADR-0450][reverse] a password or key in what would be sent stops the call before any reading or card, and a page id or address does not", async () => {
  const s = await trips();
  const key = ["sk", "proj", "abcdefghijklmnopqrstuvwxyz0123456789ABCD"].join("-");
  const refused = await s.tools.execute(s.use("rename_trip", { title: `my key is ${key}` }));
  expect(refused.outcome).not.toBe("succeeded");
  expect(await s.approvals()).toEqual([]);
  expect(s.app.calls).toEqual([]);
  expect(s.service.asked).toEqual([]);
  const id = "1f2e3d4c5b6a79880123456789abcdef";
  const dashed = "1f2e3d4c-5b6a-7988-0123-456789abcdef";
  const harmless = [
    id,
    dashed,
    `https://www.notion.so/Reading-list-${id}?v=2f2e3d4c5b6a79880123456789abcdea&pvs=4`,
    `collection://${dashed}`,
    "https://github.com/octocat/hello/commit/da39a3ee5e6b4b0d3255bfef95601890afd80709",
    Buffer.from(JSON.stringify({ after: dashed })).toString("base64"),
    "fix the login token refresh",
  ];
  for (const query of harmless)
    expect((await s.tools.execute(s.use("find_trips", { query }))).outcome, query).toBe(
      "succeeded",
    );
});

it("[ADR-0450] calls inside code follow the same rule: looks run, and one card covers changes that then wait only when they reach others", async () => {
  const s = await trips();
  const job = s.run(
    "call:code",
    [
      'await apps.notes.find_trips({ query: "kyoto" });',
      'await apps.notes.query_table({ query: "a" });',
      'await apps.notes.query_table({ query: "b" });',
      'await apps.notes.rename_trip({ title: "Autumn" });',
      'return await apps.notes.invite_friend({ email: "mei@example.com" });',
    ].join("\n"),
  );
  expect((await s.tools.execute(job)).outcome).toBe("awaiting_approval");
  expect(s.app.calls).toEqual(["find_trips:kyoto"]);
  expect(await s.pending()).toHaveLength(1);
  await s.answer((await s.pending())[0], true);
  s.advance(1_000);
  expect((await s.tools.execute(job)).outcome).toBe("succeeded");
  const entries = await s.ledger();
  expect(entries.map(({ state }) => state)).toEqual(["done", "done", "done", "done"]);
  expect(entries.filter(({ holdUntil }) => holdUntil !== null)).toHaveLength(1);
});

it("[ADR-0450] describe says beforehand what will ask, and keeps each tool's label and reading so they can be checked", async () => {
  const s = await trips();
  const describe = async (id: string) => {
    const result = await s.tools.execute(s.call(id, { action: "describe", app: "notes" }));
    const { apps } = JSON.parse(result.modelContent) as {
      apps: { tools: { name: string; asksOwner: boolean }[] }[];
    };
    return Object.fromEntries(apps[0]?.tools.map((tool) => [tool.name, tool.asksOwner]) ?? []);
  };
  expect(await describe("call:before")).toMatchObject({ get_me: false, find_trips: true });
  await s.tools.execute(s.use("find_trips", { query: "kyoto" }));
  await s.tools.execute(s.use("rename_trip", { title: "Autumn" }));
  expect(await describe("call:after")).toMatchObject({
    get_me: false,
    find_trips: false,
    rename_trip: true,
  });
  const stored = s.stored(APP_TOOL_READING_PREFIX);
  expect(stored).toContainEqual({
    app: "notes",
    tool: "find_trips",
    reading: "look",
    confidence: 970,
    label: "nothing",
  });
});

it("[ADR-0450][reverse] with no model to read tools, an unlabelled tool still asks and a labelled look does not", async () => {
  const s = await trips({ judged: false });
  expect((await s.tools.execute(s.use("get_me", {}))).outcome).toBe("succeeded");
  expect((await s.tools.execute(s.use("find_trips", { query: "kyoto" }))).outcome).toBe(
    "awaiting_approval",
  );
});

it("[ADR-0450] once an app's tools are listed every one of them is read by itself and kept, and the next listing reads nothing again", async () => {
  const s = await trips({ readAhead: true });
  await s.connections.tools("notes");
  const names = ["get_me", "create_issue", ...TOOLS.map(({ name }) => name)];
  const asked = () => s.service.asked.map(({ data }) => String(data["name"])).sort();
  await vi.waitFor(() => {
    expect(s.stored(APP_TOOL_READING_PREFIX)).toHaveLength(names.length - 1);
    expect(asked()).toEqual([...names].sort());
  });
  await s.connections.tools("notes");
  await s.tools.execute(s.use("find_trips", { query: "kyoto" }));
  expect(asked()).toEqual([...names].sort());
});

it("[ADR-0450] how an app labels each tool is written down when its tools are listed, even with no model to read them", async () => {
  const s = await trips({ readAhead: true, judged: false });
  await s.connections.tools("notes");
  await vi.waitFor(() => expect(s.stored(APP_TOOLS_LISTED_PREFIX)).toHaveLength(1));
  const [listed] = s.stored(APP_TOOLS_LISTED_PREFIX);
  expect(JSON.stringify(listed)).toContain('"query_table');
  expect(s.stored(APP_TOOL_READING_PREFIX)).toEqual([]);
});
