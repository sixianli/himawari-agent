import { readdir } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CALL_MS, refOf } from "../fixtures/browser-tool-harness.ts";
import { type Live, LiveBrowser, type LiveMessage, WATCH } from "../fixtures/live-browser.ts";

const SITE = "http://hotel.invalid";
const FILE_LIMIT = 100_000;
const STYLE = `<style>body { margin: 0; font-size: 20px }
.row { position: absolute; left: 100px; width: 300px; height: 40px }</style>`;
const ROWS = { first: 100, second: 200, third: 300 };

const PAGES: Readonly<Record<string, string>> = {
  "/guests": `<title>guests</title>${STYLE}
    <select id="guests" class="row" style="top: 100px" onchange="document.title = 'guests:' + this.value">
      <option value="one">1 人</option>
      <option value="two" disabled>2 人（满房）</option>
      <optgroup label="家庭房"><option value="three">3 人</option></optgroup>
    </select>
    <select id="late" class="row" style="top: 200px" onfocus="this.innerHTML = '<option>先选</option><option>刚加载</option>'" onchange="document.title = 'late:' + this.value"><option>先选</option></select>
    <select class="row" style="top: 300px" disabled><option>不能选</option></select>`,
  "/dates": `<title>dates</title>${STYLE}
    <input id="day" type="date" class="row" style="top: 100px" value="2027-01-03" min="2027-01-01" max="2027-01-31" onchange="document.title = 'day:' + this.value">
    <button class="row" style="top: 200px" onclick="document.querySelector('#time').showPicker()">选时间</button>
    <input id="time" type="time" class="row" style="top: 300px" onchange="document.title = 'time:' + this.value">`,
  "/nested": `<title>nested</title>${STYLE}
    <iframe style="position: absolute; left: 80px; top: 60px; width: 400px; height: 300px; border: 7px solid; padding: 13px" src="http://inner.invalid/inner"></iframe>`,
  "/inner": `${STYLE}<div id="host"></div><script>
    const root = document.querySelector("#host").attachShadow({ mode: "open" });
    root.innerHTML = '<select style="position: absolute; left: 40px; top: 40px; width: 200px; height: 40px"><option>北</option><option>南</option></select>';
    root.querySelector("select").addEventListener("change", (event) => top.postMessage(event.target.value, "*"));
  </script>`,
  "/asks": `<title>asks</title>${STYLE}
    <button class="row" style="top: 100px" onclick="document.title = confirm('确定取消这笔预订吗？') ? 'cancelled' : 'kept'">取消预订</button>
    <button class="row" style="top: 200px" onclick="document.title = 'name:' + prompt('贵姓？', '王')">姓名</button>
    <button class="row" style="top: 300px" onclick="alert('订单号 4417'); document.title = 'told'">订单号</button>`,
  "/moving": `<title>moving</title>${STYLE}
    <select class="row" style="top: 100px" onmousedown="setTimeout(() => { location.href = '/guests' }, 800)"><option>一</option></select>`,
  "/files": `<title>files</title>${STYLE}
    <button class="row" style="top: 100px" onclick="document.querySelector('#papers').click()">选择文件</button>
    <input id="papers" type="file" accept="image/*,.pdf" multiple hidden>
    <script>document.querySelector("#papers").addEventListener("change", async (event) => {
      const files = [...event.target.files];
      document.title = (await Promise.all(files.map(async (file) => file.name + "=" + (await file.text())))).join("|");
    })</script>`,
};
const NESTED_LISTENER = `<script>addEventListener("message", (event) => { document.title = "nested:" + event.data; });</script>`;

const browser = new LiveBrowser();
const act = browser.act.bind(browser);
const titleBecomes = browser.titleBecomes.bind(browser);

beforeAll(
  () =>
    browser.start((request, response) => {
      const { pathname } = new URL(request.url ?? "/", SITE);
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        `<!doctype html>${pathname === "/nested" ? NESTED_LISTENER : ""}${PAGES[pathname] ?? ""}`,
      );
    }),
  CALL_MS,
);

afterAll(() => browser.stop(), CALL_MS);

