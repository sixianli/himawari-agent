import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { Server as SocketServer } from "node:net";
import path from "node:path";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserAt } from "../../scripts/operations/browser-walk/browser-at.mjs";
import {
  CALL_MS,
  ComputerOnThisMachine,
  freePort,
  PROGRAM,
} from "../fixtures/browser-tool-harness.ts";
import { browserEnvironment, serveThisComputer } from "../fixtures/computers-socket.ts";

const OPERATIONS = path.resolve(import.meta.dirname, "../../scripts/operations");
const SITE = "http://errands.invalid";
const OWNER = "ops-probe-a";
const WALK_MS = 180_000;

let directory = "";
let computer: ComputerOnThisMachine;
let pages: Server;
let computers: SocketServer;
let formIsBroken = false;
let fileIsBroken = false;
let sliderIsBroken = false;
let articleIsRefused = false;
const stopped: string[] = [];

const FORM = `<title>form</title><form action="/sent" method="post"><input name="who" aria-label="Your name">
  <select aria-label="Meal" name="meal"><option>Rice</option><option>Noodles</option></select><button>Send</button></form>`;
const PAGES: Readonly<Record<string, string>> = {
  "/": `<title>search</title><form action="/results"><input name="q" aria-label="Search"></form>`,
  "/results": `<title>results</title><p>results for sunflower</p><a href="/sunflower">Sunflower facts</a>`,
  "/sunflower": "<title>sunflower</title><p>it turns to the sun</p>",
  "/form": FORM,
  "/tab": `<title>tab</title><a href="/opened" target="_blank">Open it</a>`,
  "/opened": "<title>opened</title><p>a new tab</p>",
  "/login": `<title>login</title><p>Enter someone for the username and opensesame! for the password.</p><form action="/session" method="post"><input name="name" aria-label="Username"><input name="word" type="password" aria-label="Password"><button>Login</button></form>`,
  "/ask": `<title>ask</title><p id="out">asked nothing</p><button onclick="document.querySelector('#out').textContent = confirm('Sure?') ? 'said yes' : 'said no'">Ask me</button>`,
  "/upload": `<title>upload</title><form action="/taken" method="post" enctype="multipart/form-data"><input type="file" name="paper" aria-label="Paper"><button>Hand it in</button></form>`,
  "/train": `<title>train</title><form action="/times"><input name="from"><input name="to"><button>Go</button></form>`,
  "/slider": `<meta name="viewport" content="width=device-width"><title>slider</title><style>#rail{position:relative;width:360px;height:12px;background:#ccc}#knob{position:absolute;width:20px;height:20px;top:-4px;background:#555;cursor:pointer}</style>
  <input id="price" aria-label="Price" readonly value="$0"><div id="rail"><span id="knob" tabindex="0"></span></div>
  <script>const knob = document.querySelector("#knob"); let from = null;
  knob.addEventListener("mousedown", (event) => { if (!sliderIsBroken) from = event.clientX; });
  document.addEventListener("mousemove", (event) => { if (from === null) return; const moved = Math.max(0, Math.min(340, event.clientX - from)); knob.style.left = moved + "px"; document.querySelector("#price").value = "$" + Math.round(moved); });
  document.addEventListener("mouseup", () => { from = null; });</script>`,
  "/tick": `<meta name="viewport" content="width=device-width"><title>tick</title><p><input type="checkbox"> first</p><p><input type="checkbox"> second</p>`,
  "/article": `<meta name="viewport" content="width=device-width"><title>article</title>${Array.from({ length: 200 }, (_, line) => `<p>line ${line}</p>`).join("")}`,
  "/long": `<meta name="viewport" content="width=device-width"><title>long</title><p style="height:2000px">start</p><script>addEventListener("scroll", () => { document.body.insertAdjacentHTML("beforeend", "<p>more</p>"); }, { once: true });</script>`,
  "/plain": "<title>plain</title><p>plain words</p>",
};

