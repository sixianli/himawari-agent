import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ProductConfiguration, RecallPickPort } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import {
  connectedPlanUsage,
  type PlanBrakeState,
  PlanUsageBrake,
  pickWhilePlanLasts,
  usedByWindow,
} from "../src/plan-usage-brake.js";
import { firstRouteInCalls } from "../src/quick-routes.js";

const PLAN = "opencode-go";
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const windows = (five: number, week: number, month: number) => [
  { name: "5 hours", used: five, remaining: 100 - five },
  { name: "7 days", used: week, remaining: 100 - week },
  { name: "Month", used: month, remaining: 100 - month },
];
const plans = (...data: unknown[]) => ({ object: "list", data });
const plan = (five: number, week: number, month: number) =>
  plans(
    { provider: "claude", windows: windows(99, 99, 99) },
    {
      provider: PLAN,
      kind: "plan",
      windows: windows(five, week, month),
    },
  );

async function gateway(stopAtPercent = 85, counted?: readonly string[]) {
  let answer: { status: number; body: string } = { status: 503, body: "" };
  let now = 0;
  const asked: (string | undefined)[] = [];
  const told: PlanBrakeState[] = [];
  const server = createServer((request, response) => {
    asked.push(`${request.url} ${request.headers.authorization}`);
    response.statusCode = answer.status;
    response.end(answer.body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const configuration = {
    modelDescriptors: [
      {
        ref: "main",
        role: "primary",
        api: "openai-completions",
        provider: "magpie",
        baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/`,
        secretRef: "magpie-key",
      },
    ],
    secretReferences: [{ ref: "magpie-key", version: "v1", purpose: "model-provider" }],
  } as unknown as ProductConfiguration;
  const brake = new PlanUsageBrake({
    limit: { provider: PLAN, stopAtPercent, ...(counted ? { windows: counted } : {}) },
    read: connectedPlanUsage({ configuration, provider: PLAN, resolveSecret: async () => "key\n" }),
    now: () => now,
    onChange: (state) => told.push(state),
  });
  let picks = 0;
  const picker: RecallPickPort = {
    pick: async () => {
      picks += 1;
      return { memories: new Set(["m"]), turns: new Set(["t"]), complete: true };
    },
  };
  const guarded = pickWhilePlanLasts(picker, brake);
  return {
    asked,
    told,
    brake,
    picks: () => picks,
    pick: () => guarded.pick({ said: "周末去哪", before: [], memories: [], turns: [] }),
    later: (minutes: number) => {
      now += minutes * 60_000;
    },
    read: async (body: unknown, status = 200) => {
      answer = { status, body: typeof body === "string" ? body : JSON.stringify(body) };
      await brake.refresh();
    },
  };
}

describe("[I-261229-2yxe] picking old conversations stops before the plan runs out, so chat keeps its share", () => {
  it("picks while every window is under the line, and asks the gateway with the product's own key", async () => {
    const host = await gateway();
    await host.read(plan(84, 84, 84));
    expect((await host.pick()).turns).toEqual(new Set(["t"]));
    expect(host.asked).toEqual(["/v1/magpie/quotas Bearer key"]);
  });

  it.each([
    ["5 hours", plan(85, 0, 0)],
    ["7 days", plan(0, 85, 0)],
    ["Month", plan(0, 0, 85)],
  ])(
    "asks the judge nothing once %s reaches the line, and starts again after it resets",
    async (_, used) => {
      const host = await gateway();
      await host.read(used);
      expect(await host.pick()).toEqual({ memories: new Set(), turns: new Set(), complete: false });
      expect(host.picks()).toBe(0);
      await host.read(plan(0, 0, 0));
      expect((await host.pick()).complete).toBe(true);
      expect(host.told.map((state) => (state.on ? state.reason : "off"))).toEqual([
        "limit_reached",
        "off",
      ]);
    },
  );

  it("the line is the configured one", async () => {
    const host = await gateway(90);
    await host.read(plan(0, 0, 89));
    expect(host.brake.state().on).toBe(false);
    await host.read(plan(0, 0, 90));
    expect(host.brake.state().on).toBe(true);
  });

  it.each([
    ["the gateway refuses", "", 500],
    ["the answer is not JSON", "busy", 200],
    ["the plan is missing", plans({ provider: "claude", windows: windows(0, 0, 0) }), 200],
    [
      "the plan could not be read",
      plans({ provider: PLAN, error: "sign in", windows: windows(0, 0, 0) }),
      200,
    ],
    [
      "the monthly window is missing",
      plans({ provider: PLAN, windows: windows(0, 0, 0).slice(0, 2) }),
      200,
    ],
    ["a window has no number", plans({ provider: PLAN, windows: [{ name: "Month" }] }), 200],
  ])("REVERSE: does not pick when %s", async (_, body, status) => {
    const host = await gateway();
    expect((await host.pick()).complete).toBe(false);
    await host.read(body, status);
    expect((await host.pick()).complete).toBe(false);
    expect(host.picks()).toBe(0);
  });

  it("one missed reading does not stop it, a quarter of an hour without one does", async () => {
    const host = await gateway();
    await host.read(plan(1, 1, 1));
    host.later(10);
    await host.read("", 500);
    expect(host.brake.state().on).toBe(false);
    host.later(6);
    expect((await host.pick()).complete).toBe(false);
    await host.read("", 500);
    expect(host.told.at(-1)).toEqual({ on: true, reason: "unread", accounts: [] });
  });
});

describe("[ADR-0428-D14] calls told to ask the fast version keep the fast version until the week or the month is nearly used up", () => {
  const calls = () => gateway(90, ["7 days", "Month"]);

  it("keeps it while the five-hour window alone is full", async () => {
    const host = await calls();
    await host.read(plan(100, 89, 89));
    expect(host.brake.state().on).toBe(false);
  });

  it.each([
    ["7 days", plan(0, 90, 0)],
    ["Month", plan(0, 0, 90)],
  ])("REVERSE: gives it up once %s reaches the line", async (_, used) => {
    const host = await calls();
    await host.read(used);
    expect(host.brake.state()).toMatchObject({ on: true, reason: "limit_reached" });
  });

  it("REVERSE: gives it up while a window it counts is missing or nothing was read yet", async () => {
    const host = await calls();
    expect(host.brake.state()).toMatchObject({ on: true, reason: "unread" });
    await host.read(
      plans({ provider: PLAN, kind: "plan", windows: [{ name: "Month", used: 1, remaining: 99 }] }),
    );
    expect(host.brake.state()).toMatchObject({ on: true, reason: "unread" });
  });
});

describe("[I-261231-uwtj] two accounts of one plan", () => {
  const account = (five: number, week: number, month: number, more: object = {}) => ({
    provider: PLAN,
    kind: "plan",
    windows: windows(five, week, month),
    ...more,
  });

  it("goes on while one account has room, whichever it is", async () => {
    const host = await gateway(80);
    await host.read(plans(account(1, 92, 79), account(1, 0, 0)));
    expect((await host.pick()).complete).toBe(true);
    await host.read(plans(account(1, 0, 0), account(1, 92, 79)));
    expect(host.brake.state().on).toBe(false);
  });

  it("REVERSE: stops once every account is at the line, each by any window of its own", async () => {
    const host = await gateway(80);
    await host.read(plans(account(0, 80, 0), account(0, 0, 80), account(80, 0, 0)));
    expect(await host.pick()).toEqual({ memories: new Set(), turns: new Set(), complete: false });
    expect(host.brake.state()).toMatchObject({ on: true, reason: "limit_reached" });
  });

  it("REVERSE: takes an account it cannot read as having no room", async () => {
    const host = await gateway(80);
    await host.read(plans(account(0, 0, 0, { error: "sign in" }), account(0, 90, 0)));
    expect(host.brake.state()).toMatchObject({ on: true, reason: "limit_reached" });
    await host.read(plans(account(0, 0, 0, { error: "sign in" }), account(0, 10, 0)));
    expect(host.brake.state().on).toBe(false);
  });

  it("REVERSE: reads nothing when no account can be read", async () => {
    const host = await gateway(80);
    const refused = account(0, 0, 0, { error: "sign in" });
    await host.read(plans(refused, refused));
    expect(host.brake.state()).toMatchObject({ on: true, reason: "unread" });
  });

  it("counts only the windows a call is held to, account by account", async () => {
    const host = await gateway(90, ["7 days", "Month"]);
    await host.read(plans(account(100, 92, 79), account(100, 10, 10)));
    expect(host.brake.state().on).toBe(false);
    await host.read(
      plans(account(0, 92, 79), { provider: PLAN, windows: [{ name: "Month", used: 1 }] }),
    );
    expect(host.brake.state()).toMatchObject({ on: true, reason: "limit_reached" });
  });

  it("[ADR-0428-D14] calls keep the plain version in production, however much room either account has", async () => {
    const instance = JSON.parse(
      readFileSync(
        new URL("../../../scripts/delivery-mode/instances/andy-production.json", import.meta.url),
        "utf8",
      ),
    );
    expect(instance.configTargets.voiceCall).toBeDefined();
    expect(instance.configTargets.voiceCall.fastWhilePlanLasts).toBeUndefined();
    const listed = [{ ref: "gate:go/chat" }, { ref: "gate:go/chat-fast" }];
    expect(firstRouteInCalls("gate:go/chat", listed, undefined)).toBeUndefined();
    const told = await gateway(90, ["7 days", "Month"]);
    await told.read(plans(account(0, 92, 79), account(0, 0, 0)));
    expect(firstRouteInCalls("gate:go/chat", listed, told.brake)).toBe("gate:go/chat-fast");
  });

  it("writes each window once, one number per account", async () => {
    const host = await gateway(80);
    await host.read(plans(account(1, 92, 79), account(2, 0, 3)));
    expect(usedByWindow(host.brake.state().accounts)).toEqual({
      used_5_hours: "1,2",
      used_7_days: "92,0",
      used_month: "79,3",
    });
  });
});
