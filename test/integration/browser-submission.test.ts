import { createServer, type Server } from "node:http";
import type { SubmissionCheckAnswer, SubmissionCheckRequest } from "@himawari-agent/application";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  approveThenUse,
  browserTools,
  CALL_MS,
  call,
  computer,
  installBrowserToolHarness,
  pending,
  pendingCount,
  refOf,
  respond,
  Stopped,
  stepFinding,
  use,
} from "../fixtures/browser-tool-harness.ts";

installBrowserToolHarness();

const SITE = "http://sakura.invalid";
const FORM = `<!doctype html><title>Sakura booking</title>
  <h1>Yakiniku Sakura</h1><p id="slot">29 December, 18:30, table for 2. Pay at the restaurant.</p>
  <label>Name <input id="name"></label>
  <label>Phone <input id="phone" type="tel"></label>
  <label>Coupon <select id="coupon"><option>None</option></select></label>
  <button onclick="location.href = '/confirm?' + new URLSearchParams({ name: name_(), phone: phone.value })">Continue</button>
  <button onclick="document.getElementById('more').hidden = false">Show the menu</button>
  <p id="more" hidden>Wagyu 2,000 yen</p>
  <script>function name_() { return document.getElementById("name").value }
    phone.oninput = () => { if (phone.value.endsWith("99")) slot.textContent = "29 December, 18:30 is now full." };</script>`;
const CONFIRM = `<!doctype html><title>Confirm</title><p>Is this right?</p>
  <button onclick="location.href = '/done' + location.search">Reserve</button>`;

const ASKS = `<!doctype html><title>Sakura booking</title><p>29 December, 18:30, table for 2. Pay at the restaurant.</p>
  <button onclick="if (confirm('Send this booking?')) location.href = '/done?asked=yes'">Reserve</button>`;

const CARD = {
  title: "提交这个预约？",
  rows: [
    { label: "餐厅", value: "Yakiniku Sakura" },
    { label: "时间", value: "12 月 29 日 18:30" },
    { label: "人数", value: "2 人，到店付钱" },
  ],
  shares: ["姓名", "电话"],
  also: ["提交后会顺带注册成这个网站的会员。"],
};

