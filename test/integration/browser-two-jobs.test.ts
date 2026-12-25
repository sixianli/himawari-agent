import { createServer, type Server } from "node:http";
import type { ApprovalHandOver } from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LeftHandOver } from "../../apps/agent-service/src/production-browser-hand-overs.js";
import type {
  BrowserToolHooks,
  BrowserToolResult,
  ProductionBrowserTools,
} from "../../apps/agent-service/src/production-browser-tools.js";
import {
  browserTools,
  CALL_MS,
  call,
  chromiumEnv,
  computer,
  installBrowserToolHarness,
  refOf,
} from "../fixtures/browser-tool-harness.ts";
import { Live, WATCH } from "../fixtures/live-browser.ts";
import { NO_PAYMENT_HOOKS } from "../fixtures/no-purchases.ts";
import { randomFrom } from "../fixtures/random-from.ts";

installBrowserToolHarness();

const SITE = "http://jobs.example.com";
const CARD = {
  title: "Buy the camera?",
  rows: [{ label: "Item", value: "camera" }],
  shares: [],
  also: [],
};
const MATCHES = {
  same: { verdict: "same", confidence: 980 },
  unsaid: { verdict: "nothing", confidence: 980 },
  ready: { verdict: "ready", confidence: 980 },
  step: { verdict: "agent", confidence: 980 },
  plain: { verdict: "plain", confidence: 980 },
} as const;
const clicks: string[] = [];
let pages: Server;
let tools: ProductionBrowserTools;
let step = 0;
let conversation = 0;
let thread = "";
const finished = new Set<string>();

const allow: BrowserToolHooks = {
  ...NO_PAYMENT_HOOKS,
  sendOut: async () => ({ approved: false }),
  tellBeforeOwnerWait: () => undefined,
  standsOnMac: async () => false,
  waitForMac: async (): Promise<never> => {
    throw new Error("UNEXPECTED_CARD");
  },
  useSignIn: async () => undefined,
  markPlace: async () => undefined,
  refuseSecrets: async () => undefined,
  authorizeSites: async () => undefined,
  approveCard: async () => undefined,
  leaveForOwner: async () => undefined,
  markExternalContent: async () => undefined,
  saveDownload: async () => {
    throw new Error("nothing to save");
  },
  readUpload: async () => {
    throw new Error("nothing to upload");
  },
};

function newTools(
  macChrome?: NonNullable<Parameters<typeof browserTools>[0]>["macChrome"],
): ProductionBrowserTools {
  return browserTools({
    ...(macChrome ? { macChrome } : {}),
    runFinished: async (runId) => finished.has(runId),
    submissionCheck: {
      check: { check: async () => MATCHES },
      minConfidence: 900,
    },
  });
}

function job(name: string) {
  const runId = createRunId(`run-${thread}-${name}`);
  const use = (
    args: Record<string, unknown>,
    hooks: Partial<BrowserToolHooks> = {},
  ): Promise<BrowserToolResult> => {
    const invocation = call(`call:two-jobs:${++step}`, args);
    return tools.run(
      { ...invocation, runId, context: { ...invocation.context, threadId: thread } as never },
      { ...allow, ...hooks },
    );
  };
  return {
    runId,
    use,
    finish: () => {
      finished.add(runId);
      tools.settled(runId, "completed");
    },
  };
}

async function leavesCard(earlier: ReturnType<typeof job>, args: Record<string, unknown>) {
  const cards: ApprovalHandOver[] = [];
  await earlier.use(
    { ...args, action: "hand_over", reason: "sign in" },
    {
      leaveForOwner: async (handOver) => {
        cards.push(handOver);
      },
    },
  );
  const [handOver] = cards;
  if (!handOver) throw new Error("no card left");
  return { id: `card-${++step}`, threadId: thread, runId: earlier.runId, handOver };
}

async function ownerOpens(left: LeftHandOver): Promise<void> {
  const { session, open } = await tools.openingAgain(left);
  const live = watchLive({
    ...WATCH,
    session,
    open,
  });
  await live.next(({ type }) => type === "ready");
  await live.next(
    ({ type, state }) => type === "state" && ["shown", "needs_you"].includes(state?.phase ?? ""),
  );
  await live.close();
}