const isAsk = (message: LiveMessage) => message.type === "ask";
const isAsked = (message: LiveMessage) => message.type === "asked";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class Owner {
  readonly live: Live;
  readonly size: { readonly width: number; readonly height: number };

  constructor(live: Live, size: { width: number; height: number }) {
    this.live = live;
    this.size = size;
  }

  static async takesOver(page: string, asks = true): Promise<Owner> {
    expect(await act({ action: "open", url: `${SITE}${page}` })).toMatchObject({ ok: true });
    const live = browser.watch({ ...WATCH, maxFileBytes: FILE_LIMIT });
    await live.next((message) => message.type === "ready");
    const frame = await live.frame();
    live.send({ type: "control", mode: "takeover", ...(asks ? { asks } : {}) });
    await live.next((message) => message.type === "control");
    return new Owner(live, { width: frame.width ?? 0, height: frame.height ?? 0 });
  }

  tap(x: number, y: number) {
    this.live.send({ type: "tap", x: x / this.size.width, y: y / this.size.height });
  }

  tapRow(row: keyof typeof ROWS) {
    this.tap(250, ROWS[row] + 20);
  }

  asked() {
    return this.live.next(isAsk);
  }

  async answers(ask: LiveMessage, value: string | null) {
    this.live.send({ type: "answer", id: ask.id, value });
    const over = await this.live.next(isAsked);
    expect(over.id).toBe(ask.id);
    return over;
  }

  async givesBack() {
    this.live.send({ type: "control", mode: "view" });
    await this.live.next((message) => message.type === "control");
    await this.live.close();
  }

  boxInPixels(ask: LiveMessage) {
    const { x = 0, y = 0, width = 0, height = 0 } = ask.box ?? {};
    return [
      x * this.size.width,
      y * this.size.height,
      width * this.size.width,
      height * this.size.height,
    ].map(Math.round);
  }
}

