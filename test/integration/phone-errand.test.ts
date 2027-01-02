import path from "node:path";
import { ExecutionLiveFeed, fixedTimeZone } from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionDeviceLateReads } from "../../apps/agent-service/src/production-device-late-reads.ts";
import {
  type PerceptionToolResult,
  ProductionPerceptionTools,
} from "../../apps/agent-service/src/production-perception-tools.ts";
import {
  PHONE_ERRAND_NUMBERS_KEY,
  type PhoneErrandEye,
} from "../../apps/agent-service/src/production-phone-errand.ts";
import {
  agentId,
  harness,
  ownerId,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
} from "../fixtures/device-api-harness.ts";
import {
  addRun,
  connectDevice,
  devicePost,
  perceptionScope,
} from "../fixtures/perception-test-client.ts";

afterEach(removeDeviceHarnessDirectories);

const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff]),
  Buffer.alloc(300, 7),
  Buffer.from([0xff, 0xd9]),
]).toString("base64");
const VIEW = {
  width: 400,
  height: 800,
  words: [
    { text: "通用", x: 40, y: 200, width: 80, height: 20 },
    { text: "登出", x: 40, y: 700, width: 80, height: 20 },
  ],
  done: [{ note: "打开了设置", outcome: "refused", detail: "nearRiskyButton" }],
};
const DECIDED = {
  last: "worked",
  where: "app",
  risky: [{ word: 2 }],
  steps: [{ do: "tap", word: 1 }],
  changes: "nothing",
  note: "点“通用”",
};
const NUMBERS = {
  end: "finished",
  appVersion: "1.0 (560)",
  boardVersion: "finger-1",
  looks: 4,
  taps: 3,
  hits: 3,
  unheard: 0,
  slowestTapMs: 1800,
  slowestLookMs: 3200,
  longestPictureGapMs: 900,
  refusals: { oldPicture: 1 },
};
const TROUBLE = {
  why: "notPaired",
  fault: "CBATTErrorDomain 15",
  card: "failed targetMaximumExceeded",
  times: {
    wake: 2100,
    share: 0,
    feel: 0,
    start: 1900,
    words: 640,
    cover: 300,
    ask: 5200,
    hand: 210,
    wait: 1400,
  },
  sharing: {
    again: true,
    proven: true,
    earlierMinutes: 95,
    earlierErrands: 3,
    earlierEnd: "SCStreamErrorDomain -3821",
  },
  shortcuts: {
    door: "search",
    offered: 2,
    walked: 1,
    steps: 3,
    lost: 0,
    realigned: 0,
    outOfDate: 1,
  },
  screen: { rounds: 2, slowestArrivalMs: 140, stillNotices: 0, unseenTouches: 1 },
};
const START = {
  touches: 1,
  offBy: 2,
  homes: 1,
  left: true,
  turns: 2,
  pictures: 48,
  mostChanged: 310,
};

async function setup(eye: PhoneErrandEye) {
  const live = new ExecutionLiveFeed();
  const h = await harness({ phoneEye: eye, live });
  h.actions.authorization.current = {
    authorize: async () => ({ decision: "allow", ownerPresent: false }),
  };
  const client = await pairAndConfirm(h);
  await devicePost(h, client, "actions/supported", { actions: ["phone_apps.look_up"] });
  await addRun(h, "run-1");
  const tools = new ProductionPerceptionTools({
    scope: perceptionScope,
    store: h.repository.perception(),
    devices: (scope) => h.repository.pairedDevices().listDevices(scope),
    readText: h.readText,
    configuration: () => h.perceptionConfiguration.current,
    ...h.actions.tools,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    now: () => h.clock.now(),
  });
  const lookUp = (args: Record<string, unknown>, signal?: AbortSignal) =>
    tools.run(
      {
        runId: createRunId("run-1"),
        toolCallId: "call:1",
        capabilityRef: "device.action",
        arguments: { action: "phone_apps.look_up", arguments: args } as never,
        dataClassification: "private",
      },
      {
        ...(signal ? { signal } : {}),
        authorize: async () => undefined,
        holdInTrial: async () => undefined,
        markExternalContent: () => h.externalContent.mark(createRunId("run-1"), "perception_read"),
        readFile: async () => Promise.reject(new Error("COMPUTER_NOT_CONFIGURED")),
        saveFile: async () => Promise.reject(new Error("COMPUTER_NOT_CONFIGURED")),
        keepPicture: async () => Promise.reject(new Error("COMPUTER_NOT_CONFIGURED")),
      },
    ) as Promise<PerceptionToolResult & { value: Record<string, unknown> }>;
  const stop = () => {
    const database = openQualifiedDatabase(path.join(h.stateRoot, "product.sqlite"));
    try {
      database
        .prepare("UPDATE runs SET status = 'cancelled', revision = revision + 1 WHERE id = 'run-1'")
        .run();
    } finally {
      database.close();
    }
  };
  const quick = () => {
    h.perceptionConfiguration.current = {
      ...h.perceptionConfiguration.current,
      actionWaitSeconds: 0.05,
      actionReconnectSeconds: 0.05,
    };
  };
  return { h, client, lookUp, live, stop, quick };
}

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const ERRAND = { app: "设置", goal: "哪个 App 最占地方", minutes: 2 };