function watchLive(first: Record<string, unknown>): Live {
  const proxy = computer.pageProxy ?? "";
  return new Live(
    {
      PATH: process.env["PATH"] ?? "",
      HOME: computer.home,
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      ...chromiumEnv(),
    },
    first,
  );
}

async function ownerTakesOver(session: string): Promise<Live> {
  const live = watchLive({ ...WATCH, session });
  await live.next((message) => message.type === "ready");
  live.send({ type: "control", mode: "takeover" });
  await live.next((message) => message.type === "control" && message.mode === "takeover");
  return live;
}

const answerOf = (result: BrowserToolResult) =>
  result.value as { readonly page: { readonly url: string }; readonly text?: string };
const urlOf = (result: BrowserToolResult) => answerOf(result).page.url;
const buttonOf = (result: BrowserToolResult) => refOf(answerOf(result).text ?? "", /Buy/);

beforeAll(async () => {
  pages = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? "/", SITE);
    if (pathname === "/bought") clicks.push(searchParams.get("item") ?? "");
    const item = pathname.slice(1);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<title>${item}</title><h1>${item}</h1><button onclick="fetch('/bought?item=${item}')">Buy</button>`,
    );
  });
  await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
  const address = pages.address();
  computer.pageProxy = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  pages.closeAllConnections();
  await new Promise<void>((resolve) => pages.close(() => resolve()));
}, CALL_MS);

beforeEach(() => {
  thread = `two-jobs-${++conversation}`;
  clicks.length = 0;
  tools = newTools();
});

describe("[I-261223-xkg9] two jobs of one conversation in the one browser", () => {
  const open = (name: string) => ({ action: "open", url: `${SITE}/${name}` });

  it(
    "gives the later job its own tab, so the earlier one still clicks its own page",
    async () => {
      const earlier = job("earlier");
      const later = job("later");
      const button = buttonOf(await earlier.use(open("camera")));
      await later.use(open("mail"));
      expect(urlOf(await earlier.use({ action: "click", ref: button }))).toBe(`${SITE}/camera`);
      await expect.poll(() => clicks).toEqual(["camera"]);
      expect(urlOf(await later.use({ action: "read" }))).toBe(`${SITE}/mail`);
    },
    CALL_MS,
  );

  it(
    "opens a card in the tab it was left in, while another job goes on in its own tab",
    async () => {
      const earlier = job("earlier");
      const later = job("later");
      await earlier.use(open("camera"));
      const card = await leavesCard(earlier, {});
      await later.use(open("mail"));
      await ownerOpens(card);
      expect(urlOf(await later.use({ action: "read" }))).toBe(`${SITE}/mail`);
      earlier.finish();
      expect(urlOf(await job("next").use({ action: "read" }))).toBe(`${SITE}/camera`);
      later.finish();
    },
    CALL_MS,
  );

  it(
    "finds the tab of each job again after the computer was turned off",
    async () => {
      const earlier = job("earlier");
      const later = job("later");
      await earlier.use(open("camera"));
      await later.use(open("mail"));
      await computer.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
      expect(urlOf(await earlier.use({ action: "read" }))).toBe(`${SITE}/camera`);
      earlier.finish();
      later.finish();
      tools = newTools();
      await computer.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
      await expect.poll(async () => (await tools.shownSession(thread)).length).toBe(32);
      expect(urlOf(await job("next").use({ action: "read" }))).toBe(`${SITE}/camera`);
    },
    CALL_MS,
  );

  it(
    "continues in the page used last once both are done, and keeps one tab when jobs take turns",
    async () => {
      const first = job("first");
      const second = job("second");
      await first.use(open("camera"));
      await second.use(open("mail"));
      second.finish();
      first.finish();
      const third = job("third");
      expect(urlOf(await third.use({ action: "read" }))).toBe(`${SITE}/mail`);
      expect(await tools.shownSession(thread)).toBe(await newTools().shownSession(thread));
    },
    CALL_MS,
  );

  it(
    "never lets a job that opened nothing act in the page of a job still running",
    async () => {
      const earlier = job("earlier");
      const later = job("later");
      await earlier.use(open("camera"));
      await expect(later.use({ action: "read" })).rejects.toMatchObject({
        code: "BROWSER_NO_PAGE",
      });
      earlier.finish();
      expect(urlOf(await later.use({ action: "read" }))).toBe(`${SITE}/camera`);
    },
    CALL_MS,
  );

  it(
    "still knows whose page is whose after the service restarts",
    async () => {
      const earlier = job("earlier");
      const later = job("later");
      await earlier.use(open("camera"));
      await later.use(open("mail"));
      tools = newTools();
      expect(urlOf(await earlier.use({ action: "read" }))).toBe(`${SITE}/camera`);
      expect(urlOf(await later.use({ action: "read" }))).toBe(`${SITE}/mail`);
    },
    CALL_MS,
  );

  it.each([1, 2, 3])(
    "[I-261223-ow8q] keeps two rounds that go on at once in their own pages, in random orders (seed %i)",
    async (seed) => {
      const random = randomFrom(seed);
      const bought: string[] = [];
      const jobs = ["earlier", "later"].map((name) => ({
        name,
        ...job(name),
        page: "",
        button: "",
      }));
      const move = async (own: (typeof jobs)[number], at: number) => {
        const roll = random();
        if (own.page === "" || roll < 0.3) {
          own.page = `${own.name}-${at}`;
          own.button = buttonOf(await own.use(open(own.page)));
          return;
        }
        const clicking = roll < 0.65;
        if (clicking) bought.push(own.page);
        const seen = await own.use(
          clicking ? { action: "click", ref: own.button } : { action: "read" },
        );
        expect(urlOf(seen)).toBe(`${SITE}/${own.page}`);
      };
      for (let at = 0; at < 10; at += 1) {
        const [first, second] = random() < 0.5 ? jobs : [...jobs].reverse();
        if (!first || !second) throw new Error("two jobs expected");
        if (random() < 0.6) await Promise.all([move(first, at), move(second, at)]);
        else await move(first, at);
        if (random() < 0.15) tools = newTools();
      }
      await expect.poll(() => [...clicks].sort()).toEqual([...bought].sort());
      for (const own of jobs) own.finish();
    },
    CALL_MS,
  );
});

describe("[I-261223-xkg9] whose page it is when a job is over, waits, or was started by the service before a restart", () => {
  const open = (name: string) => ({ action: "open", url: `${SITE}/${name}` });

  it(
    "refuses a click from the service before a restart in a tab a later job has taken since",
    async () => {
      const earlier = job("earlier");
      const later = job("later");
      const button = buttonOf(await earlier.use(open("camera")));
      const before = tools;
      finished.add(earlier.runId);
      tools = newTools();
      await later.use(open("mail"));
      const after = tools;
      tools = before;
      await expect(earlier.use({ action: "click", ref: button })).rejects.toMatchObject({
        code: "BROWSER_PAGE_TAKEN",
      });
      expect(clicks).toEqual([]);
      tools = after;
      expect(urlOf(await later.use({ action: "read" }))).toBe(`${SITE}/mail`);
      later.finish();
    },
    CALL_MS,
  );

  it(
    "submits what the owner agreed to in the asking job's own page, whatever another job opened meanwhile",
    async () => {
      const earlier = job("earlier");
      const later = job("later");
      const page = await earlier.use(open("camera"));
      await earlier.use(
        { action: "submit", ref: buttonOf(page), card: CARD },
        {
          approveCard: async () => {
            await later.use(open("mail"));
          },
        },
      );
      await expect.poll(() => clicks).toEqual(["camera"]);
      expect(urlOf(await later.use({ action: "read" }))).toBe(`${SITE}/mail`);
      earlier.finish();
      later.finish();
    },
    CALL_MS,
  );

  it(
    "opens the page a card was left on for the owner without taking the page of the job now in that tab, and the next job reads what the owner left",
    async () => {
      const earlier = job("earlier");
      const later = job("later");
      await earlier.use(open("camera"));
      const card = await leavesCard(earlier, {});
      earlier.finish();
      expect(urlOf(await later.use(open("mail")))).toBe(`${SITE}/mail`);
      await ownerOpens(card);
      expect(urlOf(await later.use({ action: "read" }))).toBe(`${SITE}/mail`);
      expect(urlOf(await job("next").use({ action: "read" }))).toBe(`${SITE}/camera`);
      later.finish();
    },
    CALL_MS,
  );

  it(
    "lets a later job work in its own tab while the owner is using the earlier job's page",
    async () => {
      const earlier = job("earlier");
      const later = job("later");
      const button = buttonOf(await earlier.use(open("camera")));
      const owner = await ownerTakesOver(await tools.shownSession(thread));
      const clicking = earlier.use({ action: "click", ref: button });
      expect(urlOf(await later.use(open("mail")))).toBe(`${SITE}/mail`);
      owner.send({ type: "control", mode: "view" });
      await owner.next((message) => message.type === "control" && message.mode === "view");
      await owner.close();
      expect((await clicking).value).toMatchObject({ outcome: "handed_back" });
      expect(clicks).toEqual([]);
      expect(urlOf(await earlier.use({ action: "read" }))).toBe(`${SITE}/camera`);
      earlier.finish();
      later.finish();
    },
    CALL_MS,
  );

  it(
    "goes on in the page of a finished job, also after the service restarts",
    async () => {
      const earlier = job("earlier");
      await earlier.use(open("camera"));
      earlier.finish();
      tools = newTools();
      const later = job("later");
      expect(urlOf(await later.use({ action: "read" }))).toBe(`${SITE}/camera`);
      later.finish();
    },
    CALL_MS,
  );
});

describe("[ADR-0382] pages with Himawari's own accounts next to the owner's", () => {
  const open = (name: string) => ({ action: "open", url: `${SITE}/${name}` });
  const openOwn = (name: string) => ({ ...open(name), account: "himawari" });
  const read = { action: "read" };

  it(
    "each step goes on in the page opened last, and opening on one side leaves the page of the other as it was",
    async () => {
      const working = job("working");
      await working.use(open("mail"));
      const button = buttonOf(await working.use(openOwn("camera")));
      expect(urlOf(await working.use({ action: "click", ref: button }))).toBe(`${SITE}/camera`);
      expect(clicks).toEqual(["camera"]);
      expect(urlOf(await working.use(read))).toBe(`${SITE}/camera`);
      await working.use(open("lens"));
      expect(urlOf(await working.use(read))).toBe(`${SITE}/lens`);
      working.finish();
    },
    CALL_MS,
  );

  it(
    "REVERSE: a website the owner always opens on their Mac still opens Himawari's own account in the cloud browser",
    async () => {
      const onMac: string[] = [];
      tools = newTools({
        connected: () => true,
        exec: async (request) => {
          onMac.push(String((request as { readonly url?: unknown }).url));
          throw new Error("MAC_ASKED");
        },
        release: () => undefined,
      });
      const always = { standsOnMac: async () => true };
      expect(urlOf(await job("own").use(openOwn("camera"), always))).toBe(`${SITE}/camera`);
      expect(onMac).toEqual([]);
      await expect(job("owner").use(open("camera"), always)).rejects.toThrow();
      expect(onMac).toEqual([`${SITE}/camera`]);
    },
    CALL_MS,
  );

  it(
    "gives two jobs a page each, also after the service restarts",
    async () => {
      const earlier = job("earlier");
      const later = job("later");
      const button = buttonOf(await earlier.use(openOwn("camera")));
      await later.use(openOwn("mail"));
      tools = newTools();
      expect(urlOf(await later.use(read))).toBe(`${SITE}/mail`);
      expect(urlOf(await earlier.use({ action: "click", ref: button }))).toBe(`${SITE}/camera`);
      earlier.finish();
      later.finish();
    },
    CALL_MS,
  );

  it(
    "opens a card on Himawari's own page in that page, though the same job went on with the owner's",
    async () => {
      const earlier = job("earlier");
      const next = job("next");
      await earlier.use(openOwn("camera"));
      const left = await leavesCard(earlier, {});
      expect(left.handOver).toMatchObject({ own: true, url: `${SITE}/camera` });
      await earlier.use(open("mail"));
      const owners = await tools.shownSession(thread);
      const { session } = await tools.openingAgain(left);
      expect(session).not.toBe(owners);
      earlier.finish();
      await ownerOpens(left);
      expect(urlOf(await next.use(read))).toBe(`${SITE}/camera`);
      next.finish();
    },
    CALL_MS,
  );
});