function html(response: ServerResponse, body: string) {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html>${body}`);
}

beforeAll(async () => {
  directory = await mkdtemp(path.join(testTemporaryRoot(), "browser-errands-"));
  computer = new ComputerOnThisMachine(path.join(directory, "home"), await freePort());
  pages = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    const { pathname, searchParams } = new URL(request.url ?? "/", SITE);
    if (pathname === "/stuck") return;
    if (pathname === "/paper.pdf") {
      response.writeHead(200, { "content-type": "application/pdf" });
      response.end(fileIsBroken ? "<p>not here</p>" : "%PDF-1.4\n%%EOF\n");
      return;
    }
    const parts: Buffer[] = [];
    request.on("data", (chunk: Buffer) => parts.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(parts).toString("utf8");
      const sent = new URLSearchParams(body);
      if (pathname === "/times")
        return html(
          response,
          `<title>times</title><p>${searchParams.get("from")} to ${searchParams.get("to")}, 14,370 yen</p>`,
        );
      if (pathname === "/taken")
        return html(
          response,
          `<title>taken</title><p>${/filename="([^"]+)"/u.exec(body)?.[1]} says ${/sunflowers/u.exec(body)?.[0]}</p>`,
        );
      if (pathname === "/sent")
        return html(
          response,
          formIsBroken
            ? FORM
            : `<title>sent</title><p>thanks ${sent.get("who")}, ${sent.get("meal")}</p>`,
        );
      if (pathname === "/session")
        return html(
          response,
          sent.get("name") === "someone" && sent.get("word") === "opensesame!"
            ? `<title>in</title><script>history.replaceState(null, "", "/inside")</script><p>signed in</p>`
            : "<title>out</title><p>wrong</p>",
        );
      if (pathname === "/article" && articleIsRefused)
        return html(response, "<title>refused</title><p>too many requests</p>");
      if (pathname === "/slider")
        return html(
          response,
          `<script>const sliderIsBroken = ${sliderIsBroken};</script>${PAGES[pathname]}`,
        );
      return html(response, PAGES[pathname] ?? "<title>other</title>");
    });
  });
  await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
  const address = pages.address();
  computer.pageProxy = `http://job:secret@127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  computers = await serveThisComputer(computer, path.join(directory, "computers.sock"));
}, CALL_MS);

afterAll(async () => {
  await computer?.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
  await new Promise<void>((resolve) => (computers ? computers.close(() => resolve()) : resolve()));
  pages?.closeAllConnections();
  await new Promise<void>((resolve) => (pages ? pages.close(() => resolve()) : resolve()));
  if (directory) await rm(directory, { recursive: true, force: true });
}, CALL_MS);

const BROWSER = {
  maxOutputBytes: 8_388_608,
  maxTextChars: 20_000,
  stepImageQuality: 30,
  navigationTimeoutMs: 15_000,
  actionTimeoutMs: 5_000,
  settleMs: 200,
  slowAfterMs: 8_000,
  reopenAfterMs: 20_000,
  giveUpAfterMs: 30_000,
};

const SITES = {
  search: { url: `${SITE}/`, box: "Search", words: "sunflower", result: "link Sunflower facts" },
  form: {
    url: `${SITE}/form`,
    fields: [
      ["Your name", "Himawari"],
      ["Meal", "Noodles"],
    ],
    send: "button Send",
    sent: { url: "/sent$", text: "thanks Himawari, Noodles" },
  },
  tab: { url: `${SITE}/tab`, link: "link Open it", opened: { url: "/opened$" } },
  popUp: { url: `${SITE}/ask`, button: "button Ask me", answered: { text: "said yes" } },
  file: { url: `${SITE}/paper.pdf` },
  upload: {
    url: `${SITE}/upload`,
    name: "向日葵.txt",
    words: "sunflowers",
    choose: "^file Paper",
    send: "button Hand it in",
    sent: { url: "/taken$", text: "向日葵\\.txt says sunflowers" },
  },
  train: {
    url: `${SITE}/train`,
    fields: [
      ["^textbox from$", "新宿"],
      ["^textbox to$", "京都"],
    ],
    found: { url: "/times", text: "新宿 to 京都, 14,370 yen" },
  },
  signIn: {
    url: `${SITE}/login`,
    account: "Username",
    shown: "Enter (?<name>\\S+) for the username and (?<word>\\S+) for the password",
    done: { url: "/inside$", text: "signed in" },
  },
  slider: {
    url: `${SITE}/slider`,
    handle: "^clickable $",
    value: 'value "\\$(\\d+)',
    across: 0.3,
    least: 100,
  },
  tick: {
    url: `${SITE}/tick`,
    box: "^checkbox",
    ticked: "\\(checked\\)\\] first[\\s\\S]*\\(unchecked\\)\\] second",
  },
  article: { url: `${SITE}/article`, text: "line 10" },
  long: { url: `${SITE}/long` },
  stuck: { url: `${SITE}/stuck` },
  plain: { url: `${SITE}/plain`, text: "plain words" },
};

async function mainOnTheHost(): Promise<string> {
  const mirror = await mkdtemp(path.join(directory, "main-"));
  const operations = path.join(mirror, "scripts/operations");
  await mkdir(operations, { recursive: true });
  for (const part of ["browser-errands.mjs", "browser-walk"])
    await cp(path.join(OPERATIONS, part), path.join(operations, part), { recursive: true });
  await writeFile(path.join(operations, "browser-errand-sites.json"), JSON.stringify(SITES));
  for (const step of [
    ["init", "--quiet", "--initial-branch=main"],
    ["add", "."],
    ["commit", "--quiet", "-m", "main"],
  ])
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", mirror, ...step]);
  return mirror;
}

async function walk(
  browser: Record<string, unknown> = BROWSER,
): Promise<{ readonly status: number | null; readonly output: string }> {
  const label = `label=io.himawari.computer=${createHash("sha256").update(`himawari-computer:${OWNER}`).digest("hex").slice(0, 24)}-browser`;
  const docker = path.join(directory, "docker");
  const log = path.join(directory, "docker.log");
  await writeFile(
    docker,
    `#!/bin/bash\necho "$*" >> '${log}'\nif [ "$1" = ps ]; then [ "$4" = '${label}' ] && echo mine; exit 0; fi\n[ "$1 $4" = "stop mine" ] && exec '${process.execPath}' '${PROGRAM}' stop\nexit 1\n`,
  );
  await chmod(docker, 0o755);
  const config = path.join(directory, "config.json");
  await writeFile(config, JSON.stringify({ runPolicy: { browser } }));
  const sealKey = path.join(directory, "seal.pub.pem");
  await writeFile(sealKey, "unused by this action");
  const mirror = await mainOnTheHost();
  return new Promise((resolve) => {
    const child = spawn("bash", [path.join(OPERATIONS, "production-ops.sh"), "browser-errands"], {
      env: {
        ...browserEnvironment(computer),
        HIMAWARI_OPS_NODE: process.execPath,
        HIMAWARI_OPS_PUBLIC_KEY: sealKey,
        HIMAWARI_OPS_CONFIG: config,
        HIMAWARI_OPS_MIRROR: mirror,
        HIMAWARI_OPS_DOCKER: docker,
        HIMAWARI_OPS_COMPUTERS_SOCKET: path.join(directory, "computers.sock"),
      },
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        output += String(chunk);
      });
    child.once("close", (status) => {
      void readFile(log, "utf8")
        .catch(() => "")
        .then((text) => {
          stopped.push(...text.split("\n").filter((line) => line.startsWith("stop")));
          resolve({ status, output });
        });
    });
  });
}