describe("[ADR-0432] 用手机里的 App 查：手机拍图，服务器看一张图定下一步", () => {
  it("手机一步步问下一步、报数字、把查到的带回来，画面不留在结果里", async () => {
    const seen: Parameters<PhoneErrandEye>[1][] = [];
    const { h, client, lookUp } = await setup(async (_models, glance) => {
      seen.push(glance);
      return JSON.stringify(DECIDED);
    });
    const device = await connectDevice(h, client, async (delivery) => {
      const actionId = delivery["id"];
      const minutes =
        (Date.parse(String(delivery["expiresAt"])) - Date.parse(h.clock.now())) / 60_000;
      expect(minutes).toBe(h.perceptionConfiguration.current.actionExpirySeconds / 60 + 2);
      const step = await devicePost(h, client, "actions/phone-errand/step", {
        actionId,
        picture: JPEG,
        view: VIEW,
      });
      expect(step).toMatchObject({
        status: 200,
        body: {
          kind: "steps",
          last: "worked",
          weight: "this_time_only",
          steps: [{ do: "tap", at: [0.2, 0.2625] }],
          risky: [[0.1, 0.875, 0.3, 0.9]],
        },
      });
      for (let sent = 0; sent < 2; sent += 1)
        expect(
          (
            await devicePost(h, client, "actions/phone-errand/numbers", {
              actionId,
              numbers: { ...NUMBERS, ...TROUBLE, start: START },
            })
          ).status,
        ).toBe(200);
      return {
        outcome: "succeeded",
        readBack: false,
        evidence: { done: { answer: "照片，42 GB", steps: ["点“通用”"] } },
      };
    });
    const found = await lookUp(ERRAND);
    expect(found.value).toMatchObject({
      done: true,
      evidence: { done: { answer: "照片，42 GB" } },
    });
    expect(JSON.stringify(found)).not.toContain(JPEG.slice(0, 40));
    expect(await h.externalContent.read(createRunId("run-1"))).toMatchObject([
      { origin: "perception_read" },
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.lead).toBe(
      "用的 App：设置\n要办的：哪个 App 最占地方\n到现在做过的：\n1. 打开了设置（手机没照做：离你标出的危险按钮太近）",
    );
    expect(seen[0]?.tail).toContain("1 [200,263] 通用\n2 [200,888] 登出");
    const kept = await h.repository.readScopedState(ownerId, agentId, PHONE_ERRAND_NUMBERS_KEY);
    expect(kept?.value["errands"]).toEqual([
      expect.objectContaining({
        ...NUMBERS,
        ...TROUBLE,
        start: START,
        modelMs: expect.any(Number),
      }),
    ]);
    expect(JSON.stringify(kept)).not.toContain("设置");
    await device.close();
    await h.repository.close();
  });

  it("[ADR-0453] 手机给出走过的路，模型挑一条、写这次要打的字，手机照走；每步标明是不是每次都一样", async () => {
    const routes = [
      [{ do: "tap", text: "通用", at: [0.2, 0.2625] }, { do: "swipe" }],
      [
        { do: "tap", text: "搜索", at: [0.5, 0.1] },
        { do: "type" },
        { do: "enter" },
        { do: "tap", at: [0.9, 0.1] },
      ],
    ];
    const follow = { last: "worked", where: "app", note: "照上次的路搜" };
    const answers = [
      { ...follow, follow: { route: 3 } },
      { ...follow, follow: { route: 2, upTo: 3, typed: ["美式"] } },
      { ...follow, follow: { route: 2, upTo: 3, typed: [] } },
      { ...follow, follow: { route: 1, typed: ["多打的字"] } },
      { ...DECIDED, fixed: true },
      { ...DECIDED, fixed: true, changes: "undoable" },
      { commits: false, why: "只是放进购物车" },
      { ...follow, follow: { route: 1, typed: [] } },
      { ...follow, follow: { route: 1, typed: [] } },
    ];
    const seen: string[] = [];
    const { h, client, lookUp } = await setup(async (_models, { tail }) => {
      seen.push(tail);
      return JSON.stringify(answers.shift());
    });
    const replies: Record<string, unknown>[] = [];
    const device = await connectDevice(h, client, async ({ id: actionId }) => {
      const ask = async (view: object) =>
        devicePost(h, client, "actions/phone-errand/step", { actionId, picture: JPEG, view });
      for (let asked = 0; asked < 4; asked += 1) replies.push(await ask({ ...VIEW, routes }));
      replies.push(await ask(VIEW));
      for (const bad of [
        [[]],
        [[{ do: "pay" }]],
        [[{ do: "tap", at: [2, 0] }]],
        [[{ do: "tap", said: "通用" }]],
        Array.from({ length: 13 }, () => [{ do: "enter" }]),
      ])
        expect((await ask({ ...VIEW, routes: bad })).status).toBe(400);
      return { outcome: "succeeded", readBack: false, evidence: { done: { answer: "好" } } };
    });
    await lookUp({ ...ERRAND, link: "https://shop.example/search?q=tea" });
    expect(seen[0]).toContain(
      "以前走通过的路，都从现在这个画面开始：\n1. (1) 点“通用” → (2) 滑一下\n2. (1) 点“搜索” → (2) 打字 → (3) 按回车 → (4) 点[900,100] 没有字的地方",
    );
    expect(seen[1]).toContain("follow 的 route 要写给出来的路的编号");
    expect(seen.at(-1)).not.toContain("以前走通过的路");
    expect(replies).toMatchObject([
      {
        status: 200,
        body: { kind: "follow", route: 1, count: 3, typed: ["美式"], note: "照上次的路搜" },
      },
      { status: 503 },
      { status: 200, body: { kind: "steps", weight: "same_every_time" } },
      { status: 200, body: { kind: "steps", weight: "changes_something" } },
      { status: 503 },
    ]);
    await device.close();
    await h.repository.close();
  });

  it("[reverse] 会改东西的一步不放行；回得不对就带着原因用同一张图再问一次，还不对就说没有回答", async () => {
    const answers = [
      JSON.stringify({ ...DECIDED, changes: "final", note: "要点登出" }),
      "点一下通用",
      JSON.stringify(DECIDED),
      "点一下通用",
      JSON.stringify({ ...DECIDED, where: "other" }),
    ];
    const tails: string[] = [];
    const { h, client, lookUp } = await setup(async (_models, { tail }) => {
      tails.push(tail);
      return answers.shift() ?? null;
    });
    const device = await connectDevice(h, client, async (delivery) => {
      const step = () =>
        devicePost(h, client, "actions/phone-errand/step", {
          actionId: delivery["id"],
          picture: JPEG,
          view: VIEW,
        });
      expect((await step()).body).toMatchObject({
        kind: "stuck",
        why: "would_change",
        words: "要点登出",
      });
      expect((await step()).body).toMatchObject({ kind: "steps" });
      expect(tails[2]).toContain("你刚才的回答不能用：不是一个完整的 JSON");
      expect(await step()).toMatchObject({
        status: 503,
        body: { code: "PHONE_ERRAND_NO_ANSWER" },
      });
      expect(await step()).toMatchObject({
        status: 503,
        body: { code: "PHONE_ERRAND_CANNOT_SEE" },
      });
      return {
        outcome: "succeeded",
        readBack: false,
        evidence: { done: { stopped: "would_change", words: "要登出才看得到" } },
      };
    });
    expect((await lookUp(ERRAND)).value).toMatchObject({
      evidence: {
        done: {
          stopped: "再往下就会改动东西，或者做了收不回来，所以没有做",
          words: "要登出才看得到",
        },
      },
    });
    await device.close();
    await h.repository.close();
  });

  it("[ADR-0453] 加购物车前单独再看一眼才放行，停在付款页就把哪家、多少钱、怎么取带回来", async () => {
    const cart = {
      ...DECIDED,
      risky: [],
      steps: [{ do: "tap", word: 1 }],
      changes: "undoable",
      note: "把冰美式放进购物车",
    };
    const ready = "乙店冰美式，中杯，4.3 元，到店自取";
    const answers = [
      JSON.stringify(cart),
      '{"commits":false,"why":"只是放进购物车"}',
      JSON.stringify({ last: "worked", finish: { ready } }),
    ];
    const seen: Parameters<PhoneErrandEye>[1][] = [];
    const { h, client, lookUp } = await setup(async (_models, glance) => {
      seen.push(glance);
      return answers.shift() ?? null;
    });
    const device = await connectDevice(h, client, async (delivery) => {
      const step = () =>
        devicePost(h, client, "actions/phone-errand/step", {
          actionId: delivery["id"],
          picture: JPEG,
          view: VIEW,
        });
      expect((await step()).body).toMatchObject({
        kind: "steps",
        steps: [{ do: "tap", at: [0.2, 0.2625] }],
      });
      expect((await step()).body).toMatchObject({
        kind: "stuck",
        why: "ready_to_pay",
        words: ready,
      });
      return {
        outcome: "succeeded",
        readBack: false,
        evidence: { done: { stopped: "ready_to_pay", words: ready, steps: [cart.note] } },
      };
    });
    const bought = await lookUp({ app: "示例外卖", goal: "买一杯 5 块以下的美式", minutes: 5 });
    expect(bought.value).toMatchObject({ evidence: { done: { ready, steps: [cart.note] } } });
    expect(JSON.stringify(bought.value)).not.toContain("stopped");
    expect(seen.map(({ asks }) => asks)).toEqual(["step", "check", "step"]);
    expect(seen[1]?.lead).toBe(
      "用的 App：示例外卖\n要办的：买一杯 5 块以下的美式\n正要点的地方（千分之几，左上角是 [0,0]）：[200,263]\n点的人说：把冰美式放进购物车",
    );
    await device.close();
    await h.repository.close();
  });

  it("[ADR-0453][reverse] 那一下会当场扣钱、说不准、看不清，或者混在别的步骤里，一下都不放行", async () => {
    const buy = {
      ...DECIDED,
      steps: [{ do: "tap", word: 1 }],
      changes: "undoable",
      note: "点购买",
    };
    const answers = [
      JSON.stringify(buy),
      '{"commits":true,"why":"写着免密支付，点了就扣钱"}',
      JSON.stringify(buy),
      '{"commits":"不会"}',
      "应该没事",
      JSON.stringify({ ...buy, steps: [...buy.steps, { do: "tap", word: 2 }] }),
      JSON.stringify({ ...buy, changes: true }),
    ];
    const tails: string[] = [];
    const { h, client, lookUp } = await setup(async (_models, { tail }) => {
      tails.push(tail);
      return answers.shift() ?? null;
    });
    const device = await connectDevice(h, client, async (delivery) => {
      const step = () =>
        devicePost(h, client, "actions/phone-errand/step", {
          actionId: delivery["id"],
          picture: JPEG,
          view: VIEW,
        });
      const stopped = { kind: "stuck", why: "might_commit", words: "写着免密支付，点了就扣钱" };
      expect((await step()).body).toMatchObject(stopped);
      expect((await step()).body).toMatchObject({ code: "PHONE_ERRAND_NO_ANSWER" });
      expect((await step()).body).toMatchObject({ code: "PHONE_ERRAND_NO_ANSWER" });
      expect(answers).toEqual([]);
      expect(tails[6]).toContain("只能有一步 tap");
      return {
        outcome: "succeeded",
        readBack: false,
        evidence: { done: { stopped: stopped.why, words: stopped.words } },
      };
    });
    expect((await lookUp(ERRAND)).value).toMatchObject({
      evidence: { done: { stopped: "再点一下可能当场就扣钱或提交，所以没有点，由用户自己看" } },
    });
    await device.close();
    await h.repository.close();
  });

  it("[reverse] 没在办的事、别的动作、不是图的东西，一样都不看，也不记数字", async () => {
    let looks = 0;
    const { h, client, lookUp } = await setup(async () => {
      looks += 1;
      return JSON.stringify(DECIDED);
    });
    let actionId: unknown;
    const device = await connectDevice(h, client, async (delivery) => {
      actionId = delivery["id"];
      const base = { actionId, picture: JPEG, view: VIEW };
      for (const [body, status] of [
        [{ ...base, actionId: `dact_${"0".repeat(32)}` }, 409],
        [{ ...base, picture: Buffer.from("not a picture").toString("base64") }, 415],
        [{ ...base, view: { ...VIEW, words: [{ ...VIEW.words[0], x: 900 }] } }, 400],
        [{ ...base, extra: true }, 400],
      ] as const)
        expect((await devicePost(h, client, "actions/phone-errand/step", body)).status).toBe(
          status,
        );
      for (const wrong of [
        { hits: 9 },
        { why: "" },
        { card: "加购物车" },
        { times: { ...TROUBLE.times, wake: -1 } },
        { times: { wake: 2100 } },
        { sharing: { ...TROUBLE.sharing, earlierEnd: "看见了设置" } },
        { sharing: { ...TROUBLE.sharing, screen: 1 } },
        { fault: { code: 15 } },
        { start: { ...START, homes: -1 } },
        { start: { ...START, screen: "设置" } },
      ])
        expect(
          (
            await devicePost(h, client, "actions/phone-errand/numbers", {
              actionId,
              numbers: { ...NUMBERS, ...wrong },
            })
          ).status,
        ).toBe(400);
      return { outcome: "succeeded", readBack: false, evidence: { done: { answer: "好了" } } };
    });
    await lookUp(ERRAND);
    expect(
      (
        await devicePost(h, client, "actions/phone-errand/step", {
          actionId,
          picture: JPEG,
          view: VIEW,
        })
      ).status,
    ).toBe(409);
    expect(
      (await devicePost(h, client, "actions/phone-errand/numbers", { actionId, numbers: NUMBERS }))
        .status,
    ).toBe(409);
    expect(looks).toBe(0);
    await device.close();
    await h.repository.close();
  });

  it("[ADR-0453] 手机办多久，那一轮就等多久；现在做到哪一步一直看得到，办完不另起一轮", async () => {
    const { h, client, lookUp, live, quick } = await setup(async () => JSON.stringify(DECIDED));
    quick();
    const device = await connectDevice(h, client, async (delivery) => {
      await devicePost(h, client, "actions/phone-errand/step", {
        actionId: delivery["id"],
        picture: JPEG,
        view: VIEW,
      });
      await pause(300);
      expect(live.stepOf("run-1")?.now).toEqual({ words: "点“通用”" });
      return { outcome: "succeeded", readBack: false, evidence: { done: { answer: "42 GB" } } };
    });
    const found = await lookUp(ERRAND, new AbortController().signal);
    expect(found.value).toMatchObject({ done: true, evidence: { done: { answer: "42 GB" } } });
    await device.close();
    expect(h.actions.lateReads).toEqual([]);
    await h.repository.close();
  });

  it("[ADR-0453] 手机没开着就写“等你打开”，只提醒一次；打开后接着等到办完", async () => {
    const { h, client, lookUp, live, quick } = await setup(async () => JSON.stringify(DECIDED));
    quick();
    const found = lookUp(ERRAND, new AbortController().signal);
    await expect
      .poll(() => live.stepOf("run-1")?.now, { timeout: 5_000 })
      .toEqual({ waitingFor: "device" });
    await pause(200);
    expect(h.actions.openRequests).toHaveLength(1);
    const device = await connectDevice(h, client, () => {
      expect(live.stepOf("run-1")).toBeNull();
      return { outcome: "succeeded", readBack: false, evidence: { done: { answer: "42 GB" } } };
    });
    expect((await found).value).toMatchObject({ done: true });
    await device.close();
    expect(h.actions.openRequests).toHaveLength(1);
    expect(h.actions.lateReads).toEqual([]);
    await h.repository.close();
  });

  it("[ADR-0453] 第一次用这个 App 要你同意时写“等你点同意”，同意后同一轮接着办", async () => {
    const { h, client, lookUp, live, quick } = await setup(async () => JSON.stringify(DECIDED));
    quick();
    let allowed = false;
    h.actions.authorization.current = {
      authorize: async () => ({ decision: "approval", approvalId: "approval-1" }),
      resolve: async () =>
        allowed ? { decision: "allow", ownerPresent: false } : { decision: "pending" },
    };
    const device = await connectDevice(h, client, () => ({
      outcome: "succeeded",
      readBack: false,
      evidence: { done: { answer: "42 GB" } },
    }));
    const found = lookUp(ERRAND, new AbortController().signal);
    await expect
      .poll(() => live.stepOf("run-1")?.now, { timeout: 5_000 })
      .toEqual({ waitingFor: "owner" });
    expect(device.claimed).toEqual([]);
    allowed = true;
    expect((await found).value).toMatchObject({ done: true });
    await device.close();
    expect(h.actions.lateReads).toEqual([]);
    await h.repository.close();
  });

  it("[ADR-0453][reverse] 你点了停：手机下一眼就知道别做了，之后回来的结果不再另起一轮", async () => {
    let looks = 0;
    const { h, client, lookUp, stop, quick } = await setup(async () => {
      looks += 1;
      return JSON.stringify(DECIDED);
    });
    quick();
    const stopping = new AbortController();
    const device = await connectDevice(h, client, async (delivery) => {
      stop();
      stopping.abort();
      await found;
      const step = await devicePost(h, client, "actions/phone-errand/step", {
        actionId: delivery["id"],
        picture: JPEG,
        view: VIEW,
      });
      expect(step).toMatchObject({ status: 409, body: { code: "PHONE_ERRAND_NOT_UNDER_WAY" } });
      return {
        outcome: "succeeded",
        readBack: false,
        evidence: { done: { stopped: "ownerStopped", steps: [] } },
      };
    });
    const found = lookUp(ERRAND, stopping.signal);
    await found;
    await expect.poll(() => device.reports.length, { timeout: 5_000 }).toBe(1);
    await device.close();
    expect(looks).toBe(0);
    expect(h.actions.lateReads).toEqual([]);
    await h.repository.close();
  });

  it("[ADR-0453][reverse] 手机还没开始你就点了停：之后打开手机也不会自己动起来，授权卡也收走", async () => {
    const { h, client, lookUp, stop, quick } = await setup(async () => JSON.stringify(DECIDED));
    quick();
    const withdrawn: string[] = [];
    const stopping = new AbortController();
    const queued = lookUp(ERRAND, stopping.signal);
    await expect.poll(() => h.actions.openRequests.length, { timeout: 5_000 }).toBe(1);
    stop();
    stopping.abort();
    await queued;
    const device = await connectDevice(h, client);
    expect(device.claimed).toEqual([]);
    await device.close();
    expect(h.actions.lateReads).toEqual([]);
    h.actions.authorization.current = {
      authorize: async () => ({ decision: "approval", approvalId: "approval-2" }),
      resolve: async () => ({ decision: "pending" }),
      withdraw: async (approvalId) => {
        withdrawn.push(approvalId);
      },
    };
    await h.actions.tools.perform({
      invocation: {
        runId: createRunId("run-1"),
        toolCallId: "call:2",
        capabilityRef: "device.action",
        arguments: {} as never,
        dataClassification: "private",
      },
      device: (await h.repository.pairedDevices().listDevices(perceptionScope))[0] as never,
      action: { name: "phone_apps.look_up" } as never,
      arguments: ERRAND,
      signal: AbortSignal.abort(),
    });
    expect(withdrawn).toEqual(["approval-2"]);
    await h.repository.close();
  });

  it("手机晚回来说没办成，送进对话的也是平常的话，没有内部名", async () => {
    const submitted: string[] = [];
    const reads = new ProductionDeviceLateReads({
      runs: { read: async () => ({ threadId: null, sourceType: "user_message" }) } as never,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      onFailure: (error) => {
        throw error;
      },
    });
    reads.attach({
      inbox: {
        submit: async (event) => {
          submitted.push(event.summary);
          return { accepted: true } as never;
        },
      },
      mainThread: { read: async () => undefined },
    });
    await reads.arrived({
      record: {
        id: "dact_1",
        runId: "run-1",
        action: "phone_apps.look_up",
        state: "succeeded",
        createdAt: "2027-01-02T02:54:06.000Z",
      } as never,
      evidence: { done: { stopped: "homeIgnored", steps: [] } },
      reason: null,
    });
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toContain("手机都没退回去");
    expect(submitted[0]).not.toContain("homeIgnored");
  });
});
