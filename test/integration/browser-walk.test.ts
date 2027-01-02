import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import {
  createConnection,
  createServer as createSocketServer,
  type Server as SocketServer,
} from "node:net";
import path from "node:path";
import { Transform } from "node:stream";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserAt, pause, TEST_OWNER } from "../../scripts/operations/browser-walk/browser-at.mjs";
import {
  besideQuestions,
  besideVerdict,
  type LastWalk,
  walkRound,
} from "../../scripts/operations/browser-walk/round.mjs";
import { type Visit, verdict, walker } from "../../scripts/operations/browser-walk/walk.mjs";
import { CALL_MS, ComputerOnThisMachine, freePort } from "../fixtures/browser-tool-harness.ts";
import { walkOnTheHost } from "../fixtures/browser-walk-host.ts";
import { serveThisComputer } from "../fixtures/computers-socket.ts";

const ACTION_TIMEOUT_MS = 3_000;
const LIMITS = {
  maxOutputBytes: 8_388_608,
  maxTextChars: 20_000,
  stepImageQuality: 30,
  navigationTimeoutMs: 15_000,
  actionTimeoutMs: ACTION_TIMEOUT_MS,
  settleMs: 300,
  slowAfterMs: 5_000,
  reopenAfterMs: 2_000,
  giveUpAfterMs: 4_000,
};
const WORDS = "words ".repeat(200);
const PAGES: Readonly<Record<string, string>> = {
  "search.invalid": `<title>s</title><input aria-label="Search"><p>${WORDS}</p>`,
  "links.invalid": `<title>l</title><a href="http://search.invalid/">elsewhere</a><p>${WORDS}</p>`,
  "poster.invalid": `<title>p</title><p>${WORDS}</p>`,
  "covered.invalid": `<title>c</title><input aria-label="Search"><p>${WORDS}</p><div style="position:fixed;inset:0;background:#8888">sign in first</div>`,
  "banner.invalid": `<meta name="viewport" content="width=device-width"><title>b</title><div style="height:560px"></div><input aria-label="Search"><p style="height:1500px">${WORDS}</p><div style="position:fixed;left:0;right:0;bottom:0;height:65%;background:#8888">may we use cookies</div>`,
  "slow.invalid": `<title>h</title><a href="http://late.invalid/">elsewhere</a><p>${WORDS}</p>`,
  "deaf.invalid": `<title>d</title><input aria-label="Search"><p>${WORDS}</p><script>document.querySelector("input").addEventListener("beforeinput", (key) => key.preventDefault())</script>`,
  "aside.invalid": `<title>a</title><input aria-label="Next slide" style="position:fixed;left:3000px;width:200px"><input aria-label="Search"><p>${WORDS}</p>`,
  "dials.invalid": `<title>dials</title><input type="range" min="0" max="12" aria-label="Radar time"><input type="number" aria-label="Seats"><input type="date" aria-label="Day"><input readonly value="member" aria-label="Fixed"><a href="http://search.invalid/">elsewhere</a><p>${WORDS}</p>`,
  "dial-and-search.invalid": `<title>ds</title><input type="range" min="0" max="12" aria-label="Radar time"><input type="number" aria-label="Seats"><input aria-label="Search"><p>${WORDS}</p>`,
  "turns.invalid": `<title>t</title><input aria-label="Search"><p>${WORDS}</p>`,
  "white.invalid": "<title>w</title><body></body>",
};

let directory = "";
let computer: ComputerOnThisMachine;
let pages: Server;
let computers: SocketServer;
let tapsAreLost = false;
let siteTurnedBlank = false;
const down = new Set(["down.invalid"]);

function losingTaps(stream: NodeJS.ReadWriteStream): NodeJS.ReadWriteStream {
  if (!tapsAreLost) return stream;
  return stream.pipe(
    new Transform({
      transform(chunk, _encoding, done) {
        const kept = String(chunk)
          .split("\n")
          .filter((line) => !line.includes('"type":"tap"'));
        done(null, kept.join("\n"));
      },
    }),
  );
}

function newWalk(actionTimeoutMs = ACTION_TIMEOUT_MS) {
  return walker({
    browser: browserAt({
      socketPath: path.join(directory, "computers.sock"),
      ownerId: "ops-probe-a",
      browser: LIMITS,
      session: "a".repeat(32),
    }),
    limits: { ...LIMITS, actionTimeoutMs },
    control: async (url: string) => !down.has(new URL(url).hostname),
  });
}