let pageServer: Server;
let served: string[] = [];
let steps = 0;
let asked: SubmissionCheckRequest[] = [];
const VERDICTS = {
  same: { verdict: "same", confidence: 980 },
  unsaid: { verdict: "nothing", confidence: 980 },
  ready: { verdict: "ready", confidence: 980 },
  step: { verdict: "agent", confidence: 980 },
  plain: { verdict: "plain", confidence: 980 },
} as const;
const answer = (changed: Partial<SubmissionCheckAnswer> = {}): SubmissionCheckAnswer => ({
  ...VERDICTS,
  ...changed,
});
const FULL = answer({ ready: { verdict: "not_ready", confidence: 980 } });
let judge: (request: SubmissionCheckRequest) => SubmissionCheckAnswer = () => answer();
let tools: ReturnType<typeof browserTools>;

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    const { pathname, searchParams } = new URL(request.url ?? "", SITE);
    served.push(`${pathname}?${searchParams}`);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      pathname === "/confirm"
        ? CONFIRM
        : pathname === "/asks"
          ? ASKS
          : pathname === "/done"
            ? "<title>Done</title><p>Reserved. Number 4711.</p>"
            : FORM,
    );
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const address = pageServer.address();
  computer.pageProxy = `http://job:secret@127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  tools = browserTools({
    submissionCheck: {
      check: {
        check: async (request) => {
          asked.push(request);
          return judge(request);
        },
      },
      minConfidence: 900,
      timeoutMs: 5_000,
    },
  });
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  pageServer.closeAllConnections();
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
}, CALL_MS);

beforeEach(() => {
  served = [];
  asked = [];
  judge = () => answer();
  stepFinding.of = () => ({ confirmed: false, outsideEffect: "none" });
});

interface Answer {
  readonly text: string;
  readonly note?: string;
  readonly unfilled?: readonly unknown[];
}

const step = (args: Record<string, unknown>) => {
  steps += 1;
  return call(`submission-${steps}`, args);
};
const act = async (args: Record<string, unknown>) => (await use(step(args), tools)).value as Answer;
const approved = async (args: Record<string, unknown>) =>
  (await approveThenUse(step(args), undefined, tools)).value as Answer;

async function form() {
  const { text } = await act({ action: "open", url: `${SITE}/book` });
  const ref = (name: string) => refOf(text, new RegExp(`^\\w+ ${name}$`, "u"));
  return {
    ref,
    submit: (phone = "090-0000-0000", card: unknown = CARD) => ({
      action: "submit",
      entries: [
        { ref: ref("Name"), text: "山田太郎" },
        { ref: ref("Phone"), text: phone },
      ],
      ref: ref("Continue"),
      card,
    }),
  };
}

const reached = (path: string) => served.filter((url) => url.startsWith(path));

describe("[ADR-0383] a step with nothing behind it", () => {
  it(
    "is done without asking after a page was read, while one that may leave something behind is sent back for a card and never shown as a bare question",
    async () => {
      const { ref } = await form();
      stepFinding.of = ({ element }) => ({
        confirmed: false,
        outsideEffect: String(element).includes("Show the menu") ? "none" : "possible",
      });
      const menu = await act({ action: "click", ref: ref("Show the menu") });
      expect(menu.text).toContain("Wagyu 2,000 yen");
      await expect(act({ action: "click", ref: ref("Continue") })).rejects.toMatchObject({
        code: "BROWSER_CARD_WANTED",
      });
      await expect(
        act({ action: "type", ref: ref("Phone"), text: "090-0000-0000" }),
      ).rejects.toMatchObject({ code: "BROWSER_CARD_WANTED" });
      expect(await pendingCount()).toBe(0);
      expect(reached("/confirm")).toEqual([]);
      expect((await act({ action: "read" })).text).not.toContain("090-0000-0000");
    },
    CALL_MS,
  );

  it(
    "still asks with an ordinary card when nothing could judge it",
    async () => {
      const { ref } = await form();
      stepFinding.of = () => ({ confirmed: false, outsideEffect: "not_judged" });
      await expect(act({ action: "click", ref: ref("Continue") })).rejects.toBeInstanceOf(Stopped);
      await respond(await pending(), "denied");
      expect(reached("/confirm")).toEqual([]);
    },
    CALL_MS,
  );
});

describe("[ADR-0383] one card before submitting", () => {
  it(
    "shows time, people, price, what is handed over and what else happens, and one yes fills the form, submits it and passes the site's own confirm page",
    async () => {
      const { submit } = await form();
      const first = step(submit());
      await expect(use(first, tools)).rejects.toBeInstanceOf(Stopped);
      const approval = await pending();
      expect(approval.display).toMatchObject({
        displayTitle: "提交这个预约？",
        card: {
          rows: [
            { label: "餐厅", value: "Yakiniku Sakura" },
            { label: "时间", value: "12 月 29 日 18:30" },
            { label: "人数", value: "2 人，到店付钱" },
            { label: "交出资料", value: "姓名、电话" },
            { label: "网站", value: "sakura.invalid" },
          ],
          warnings: ["提交后会顺带注册成这个网站的会员。"],
          fields: [
            { label: "Name", value: "山田太郎" },
            { label: "Phone", value: "090-0000-0000" },
          ],
          confirm: "提交",
          decline: "先不提交",
        },
      });
      expect(approval.display?.bodyPreview).toContain("090-0000-0000");
      expect(reached("/confirm")).toEqual([]);
      expect((await act({ action: "read" })).text).not.toContain("山田太郎");

      await respond(approval, "approved");
      const sent = (await use(first, tools)).value as Answer;
      expect(reached("/confirm")).toEqual([
        `/confirm?${new URLSearchParams({ name: "山田太郎", phone: "090-0000-0000" })}`,
      ]);
      expect(sent.text).toContain("Is this right?");

      const done = await act({
        action: "submit",
        ref: refOf(sent.text, /^button Reserve$/u),
        card: CARD,
      });
      expect(done.text).toContain("Number 4711");
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );

  it(
    "hands over nothing when the owner says no",
    async () => {
      const { submit } = await form();
      const first = step(submit());
      await expect(use(first, tools)).rejects.toBeInstanceOf(Stopped);
      await respond(await pending(), "denied");
      judge = () => FULL;
      await expect(use(first, tools)).rejects.toThrow(/DENY/u);
      expect((await act({ action: "read" })).text).not.toContain("山田太郎");
      expect(reached("/confirm")).toEqual([]);
    },
    CALL_MS,
  );

  it(
    "asks again for another card, for other words to fill in, and after leaving a submitted page",
    async () => {
      const { submit } = await form();
      await approved(submit());
      const again = await form();
      await expect(act(again.submit())).rejects.toBeInstanceOf(Stopped);
      await respond(await pending(), "denied");

      const other = await form();
      const slow = {
        ...other.submit(),
        entries: [...other.submit().entries, { ref: other.ref("Coupon"), text: "10%" }],
      };
      expect((await approved(slow)).unfilled).toHaveLength(1);
      expect(reached("/confirm")).toHaveLength(1);
      const changed = { ...CARD, rows: [{ label: "时间", value: "12 月 29 日 19:30" }] };
      for (const args of [other.submit("090-1111-1111"), other.submit(undefined, changed)]) {
        await expect(act(args)).rejects.toBeInstanceOf(Stopped);
        await respond(await pending(), "denied");
      }
      await act(other.submit());
      expect(reached("/confirm")).toHaveLength(2);
    },
    CALL_MS,
  );
});

describe("[ADR-0383] what stands between the yes and the site", () => {
  it(
    "the page's own confirm box after the owner's yes is answered under the same card, without a second question",
    async () => {
      const { text } = await act({ action: "open", url: `${SITE}/asks` });
      const first = await approved({
        action: "submit",
        ref: refOf(text, /^\w+ Reserve$/u),
        card: CARD,
      });
      expect(first.text).toContain("Send this booking?");
      expect(reached("/done")).toEqual([]);
      expect(await pendingCount()).toBe(0);
      const sent = await act({ action: "submit", ref: "d1", card: CARD });
      expect(sent.text).toContain("Number 4711");
      expect(reached("/done")).toEqual(["/done?asked=yes"]);
      expect(asked.at(-1)?.press).toContain("OK");
    },
    CALL_MS,
  );

  it(
    "an older extension in the owner's Chrome is named as the reason, and nothing is sent",
    async () => {
      const actions: unknown[] = [];
      const page = { url: `${SITE}/book`, title: "Sakura booking" };
      const onMac = browserTools({
        macChrome: {
          connected: () => true,
          release: () => undefined,
          exec: async (request) => {
            actions.push(request["action"]);
            return request["action"] === "fill"
              ? { ok: false, error: { code: "BROWSER_INPUT_INVALID", detail: "action" } }
              : { ok: true, page, text: '[e1 textbox "Name"] [e2 button "Continue"]' };
          },
        },
      });
      const owner = (args: Record<string, unknown>) => step({ ...args, browser: "owner" });
      await approveThenUse(owner({ action: "open", url: page.url }), undefined, onMac);
      const entries = [{ ref: "e1", text: "Osaka" }];
      await expect(
        use(owner({ action: "submit", entries, ref: "e2", card: CARD }), onMac),
      ).rejects.toMatchObject({ code: "BROWSER_MAC_CHROME_OUTDATED" });
      await expect(
        approveThenUse(owner({ action: "fill", entries }), undefined, onMac),
      ).rejects.toMatchObject({ code: "BROWSER_MAC_CHROME_OUTDATED" });
      expect(actions).not.toContain("click");
    },
    CALL_MS,
  );
});

describe("[ADR-0383] the card is held against the page", () => {
  it(
    "before the owner sees it: a card that differs, a step only the owner may take, an unsure or failed check are all sent back without asking",
    async () => {
      const { submit } = await form();
      const outcomes: readonly (readonly [() => SubmissionCheckAnswer, string])[] = [
        [() => FULL, "BROWSER_CARD_DIFFERS"],
        [() => answer({ same: { verdict: "different", confidence: 510 } }), "BROWSER_CARD_DIFFERS"],
        [() => answer({ unsaid: { verdict: "nothing", confidence: 899 } }), "BROWSER_CARD_DIFFERS"],
        [() => answer({ step: { verdict: "owner", confidence: 980 } }), "BROWSER_CARD_OWNERS_STEP"],
        [
          () => answer({ plain: { verdict: "instructs", confidence: 600 } }),
          "BROWSER_CARD_PAGE_INSTRUCTS",
        ],
        [
          () => {
            throw new Error("down");
          },
          "BROWSER_CARD_NOT_CHECKED",
        ],
      ];
      for (const [outcome, code] of outcomes) {
        judge = outcome;
        await expect(act(submit())).rejects.toMatchObject({ code });
      }
      expect(await pendingCount()).toBe(0);
      expect(reached("/confirm")).toEqual([]);
      expect(asked[0]).toMatchObject({
        card: CARD,
        fields: [
          { field: expect.stringContaining("Name"), words: "山田太郎" },
          { field: expect.stringContaining("Phone"), words: "090-0000-0000" },
        ],
        press: expect.stringContaining("Continue"),
        filled: false,
        page: { title: "Sakura booking", above: expect.stringContaining("table for 2") },
      });
    },
    CALL_MS,
  );

  it(
    "again after filling: a page that changed meanwhile is not submitted",
    async () => {
      const { submit } = await form();
      judge = ({ page }) => (page.above.includes("now full") ? FULL : answer());
      await expect(approved(submit("090-0000-0099"))).rejects.toMatchObject({
        code: "BROWSER_CARD_DIFFERS",
      });
      expect(asked.at(-1)?.filled).toBe(true);
      expect(reached("/confirm")).toEqual([]);
    },
    CALL_MS,
  );

  it(
    "refuses a password outright and an incomplete card before anything else",
    async () => {
      const { submit } = await form();
      await expect(
        act(submit(`sk-${"ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"}`)),
      ).rejects.toThrow("OUTBOUND_SECRET_NOT_SENT");
      for (const card of [undefined, {}, { ...CARD, rows: [] }, { ...CARD, title: " " }])
        await expect(act({ ...submit(), card })).rejects.toMatchObject({
          code: "BROWSER_INPUT_INVALID",
        });
      expect(asked).toEqual([]);
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );
});
