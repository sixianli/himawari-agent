import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  browserTools,
  CALL_MS,
  call,
  computer,
  installBrowserToolHarness,
  pending,
  refOf,
  respond,
  Stopped,
  use,
} from "../fixtures/browser-tool-harness.ts";

installBrowserToolHarness();

const SITE = "http://page-controls.invalid";
const LONG_CARD = `Hotel Kamogawa ${"river view ".repeat(12)}total 12,800 yen`;
const PREFECTURES = Array.from({ length: 47 }, (_, index) => `Prefecture ${index + 1}`);

const PAGES: Readonly<Record<string, string>> = {
  "/pressable": `<!doctype html><title>pressable</title>
    <style>.day, .close, .card, #cities li { cursor: pointer }</style>
    <input placeholder="City"><ul id="cities"><li onclick="out.textContent = 'city Kyoto'">Kyoto</li><li>Kyotango</li></ul>
    <table><tr><td>24</td><td class="day" aria-selected="true" onclick="out.textContent = 'day 25'">25</td><td class="day" aria-disabled="true">26</td></tr></table>
    <p class="close" onclick="out.textContent = 'closed'">Close</p>
    <span class="close modal-dismiss" onclick="out.textContent = 'dismissed'">&nbsp;</span>
    <div class="card" onclick="out.textContent = 'card'">Room with a view <button onclick="event.stopPropagation(); out.textContent = 'saved'">Save</button></div>
    <booking-widget><b slot="note">Two guests</b></booking-widget>
    <p id="out">nothing yet</p>
    <script>
      customElements.define("booking-widget", class extends HTMLElement {
        connectedCallback() {
          this.attachShadow({ mode: "open" }).innerHTML = "<p>Inside the widget</p><slot name=note></slot><button>Reserve</button>";
          this.shadowRoot.querySelector("button").onclick = () => { out.textContent = "reserved"; };
        }
      });
    </script>`,
  "/names": `<!doctype html><title>names</title>
    <a href="/kinkaku"><img alt="Golden Pavilion" width="60" height="60"></a>
    <a href="/heart"><svg width="20" height="20"><title>Favourites</title><rect width="20" height="20"/></svg></a>
    <h2 id="title">Kyoto Station</h2><a href="/station" aria-labelledby="title"><i style="display:inline-block;width:20px;height:20px"></i></a>
    <a href="/tokyo/A1301?lid=9"><i style="display:inline-block;width:20px;height:20px"></i></a>
    <a href="/hotel">${LONG_CARD}</a>
    <a href="/stay">Ha&#8288;ko&#8203;ne in&shy;n</a><p>From&#8288; 18,000 yen 👩‍🍳</p>
    <img alt="4.5 out of 5 stars" width="80" height="16">`,
  "/form": `<!doctype html><title>form</title>
    <label>Where <select id="where">${PREFECTURES.map((name) => `<option>${name}</option>`).join("")}</select></label>
    <label>Size <select id="size"><option>S</option><option> Medium  size </option></select></label>
    <label>Day <input type="date" id="day"></label>
    <label>Seats <input type="number" id="seats" min="1" max="8"></label>
    <label>Fixed <input value="member" readonly></label>
    <label class="box"><input type="checkbox" id="agree" style="position:absolute;opacity:0"><span style="position:relative;display:inline-block;width:20px;height:20px;background:#ccc"></span> I agree</label>
    <input type="radio" name="pay" id="cash" style="display:none"><label for="cash">Pay with cash</label>
    <label>Photo <input type="file"></label>
    <button onclick="out.textContent = [where.value, size.selectedIndex, day.value, seats.value, agree.checked, cash.checked].join(' / ')">Check</button>
    <p id="out"></p>`,
  "/swapped": `<!doctype html><title>swapped</title>
    <form id="search" onsubmit="event.preventDefault(); out.textContent = 'searched ' + this.elements[0].value">
      <input placeholder="At once" oninput="swap(this)">
    </form>
    <form id="lazy" onsubmit="event.preventDefault(); out.textContent = 'looked up ' + this.elements[0].value">
      <input placeholder="A moment later" oninput="setTimeout(swap, 20, this)">
    </form>
    <form id="other" onsubmit="event.preventDefault(); out.textContent = 'sent the wrong thing'">
      <input placeholder="Jumps away" oninput="this.remove(); coupon.focus()"><input id="coupon" value="SPRING">
    </form>
    <p id="out">nothing yet</p>
    <script>
      const swap = (old) => {
        const next = document.createElement("input");
        next.value = old.value;
        old.replaceWith(next);
        next.focus();
      };
    </script>`,
  "/covered": `<!doctype html><title>covered</title>
    <button onclick="out.textContent = 'ordered'">Order now</button><p id="out">not ordered</p>
    <div id="cookies" style="position:fixed;inset:0;background:#fff9"><p>We use cookies on this site</p><button onclick="cookies.remove()">Accept all</button></div>`,
  "/arriving": `<!doctype html><title>arriving</title>
    <button id="order" onclick="times += 1; out.textContent = 'ordered ' + times">Order now</button>
    <button id="never" onmousemove="cover()" onclick="out.textContent = 'never'">Never free</button>
    <button id="own">Counts itself</button><p id="out">not ordered</p>
    <script>
      let times = 0, presses = 0;
      const cover = () => {
        const sheet = document.createElement("div");
        sheet.style = "position:fixed;inset:0";
        document.body.append(sheet);
        setTimeout(() => sheet.remove(), 300);
      };
      order.addEventListener("mousemove", cover, { once: true });
      addEventListener("click", (event) => {
        if (event.target !== own) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        presses += 1;
        out.textContent = "held back " + presses;
      }, true);
    </script>`,
  "/flights": `<!doctype html><title>flights</title>
    <style>li { position: relative; width: 900px } [role=link] { position: absolute; inset: 1px } .row { position: relative; padding: 24px }</style>
    <ul><li><div role="link" tabindex="0" aria-label="From 509 dollars, select this flight"></div>
        <div class="row" style="cursor:pointer" onclick="out.textContent = 'picked the 22:20'">22:20 – 1:10 <span>Jetstar</span> $509</div></li>
      <li><div role="link" tabindex="0" aria-label="From 647 dollars, select this flight"></div>
        <div class="row">Sold out a minute ago</div></li></ul><p id="out"></p>`,
  "/signup": `<!doctype html><title>signup</title>
    <label>City <input oninput="if (document.querySelector('#offer')) this.value = ''; out.textContent = 'going to ' + this.value"></label>
    <button>Search</button><p id="out"></p>
    <div id="shade" style="position:fixed;inset:0;background:#0009"></div>
    <div id="offer" style="position:fixed;inset:30%;background:#fff"><p>Sign in and save 10%</p><button onclick="shade.remove(); offer.remove()">No thanks</button></div>`,
  "/picky": `<!doctype html><title>picky</title>
    <label>Phone <input id="phone" value="+81"></label><label>Broken <input oninput="this.value = ''"></label><p id="out"></p>
    <script>
      let typed = "";
      phone.onkeydown = (event) => { if (event.key.length === 1 && !event.ctrlKey) typed += event.key; };
      phone.oninput = () => { phone.value = typed || "+81"; out.textContent = "calling " + phone.value; };
    </script>`,
  "/marked": `<!doctype html><title>marked</title>
    <main aria-hidden="true"><h1>Notice about the earthquake</h1><a href="/notice">Read the notice</a></main>
    <shop-button>Accept all</shop-button>
    <p>Saved <span aria-hidden="true">check_circle</span></p>
    <div aria-hidden="true" style="position:fixed;left:-400px;width:300px"><a href="/menu">Side menu</a></div>
    <script>
      customElements.define("shop-text", class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = "<span><slot></slot></span>"; }
      });
      customElements.define("shop-button", class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = "<button><shop-text><slot></slot></shop-text></button>"; }
      });
    </script>`,
  "/app": `<!doctype html><title>app</title>
    <nav style="height:40px"><a href="/inbox">Inbox</a></nav>
    <main style="position:fixed;inset:60px 0 60px 0;overflow:auto"><h1>Letters</h1><button>Write</button></main>
    <div style="position:fixed;bottom:0;height:50px">We use cookies <button>Fine</button></div>`,
  "/quiet": `<!doctype html><title>quiet</title><style>label, .wrap { cursor: pointer } ul { cursor: pointer }</style>
    <details><summary>More</summary><p>folded away</p></details>
    <p style="display:none">not displayed</p><div style="visibility:hidden">invisible <b style="visibility:visible">but this shows</b></div>
    <label>Name <input></label>
    <span class="wrap"><button>Only one</button></span>
    <ul><li>First pick</li><li>Second pick</li></ul>
    <p>Plain words stay plain</p>`,
};