async function visits(...hosts: string[]) {
  const walk = newWalk();
  const seen: Visit[] = [];
  try {
    for (const host of hosts) seen.push(await walk.visit(`http://${host}/`));
  } finally {
    walk.leave();
  }
  return seen;
}

async function roundOver(options: {
  readonly asked: readonly string[];
  readonly drawn: readonly string[];
  readonly loseTaps?: boolean;
}) {
  const walk = newWalk();
  const site = (host: string) => ({ url: `http://${host}/`, source: "popular" as const });
  const waiting = [...options.drawn];
  tapsAreLost = options.loseTaps ?? false;
  try {
    const { visits: seen } = await walkRound({
      asked: options.asked.map(site),
      visit: walk.visit,
      draw: async () => waiting.splice(0, 1).map(site),
      missesToBeSure: 3,
      timeIsUp: new Promise(() => undefined),
      passedBefore: new Set(),
      say: () => undefined,
    });
    return { seen, undrawn: waiting.length };
  } finally {
    tapsAreLost = false;
    walk.leave();
  }
}

const onTheHost = (options: {
  readonly uses: readonly string[];
  readonly journal?: string;
  readonly arguments?: readonly string[];
  readonly walkWithinMs?: number;
}) =>
  walkOnTheHost({
    ...options,
    directory,
    config: { runPolicy: { browser: LIMITS } },
    popularList: `http://127.0.0.1:${new URL(computer.pageProxy ?? "").port}/list`,
    uses: options.uses.map((host) => ({
      steps: [{ action: "open", url: `http://${host}/private?token=1` }],
      endedAt: null,
    })),
  });