describe("while the owner drives, what the page pops up comes to the phone", () => {
  it(
    "sends a drop-down's choices with where it is, and puts the owner's choice into the page",
    async () => {
      const owner = await Owner.takesOver("/guests");
      owner.tapRow("first");
      const ask = await owner.asked();
      expect(ask).toMatchObject({
        kind: "choose",
        options: [
          { value: "0", label: "1 人", disabled: false, selected: true },
          { value: "1", label: "2 人（满房）", disabled: true, selected: false },
          { value: "2", label: "3 人", group: "家庭房", disabled: false, selected: false },
        ],
      });
      expect(owner.boxInPixels(ask)).toEqual([100, 100, 300, 40]);
      expect((await owner.answers(ask, "2")).failed).toBeUndefined();
      await owner.givesBack();
      expect(await titleBecomes("guests:three")).toBe("guests:three");
    },
    CALL_MS,
  );

  it(
    "offers the choices a page loads only when its drop-down is touched, and asks nothing for one that is switched off",
    async () => {
      const owner = await Owner.takesOver("/guests");
      owner.tapRow("third");
      owner.tapRow("second");
      const ask = await owner.asked();
      expect(ask.options?.map(({ label }) => label)).toEqual(["先选", "刚加载"]);
      await owner.answers(ask, "1");
      await owner.givesBack();
      expect(await titleBecomes("late:刚加载")).toBe("late:刚加载");
    },
    CALL_MS,
  );

  it(
    "leaves the page as it was when the owner closes the menu without choosing",
    async () => {
      const owner = await Owner.takesOver("/guests");
      owner.tapRow("first");
      await owner.answers(await owner.asked(), null);
      await owner.givesBack();
      await pause(500);
      expect(await titleBecomes("guests")).toBe("guests");
    },
    CALL_MS,
  );

  it(
    "asks for a day with the limits the page set, and for a time when a button of the page opens the time box",
    async () => {
      const owner = await Owner.takesOver("/dates");
      owner.tapRow("first");
      const day = await owner.asked();
      expect(day).toMatchObject({
        kind: "date",
        value: "2027-01-03",
        min: "2027-01-01",
        max: "2027-01-31",
      });
      await owner.answers(day, "2027-01-05");
      owner.tapRow("second");
      const time = await owner.asked();
      expect(time).toMatchObject({ kind: "time", value: "" });
      expect(owner.boxInPixels(time)[1]).toBe(300);
      expect((await owner.answers(time, "25:99")).failed).toBe(true);
      owner.tapRow("third");
      await owner.answers(await owner.asked(), "18:30");
      await owner.givesBack();
      expect(await titleBecomes("time:18:30")).toBe("time:18:30");
    },
    CALL_MS,
  );

  it(
    "finds a drop-down inside a frame from another site and inside a shadow root",
    async () => {
      const owner = await Owner.takesOver("/nested");
      await pause(500);
      owner.tap(80 + 7 + 13 + 140, 60 + 7 + 13 + 60);
      const ask = await owner.asked();
      expect(owner.boxInPixels(ask)).toEqual([140, 120, 200, 40]);
      await owner.answers(ask, "1");
      await owner.givesBack();
      expect(await titleBecomes("nested:南")).toBe("nested:南");
    },
    CALL_MS,
  );

  it(
    "lets the owner answer what the page asks and tells, instead of answering Cancel for them",
    async () => {
      const owner = await Owner.takesOver("/asks");
      owner.tapRow("first");
      const sure = await owner.asked();
      expect(sure).toMatchObject({
        kind: "confirm",
        host: "hotel.invalid",
        message: "确定取消这笔预订吗？",
      });
      owner.tapRow("third");
      await owner.answers(sure, "");
      await pause(300);
      owner.tapRow("second");
      const name = await owner.asked();
      expect(name).toMatchObject({ kind: "prompt", message: "贵姓？", value: "王" });
      await owner.answers(name, "李");
      await owner.givesBack();
      expect(await titleBecomes("name:李")).toBe("name:李");

      const again = await Owner.takesOver("/asks");
      again.tapRow("first");
      await again.answers(await again.asked(), null);
      await again.givesBack();
      expect(await titleBecomes("kept")).toBe("kept");
    },
    CALL_MS,
  );

  it(
    "shows a notice of the page until the owner has read it, and gives an unanswered question back to Himawari",
    async () => {
      const owner = await Owner.takesOver("/asks");
      owner.tapRow("third");
      const told = await owner.asked();
      expect(told).toMatchObject({ kind: "alert", message: "订单号 4417" });
      await owner.answers(told, "");
      owner.tapRow("first");
      const sure = await owner.asked();
      owner.live.send({ type: "control", mode: "view" });
      expect((await owner.live.next(isAsked)).id).toBe(sure.id);
      await owner.live.close();
      const read = (await act({ action: "read" })) as { popUp?: boolean; text?: string };
      expect(read.popUp).toBe(true);
      expect(read.text).toContain('[d2 button "Cancel: 确定取消这笔预订吗？"]');
      expect(await act({ action: "click", ref: "d2" })).toMatchObject({ ok: true });
      expect(await titleBecomes("kept")).toBe("kept");
    },
    CALL_MS,
  );

  it(
    "brings a question Himawari left open to the owner who takes over",
    async () => {
      const opened = (await act({ action: "open", url: `${SITE}/asks` })) as { text?: string };
      expect(
        await act({ action: "click", ref: refOf(opened.text ?? "", /取消预订/) }),
      ).toMatchObject({ ok: true, popUp: true });
      const live = browser.watch({ ...WATCH, maxFileBytes: FILE_LIMIT });
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover", asks: true });
      const ask = await live.next(isAsk);
      expect(ask.kind).toBe("confirm");
      const { data } = await live.frame();
      live.send({ type: "frame", maxWidth: 320, maxHeight: 320, quality: 50 });
      await live.next((message) => message.type === "frame" && message.data !== data);
      live.send({ type: "answer", id: ask.id, value: "" });
      await live.next(isAsked);
      live.send({ type: "control", mode: "view" });
      await live.next((message) => message.type === "control" && message.mode === "view");
      await live.close();
      expect(await titleBecomes("cancelled")).toBe("cancelled");
    },
    CALL_MS,
  );

  it(
    "[ADR-0392] takes the phone's size and shape while a question is open, and shows the page in them once it is answered",
    async () => {
      const opened = (await act({ action: "open", url: `${SITE}/asks` })) as { text?: string };
      expect(
        await act({ action: "click", ref: refOf(opened.text ?? "", /取消预订/) }),
      ).toMatchObject({ ok: true, popUp: true });
      const live = browser.watch({ ...WATCH, maxFileBytes: FILE_LIMIT });
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover", asks: true });
      const ask = await live.next(isAsk);
      const { data } = await live.frame();
      live.send({ type: "frame", maxWidth: 390, maxHeight: 844, quality: 50 });
      while ((await live.frame()).data === data);
      live.send({
        type: "shape",
        desk: false,
        screen: { width: 390, height: 700, scale: 3, mobile: true },
      });
      live.send({ type: "answer", id: ask.id, value: "" });
      await live.next(isAsked);
      while ((await live.frame()).width !== 390);
      live.send({ type: "control", mode: "view" });
      await live.next((message) => message.type === "control" && message.mode === "view");
      await live.close();
    },
    CALL_MS,
  );

  it(
    "puts the files the owner picked into the page, and refuses one over the limit without keeping it",
    async () => {
      const owner = await Owner.takesOver("/files");
      owner.tapRow("first");
      const ask = await owner.asked();
      expect(ask).toMatchObject({
        kind: "file",
        accept: "image/*,.pdf",
        multiple: true,
        maxBytes: FILE_LIMIT,
      });
      const part = (file: number, name: string, offset: number, words: string) =>
        owner.live.send({
          type: "file",
          id: ask.id,
          file,
          name,
          offset,
          data: Buffer.from(words).toString("base64"),
        });
      part(0, "护照.pdf", 0, "first ");
      part(0, "护照.pdf", 6, "half");
      part(1, "护照.pdf", 0, "second");
      expect((await owner.answers(ask, "")).failed).toBeUndefined();

      owner.tapRow("first");
      const big = await owner.asked();
      for (let sent = 0; sent <= FILE_LIMIT; sent += 30_000)
        owner.live.send({
          type: "file",
          id: big.id,
          file: 0,
          name: "big.pdf",
          offset: sent,
          data: Buffer.alloc(30_000).toString("base64"),
        });
      expect(await owner.live.next(isAsked)).toMatchObject({ id: big.id, failed: true });
      await owner.givesBack();
      const title = "护照.pdf=first half|护照.pdf=second";
      expect(await titleBecomes(title)).toBe(title);

      const kept = async () =>
        (await readdir(browser.home, { recursive: true })).filter(
          (name) => path.basename(name) === "护照.pdf" || path.basename(name) === "big.pdf",
        );
      expect((await kept()).map((name) => path.basename(name))).toEqual(["护照.pdf", "护照.pdf"]);
    },
    CALL_MS,
  );

  it(
    "keeps answering Cancel by itself for an App that cannot show the question",
    async () => {
      const owner = await Owner.takesOver("/asks", false);
      owner.tapRow("first");
      await owner.givesBack();
      expect(await titleBecomes("kept")).toBe("kept");
    },
    CALL_MS,
  );

  it(
    "takes an open menu away when the page moves on, and when the takeover time runs out",
    async () => {
      const owner = await Owner.takesOver("/moving");
      owner.tapRow("first");
      const gone = await owner.asked();
      expect((await owner.live.next(isAsked)).id).toBe(gone.id);
      await owner.givesBack();
      await titleBecomes("guests");
      const live = browser.watch({ ...WATCH, controlLimitMs: 3_000 });
      await live.next((message) => message.type === "ready");
      const { width = 1, height = 1 } = await live.frame();
      live.send({ type: "control", mode: "takeover", asks: true });
      live.send({ type: "tap", x: 250 / width, y: 120 / height });
      const ask = await live.next(isAsk);
      expect((await live.next(isAsked)).id).toBe(ask.id);
      expect(
        await live.next((message) => message.type === "control" && message.mode === "view"),
      ).toMatchObject({ reason: "time_limit" });
      live.send({ type: "answer", id: ask.id, value: "2" });
      expect(await live.next((message) => message.type === "refused")).toMatchObject({
        reason: "BROWSER_NOT_IN_CONTROL",
      });
      await live.close();
      expect(await titleBecomes("guests")).toBe("guests");
    },
    CALL_MS,
  );
});