describe("the browser errands an operator walks in production", () => {
  it(
    "[I-261220-qou7] walks every errand through the real browser and prints a picture of each",
    async () => {
      const { status, output } = await walk();
      const verdicts = output.split("\n").filter((line) => /^OPS_ERRAND /u.test(line));
      expect(
        verdicts.filter((line) => !/^OPS_ERRAND \S+ PASS /u.test(line)),
        output,
      ).toEqual([]);
      expect(verdicts.map((line) => line.split(" ")[1])).toEqual([
        "search_and_open_a_result",
        "fill_in_and_send_a_form",
        "open_a_link_in_a_new_tab",
        "answer_a_question_the_page_pops_up",
        "bring_back_a_pdf",
        "hand_a_file_to_a_page",
        "look_up_a_train",
        "sign_in_by_taking_over",
        "drag_a_small_slider_by_hand",
        "tick_a_small_box_by_hand",
        "push_a_long_article_up_by_hand",
        "push_a_long_page_up_by_hand",
        "swipe_back_from_the_left_edge_by_hand",
        "stop_a_stuck_page_then_open_another",
        "picture_comes_back_after_the_app_was_away",
        "use_it_again_after_the_computer_went_to_sleep",
      ]);
      const felt = output
        .split("\n")
        .filter((line) => line.startsWith("OPS_ERRAND_FEEL "))
        .flatMap((line) => JSON.parse(line.slice(line.indexOf("["))));
      expect(felt.map(({ what }) => what).sort()).toEqual([
        "drag",
        ...Array.from({ length: 6 }, () => "scroll"),
        "tap",
        "type",
      ]);
      const [dragged] = felt.filter(({ what }) => what === "drag");
      expect(dragged.pictures).toBeGreaterThan(1);
      expect(dragged.firstMs).toBeGreaterThan(0);
      expect(dragged.firstMs).toBeLessThan(5_000);
      expect(output).toContain("OPS_ERRANDS_RESULT failed=0");
      expect(status).toBe(0);
      expect(stopped).toEqual(["stop --time 10 mine"]);
      const pictures = new Set(
        output
          .split("\n")
          .filter((line) => line.startsWith("OPS_ERRAND_PICTURE "))
          .map((line) => line.split(" ")[1]),
      );
      expect(pictures.size).toBe(verdicts.length);
    },
    WALK_MS,
  );

  it(
    "[I-261220-qou7] fails the errands whose site did not take the form, gave the wrong file or did not follow the finger",
    async () => {
      formIsBroken = true;
      fileIsBroken = true;
      sliderIsBroken = true;
      articleIsRefused = true;
      const { status, output } = await walk();
      formIsBroken = false;
      fileIsBroken = false;
      sliderIsBroken = false;
      articleIsRefused = false;
      expect(output).toMatch(/OPS_ERRAND bring_back_a_pdf FAIL .*paper\.pdf is not a PDF/u);
      expect(output).toMatch(/OPS_ERRAND fill_in_and_send_a_form FAIL .*expected|does not say/u);
      expect(output).toMatch(/OPS_ERRAND drag_a_small_slider_by_hand FAIL .*moved 0/u);
      expect(output).toMatch(/OPS_ERRAND_FEEL drag_a_small_slider_by_hand \[/u);
      expect(output).toMatch(/OPS_ERRAND_PICTURE drag_a_small_slider_by_hand \S{100}/u);
      expect(output).toMatch(
        /OPS_ERRAND push_a_long_article_up_by_hand FAIL .*does not say line 10/u,
      );
      expect(output).toContain("OPS_ERRANDS_RESULT failed=4");
      expect(status).toBe(1);
    },
    WALK_MS,
  );

  it(
    "[I-261226-cu2q] keeps Chromium's own warning about a leaked password from covering the page",
    async () => {
      const { step } = browserAt({
        socketPath: path.join(directory, "computers.sock"),
        ownerId: OWNER,
        browser: BROWSER,
        session: "a".repeat(32),
      });
      await step({ action: "open", url: SITES.plain.url });
      const profile = path.join(directory, "home/.himawari/browser/profile/Default/Preferences");
      const { plugins, profile: person } = JSON.parse(await readFile(profile, "utf8"));
      expect(person.password_manager_leak_detection).toBe(false);
      expect(plugins.always_open_pdf_externally).toBe(true);
    },
    WALK_MS,
  );

  it("refuses to walk with limits the running service was not given", async () => {
    const { actionTimeoutMs: _missing, ...browser } = BROWSER;
    const { status, output } = await walk(browser);
    expect(output).toContain(
      "OPS_REFUSED BROWSER_ERRANDS_CONFIG_INVALID: runPolicy.browser lacks actionTimeoutMs",
    );
    expect(output).not.toContain("OPS_ERRAND ");
    expect(status).toBe(70);
  });
});