beforeAll(async () => {
  directory = await mkdtemp(path.join(testTemporaryRoot(), "browser-walk-"));
  computer = new ComputerOnThisMachine(path.join(directory, "home"), await freePort());
  pages = createServer(async (request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    const { hostname } = new URL(request.url ?? "/", "http://other.invalid");
    if (/^(?:silent\d?|down)\.invalid$/u.test(hostname)) return;
    if (hostname === "cuts.invalid") {
      request.socket.destroy();
      return;
    }
    if (hostname === "late.invalid") await pause(ACTION_TIMEOUT_MS + 1_000);
    response.writeHead(hostname === "refuses.invalid" ? 403 : 200, {
      "content-type": "text/html; charset=utf-8",
    });
    if (siteTurnedBlank && hostname === "turns.invalid") {
      response.end(PAGES["white.invalid"]);
      return;
    }
    response.end(`<!doctype html>${PAGES[hostname] ?? "<p>no entry</p>".repeat(20)}`);
  });
  await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
  const address = pages.address();
  computer.pageProxy = `http://job:secret@127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  computers = await serveThisComputer(computer, path.join(directory, "computers.sock"), losingTaps);
}, CALL_MS);

afterAll(async () => {
  await computer?.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
  await new Promise<void>((resolve) => (computers ? computers.close(() => resolve()) : resolve()));
  pages?.closeAllConnections();
  await new Promise<void>((resolve) => (pages ? pages.close(() => resolve()) : resolve()));
  if (directory) await rm(directory, { recursive: true, force: true });
}, CALL_MS);

describe("the walk that uses the browser the way the phone does", () => {
  it(
    "[ADR-0392] passes sites whose picture arrives and answers a touch, and a site that says no",
    async () => {
      const seen = await visits(
        "search.invalid",
        "links.invalid",
        "poster.invalid",
        "covered.invalid",
        "refuses.invalid",
      );
      expect(seen.map(({ ok, phase, touch }) => ({ ok, phase, touch }))).toEqual([
        { ok: true, phase: "shown", touch: "typed" },
        { ok: true, phase: "shown", touch: "moved" },
        { ok: true, phase: "shown", touch: "untried" },
        { ok: true, phase: "shown", touch: "untried" },
        { ok: true, phase: "refused", touch: undefined },
      ]);
      for (const { heardMs, settledMs, pictureMs } of seen) {
        const order = [heardMs, settledMs, pictureMs].map(Number);
        expect(order).toEqual([...order].sort((a, b) => a - b));
      }
      expect(verdict(seen)).toMatchObject({ failed: 0, broken: false, goBack: false });
    },
    CALL_MS,
  );

  it(
    "[ADR-0392][reverse] fails a blank page and a silent one the machine itself can reach, and forgives one nobody can",
    async () => {
      const [good, white, silent, away] = await visits(
        "search.invalid",
        "white.invalid",
        "silent.invalid",
        "down.invalid",
      );
      expect(good?.ok).toBe(true);
      expect(white).toMatchObject({ ok: false, phase: "shown", empty: true });
      expect(silent).toMatchObject({ ok: false, phase: "unanswered" });
      expect(away).toMatchObject({ ok: true, phase: "unanswered", siteDown: true });
      expect(verdict([good, white, silent, away])).toMatchObject({ failed: 2, broken: false });
      expect(verdict([white, silent, away])).toMatchObject({ broken: true, goBack: true });
      expect(verdict([good, { ...(white as Visit), passedBefore: true }])).toMatchObject({
        regressed: 1,
        goBack: true,
      });
    },
    CALL_MS,
  );

  it(
    "[I-261224-ugnp] does not say a touch was lost when Himawari's own click took longer than the owner was given",
    async () => {
      tapsAreLost = true;
      const [slow] = await visits("slow.invalid").finally(() => {
        tapsAreLost = false;
      });
      expect(slow).toMatchObject({ ok: true, phase: "shown", touch: "untried" });
    },
    CALL_MS,
  );

  it(
    "[I-261224-ugnp] brings the field it asks the owner to touch out from under a banner",
    async () => {
      const [banner] = await visits("banner.invalid");
      expect(banner).toMatchObject({ ok: true, phase: "shown", touch: "typed" });
    },
    CALL_MS,
  );

  it(
    "goes on to the next thing to touch as soon as it hears the first one is outside the picture, however long it may wait",
    async () => {
      const walk = newWalk(10 * CALL_MS);
      const seen = await walk.visit("http://aside.invalid/").finally(() => walk.leave());
      expect(seen).toMatchObject({ ok: true, phase: "shown", touch: "typed" });
    },
    CALL_MS,
  );

  it(
    "[ADR-0392][reverse] fails when the owner's touches never arrive though Himawari's do",
    async () => {
      tapsAreLost = true;
      const seen = await visits("search.invalid", "links.invalid").finally(() => {
        tapsAreLost = false;
      });
      expect(seen.map(({ ok, touch }) => ({ ok, touch }))).toEqual([
        { ok: false, touch: "none" },
        { ok: false, touch: "none" },
      ]);
      expect(verdict(seen)).toMatchObject({ broken: true, goBack: true });
    },
    CALL_MS,
  );

  it(
    "[I-261226-fva9] a single site that ignores a touch is not a broken browser: other sites are drawn until one answers",
    async () => {
      const { seen, undrawn } = await roundOver({
        asked: ["poster.invalid", "covered.invalid", "deaf.invalid"],
        drawn: ["poster.invalid", "search.invalid", "links.invalid"],
      });
      expect(seen.map(({ touch }) => touch)).toEqual([
        "untried",
        "untried",
        "none",
        "untried",
        "typed",
      ]);
      expect(undrawn).toBe(1);
      expect(verdict(seen)).toMatchObject({ failed: 1, broken: false, goBack: false });
      expect(verdict(seen.slice(0, 3))).toMatchObject({ broken: false, goBack: false });
    },
    CALL_MS,
  );

  it(
    "[I-261226-fva9] types only where words fit: a slider, a number, a date or a fixed box that takes no words is not a lost touch",
    async () => {
      const seen = await visits("dials.invalid", "dial-and-search.invalid");
      expect(seen.map(({ ok, touch }) => ({ ok, touch }))).toEqual([
        { ok: true, touch: "moved" },
        { ok: true, touch: "typed" },
      ]);
    },
    CALL_MS,
  );

  it(
    "[I-261226-fva9][reverse] a lost touch is still found on a page whose first controls take no words",
    async () => {
      tapsAreLost = true;
      const seen = await visits("dials.invalid", "dial-and-search.invalid").finally(() => {
        tapsAreLost = false;
      });
      expect(seen.map(({ ok, touch }) => ({ ok, touch }))).toEqual([
        { ok: false, touch: "none" },
        { ok: false, touch: "none" },
      ]);
      expect(verdict(seen)).toMatchObject({ broken: true, goBack: true });
    },
    CALL_MS,
  );

  it(
    "[I-261226-fva9][reverse] touches that never arrive are found even when the first sites have nothing to touch",
    async () => {
      const { seen } = await roundOver({
        asked: ["poster.invalid"],
        drawn: ["search.invalid", "links.invalid", "search.invalid", "links.invalid"],
        loseTaps: true,
      });
      expect(seen.map(({ touch }) => touch)).toEqual(["untried", "none", "none", "none"]);
      expect(verdict(seen)).toMatchObject({ broken: true, goBack: true });
    },
    CALL_MS,
  );

  it(
    "[I-261226-fva9] a popular site that hangs up on the browser is the site's own doing, unless no site opens at all",
    async () => {
      const { seen } = await roundOver({ asked: ["cuts.invalid", "search.invalid"], drawn: [] });
      expect(seen[0]).toMatchObject({ ok: true, phase: "failed", why: "failed hung_up" });
      expect(verdict(seen)).toMatchObject({ failed: 0, broken: false });
      expect(verdict(seen.slice(0, 1))).toMatchObject({ broken: true, goBack: true });
    },
    CALL_MS,
  );

  it(
    "[ADR-0392] walks the sites the owner used, keeps their names out of the log, and fails on trouble he met himself",
    async () => {
      const trouble = '{"event":"browser.trouble","kind":"slow","ms":9000}';
      const { status, output } = await onTheHost({
        uses: ["search.invalid", "links.invalid", "search.invalid"],
        journal: `${trouble}\n${trouble}\n{"event":"web.read_failed","kind":"other"}`,
        arguments: ["--own-use"],
      });
      expect(output).toMatch(/^OPS_WALK used-1 PASS /mu);
      expect(output).toMatch(/^OPS_WALK used-2 PASS /mu);
      expect(output).toMatch(/^OPS_WALK_POPULAR_UNAVAILABLE /mu);
      expect(output).toMatch(
        /^OPS_WALK_RESULT \{"sites":2,"failed":0,"regressed":0,"broken":false/mu,
      );
      expect(output).toMatch(/^OPS_OWN_USE since=\S+ slow=2 $/mu);
      expect(output).toMatch(/^OPS_SEALED_KEY \S+$/mu);
      expect(output).not.toMatch(/search\.invalid|links\.invalid|token/u);
      expect(status, output).toBe(1);
    },
    CALL_MS,
  );

  it(
    "[I-270102-k430] the computer stopping under the live view ends that view, and the walk goes on",
    async () => {
      const behind = path.join(directory, "computers.sock");
      const front = path.join(directory, "stopping.sock");
      let cutShort = 0;
      const stopping = createSocketServer((phone) => {
        phone.on("error", () => undefined);
        phone.once("data", (first) => {
          if (JSON.parse(String(first)).method === "live" && cutShort === 0) {
            cutShort += 1;
            phone.end("OCI runtime exec failed: cannot execute in container in state stopped\r\n");
            return;
          }
          const on = createConnection(behind, () => on.write(first));
          on.on("error", () => undefined);
          on.pipe(phone).pipe(on);
        });
      });
      await new Promise<void>((resolve) => stopping.listen(front, resolve));
      const { visit, leave } = walker({
        browser: browserAt({
          socketPath: front,
          ownerId: TEST_OWNER,
          browser: LIMITS,
          session: "e".repeat(32),
        }),
        limits: LIMITS,
        control: async () => true,
      });
      try {
        expect(await visit("http://links.invalid/")).toMatchObject({ ok: true, phase: "shown" });
        expect(cutShort).toBe(1);
      } finally {
        leave();
        await new Promise<void>((resolve) => stopping.close(() => resolve()));
      }
    },
    CALL_MS,
  );

  it(
    "[I-270102-k430][reverse] a walk that breaks says so, and is not taken for a site that did not pass",
    async () => {
      const kept = path.join(directory, "kept/last.json");
      await mkdir(path.dirname(kept), { recursive: true });
      await writeFile(kept, "{");
      try {
        for (const asked of [
          [],
          [`--beside=${path.join(directory, "computers.sock")}`, "--before"],
        ]) {
          const broke = await onTheHost({ uses: ["search.invalid"], arguments: asked });
          expect(broke.output).toMatch(/^OPS_WALK_BROKE /mu);
          expect(broke.status, broke.output).toBe(71);
        }
      } finally {
        await rm(kept, { force: true });
      }
    },
    CALL_MS,
  );

  it(
    "[ADR-0392][reverse] says go back when a site that passed before stops passing, asking the same questions again",
    async () => {
      expect((await onTheHost({ uses: ["search.invalid", "links.invalid"] })).status).toBe(0);
      tapsAreLost = true;
      const worse = await onTheHost({ uses: ["search.invalid"] }).finally(() => {
        tapsAreLost = false;
      });
      expect(worse.output).toMatch(/"regressed":1,.*"goBack":true/u);
      expect(worse.status).toBe(3);
      const again = await onTheHost({ uses: [], arguments: ["--same-questions"] });
      expect(again.output).toMatch(/^OPS_WALK used-1 PASS /mu);
      expect(again.status).toBe(0);
    },
    CALL_MS,
  );

  it(
    "[I-261224-ugnp] stops when its time is up, judges the sites it got to, and goes back only when it got to none",
    async () => {
      const uses = ["search.invalid", "silent1.invalid", "silent2.invalid", "silent3.invalid"];
      const some = await onTheHost({ uses, walkWithinMs: 11_000 });
      expect(some.output).toMatch(/^OPS_WALK used-1 PASS /mu);
      expect(some.output).toMatch(/^OPS_WALK_TIME_UP \{"ms":11000,"unasked":[1-3]\}$/mu);
      expect(some.output).toMatch(/^OPS_SEALED_KEY \S+$/mu);
      expect(some.status, some.output).toBe(1);
      const none = await onTheHost({ uses, walkWithinMs: 1 });
      expect(none.output).toMatch(/^OPS_WALK_TIME_UP \{"ms":1,"unasked":4\}$/mu);
      expect(none.status, none.output).toBe(3);
    },
    CALL_MS,
  );

  it(
    "[I-261224-hvke] a release asked beside the serving one tells a site that changed from a browser that got worse",
    async () => {
      const beside = (whose: "before" | "now") =>
        onTheHost({
          uses: [],
          arguments: [`--beside=${path.join(directory, "computers.sock")}`, `--${whose}`],
        });
      const passed = async () =>
        JSON.parse(await readFile(path.join(directory, "kept/last.json"), "utf8")).passed;
      const uses = ["search.invalid", "turns.invalid"];
      try {
        expect((await onTheHost({ uses })).status).toBe(0);
        siteTurnedBlank = true;
        expect((await onTheHost({ uses })).status).toBe(3);

        siteTurnedBlank = false;
        const opens = await beside("before");
        expect(opens.output).toMatch(/^OPS_WALK_BESIDE before doubted-1 PASS /mu);
        expect(opens.output).toMatch(/^OPS_WALK_BESIDE before control-2 PASS /mu);
        expect(opens.output).not.toMatch(/turns\.invalid|search\.invalid/u);
        expect(opens.output).toMatch(/^OPS_SEALED_KEY \S+$/mu);
        expect(opens.status).toBe(0);
        expect(await passed()).toContain("http://turns.invalid/");
        expect((await beside("now")).status).toBe(0);
        siteTurnedBlank = true;
        expect((await beside("now")).status).toBe(1);

        const neither = await beside("before");
        expect(neither.output).toMatch(
          /^OPS_WALK_BESIDE_RESULT \{"whose":"before","answer":"sameTrouble"\}$/mu,
        );
        expect(neither.status).toBe(1);
        expect(await passed()).toEqual(["http://search.invalid/"]);
        expect((await onTheHost({ uses })).status).toBe(1);
      } finally {
        siteTurnedBlank = false;
      }
    },
    CALL_MS * 2,
  );

  it("[I-261224-hvke][reverse] a comparison that proves nothing excuses nothing", () => {
    const seen = (url: string, ok: boolean, rest: Partial<Visit> = {}) =>
      ({ url, ok, phase: "shown", ...rest }) as Visit;
    const last = { sites: [], passed: ["a", "c"], broken: false, worse: ["a"], opened: ["c"] };
    const answer = (visits: readonly Visit[], changes: Partial<LastWalk> = {}) => {
      const then = { ...last, ...changes };
      const asked = besideQuestions("before", then);
      return besideVerdict({ whose: "before", last: then, ...asked, visits }).answer;
    };
    expect(answer([seen("a", false), seen("c", true)])).toBe("sameTrouble");
    expect(answer([seen("a", false), seen("c", false)])).toBe("notComparable");
    expect(answer([seen("a", false)])).toBe("notComparable");
    expect(answer([], { worse: [] })).toBe("notComparable");
    expect(answer([seen("a", false), seen("c", true)], { broken: true })).toBe("opensNothing");
    expect(answer([seen("a", false)], { opened: [] })).toBe("opensNothing");
    expect(answer([seen("a", true, { siteDown: true }), seen("c", true)])).toBe("sameTrouble");
    expect(answer([seen("a", true), seen("c", true)], { broken: true })).toBe("opens");
  });
});