let pageServer: Server;
let steps = 0;

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    const { pathname } = new URL(request.url ?? "/", SITE);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(PAGES[pathname] ?? "<p>nothing here</p>");
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const address = pageServer.address();
  computer.pageProxy = `http://job:secret@127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  pageServer.closeAllConnections();
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
}, CALL_MS);

async function act(args: Record<string, unknown>): Promise<string> {
  steps += 1;
  const step = call(`controls-${steps}`, args);
  const quick = browserTools({ actionTimeoutMs: 2_000 });
  const result = await use(step, quick).catch(async (error: unknown) => {
    if (!(error instanceof Stopped)) throw error;
    await respond(await pending(), "approved");
    return use(step, quick);
  });
  return (result.value as { text: string }).text;
}

const open = (page: string) => act({ action: "open", url: `${SITE}${page}` });
const press = async (text: string, pattern: RegExp) =>
  act({ action: "click", ref: refOf(text, pattern) });
const fill = async (text: string, pattern: RegExp, words: string) =>
  act({ action: "type", ref: refOf(text, pattern), text: words });

describe("Himawari sees and can use what a person sees on a page", () => {
  it(
    "[I-261220-qou7] can press things the page did not mark as buttons, also inside a web component",
    async () => {
      let text = await open("/pressable");
      expect(text).toContain("Inside the widget");
      expect(text).toContain("Two guests");
      expect(text).toMatch(/clickable "25" \(selected\)/u);
      expect(text).toMatch(/clickable "26" \(disabled\)/u);
      expect(text).toMatch(/clickable "" \(class "close modal-dismiss"\)/u);
      for (const [pattern, after] of [
        [/^clickable Kyoto$/u, "city Kyoto"],
        [/^clickable 25$/u, "day 25"],
        [/^clickable Close$/u, "closed"],
        [/^clickable Room with a view/u, "card"],
        [/^button Save$/u, "saved"],
        [/^button Reserve$/u, "reserved"],
      ] as const) {
        text = await press(text, pattern);
        expect(text).toContain(after);
      }
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] names pictures and icons, says where a link without a name goes, and does not cut a card before its price",
    async () => {
      const text = await open("/names");
      expect(text).toMatch(/link "Golden Pavilion"/u);
      expect(text).toMatch(/link "Favourites"/u);
      expect(text).toMatch(/link "Kyoto Station"/u);
      expect(text).toMatch(/link "" \(to \/tokyo\/A1301\)/u);
      expect(text).toContain("total 12,800 yen");
      expect(text).toContain("4.5 out of 5 stars");
      expect(text).toMatch(/link "Hakone inn"/u);
      expect(text).toContain("From 18,000 yen 👩‍🍳");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] reads a page that marks its own main part as hidden, and names a button whose words sit in a web component",
    async () => {
      const text = await open("/marked");
      expect(text).toContain("Notice about the earthquake");
      expect(text).toMatch(/link "Read the notice"/u);
      expect(text).toMatch(/button "Accept all"/u);
      for (const unseen of ["check_circle", "Side menu"]) expect(text).not.toContain(unseen);
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] shows what a list offers and what a field takes, and says why when it does not fit",
    async () => {
      let text = await open("/form");
      expect(text).toMatch(/combobox "Where" \(value "Prefecture 1", options "Prefecture 1", /u);
      expect(text).toContain('"Prefecture 40"');
      expect(text).toMatch(/combobox "Size" \(value "S", options "S", "Medium size"\)/u);
      expect(text).toMatch(/textbox "Day" \(empty, write as YYYY-MM-DD\)/u);
      expect(text).toMatch(/textbox "Seats" \(empty, number 1 to 8\)/u);
      expect(text).toMatch(/textbox "Fixed" \(value "member", read-only\)/u);
      expect(text).toMatch(/checkbox "I agree" \(unchecked\)/u);
      expect(text).toMatch(/radio "Pay with cash" \(unchecked\)/u);

      await expect(fill(text, /^combobox Where$/u, "Kyoto")).rejects.toMatchObject({
        code: "BROWSER_ACTION_FAILED",
        note: expect.stringContaining('"Prefecture 2"'),
      });
      text = await fill(text, /^combobox Where$/u, "Prefecture 26");
      text = await fill(text, /^combobox Size$/u, "Medium size");
      text = await fill(text, /^textbox Day$/u, "2026-12-25");
      await expect(fill(text, /^textbox Day$/u, "12/25/2026")).rejects.toMatchObject({
        note: expect.stringContaining("YYYY-MM-DD"),
      });
      await expect(fill(text, /^textbox Seats$/u, "two")).rejects.toMatchObject({
        note: expect.stringContaining("number 1 to 8"),
      });
      text = await fill(text, /^textbox Seats$/u, "2");
      text = await press(text, /^checkbox I agree$/u);
      expect(text).toMatch(/checkbox "I agree" \(checked\)/u);
      text = await press(text, /^radio Pay with cash$/u);
      text = await press(text, /^button Check$/u);
      expect(text).toContain("Prefecture 26 / 1 / 2026-12-25 / 2 / true / true");
      await expect(press(text, /^file Photo$/u)).rejects.toMatchObject({
        code: "BROWSER_FILE_WANTED",
      });
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] says what is in the way of a button, so Himawari can close it and go on",
    async () => {
      const text = await open("/covered");
      const blocked = await press(text, /^button Order now$/u).catch((error: unknown) => error);
      expect(blocked).toMatchObject({
        code: "BROWSER_ACTION_FAILED",
        note: expect.stringContaining("We use cookies on this site"),
      });
      expect((blocked as { note: string }).note).toContain(refOf(text, /^button Accept all$/u));
      const cleared = await press(text, /^button Accept all$/u);
      expect(await press(cleared, /^button Order now$/u)).toContain("ordered");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] presses a row whose link lies under its own words, as a person does",
    async () => {
      const text = await open("/flights");
      expect(await press(text, /^link From 509 dollars/u)).toContain("picked the 22:20");
      await expect(press(text, /^link From 647 dollars/u)).rejects.toMatchObject({
        code: "BROWSER_ACTION_FAILED",
        note: expect.stringContaining("Sold out a minute ago"),
      });
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] tells first what lies on top of the page, and does not say it typed when the page threw the words away",
    async () => {
      let text = await open("/signup");
      expect(text.split("\n")).toEqual([
        "[on top of the page]",
        "Sign in and save 10%",
        expect.stringMatching(/^\[e1 button "No thanks"\]$/u),
        "[the page under it]",
        expect.stringMatching(/^City \[e2 textbox "City" \(empty\)\] \[e3 button "Search"\]$/u),
      ]);
      const lost = await fill(text, /^textbox City$/u, "Kyoto").catch((error: unknown) => error);
      expect(lost).toMatchObject({
        code: "BROWSER_ACTION_FAILED",
        note: expect.stringContaining("Sign in and save 10%"),
      });
      expect((lost as { note: string }).note).toContain("e1");
      text = await press(text, /^button No thanks$/u);
      expect(text).not.toContain("[on top of the page]");
      expect(await fill(text, /^textbox City$/u, "Kyoto")).toContain("going to Kyoto");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] types key by key where a page only listens to keys, and says so when nothing is kept",
    async () => {
      const text = await open("/picky");
      expect(await fill(text, /^textbox Phone$/u, "0312345678")).toContain("calling 0312345678");
      await expect(fill(text, /^textbox Broken$/u, "Kyoto")).rejects.toMatchObject({
        code: "BROWSER_ACTION_FAILED",
        note: expect.stringContaining("the page did not keep these words"),
      });
    },
    CALL_MS,
  );

  it(
    "[I-261223-3jvh] presses Enter in the box the page put in place of the one it typed into",
    async () => {
      const submit = async (pattern: RegExp, text: string) =>
        act({ action: "type", ref: refOf(await open("/swapped"), pattern), text, submit: true });
      expect(await submit(/^textbox At once$/u, "sunflower")).toContain("searched sunflower");
      expect(await submit(/^textbox A moment later$/u, "sunflower")).toContain(
        "looked up sunflower",
      );
    },
    CALL_MS,
  );

  it(
    "[reverse] does not press Enter in another field the page jumped to",
    async () => {
      const text = await open("/swapped");
      await expect(
        act({
          action: "type",
          ref: refOf(text, /^textbox Jumps away$/u),
          text: "sunflower",
          submit: true,
        }),
      ).rejects.toMatchObject({ code: "BROWSER_REF_UNKNOWN" });
      expect(await act({ action: "read" })).toContain("nothing yet");
    },
    CALL_MS,
  );

  it(
    "[reverse] does not call the page itself or a bar at the bottom something on top",
    async () => {
      const text = await open("/app");
      expect(text).not.toContain("on top of the page");
      expect(text.indexOf("Inbox")).toBeLessThan(text.indexOf("Letters"));
      expect(text.indexOf("Letters")).toBeLessThan(text.indexOf("We use cookies"));
    },
    CALL_MS,
  );

  it(
    "[reverse] leaves out what is not shown and does not number a wrapper around something already numbered",
    async () => {
      const text = await open("/quiet");
      for (const unseen of ["folded away", "not displayed", "invisible"])
        expect(text).not.toContain(unseen);
      expect(text).toContain("but this shows");
      expect(text).toContain("Plain words stay plain");
      expect([...text.matchAll(/\[e\d+ ([a-z]+ "[^"]*")/gu)].map((match) => match[1])).toEqual([
        'button "More"',
        'textbox "Name"',
        'button "Only one"',
        'clickable "First pick"',
        'clickable "Second pick"',
      ]);
    },
    CALL_MS,
  );

  it(
    "presses again when something slid over the button at the last moment, and says so when it never got through",
    async () => {
      const text = await open("/arriving");
      expect(await press(text, /^button Order now$/u)).toContain("ordered 1");
      await expect(press(text, /^button Never free$/u)).rejects.toMatchObject({
        code: "BROWSER_ACTION_FAILED",
      });
      expect(await act({ action: "read" })).toContain("ordered 1");
    },
    CALL_MS,
  );

  it(
    "[reverse] does not press twice when the page itself holds the press back",
    async () => {
      const text = await open("/arriving");
      expect(await press(text, /^button Counts itself$/u)).toContain("held back 1");
    },
    CALL_MS,
  );
});
