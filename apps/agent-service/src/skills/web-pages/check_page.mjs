import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const browserHome = process.env.HIMAWARI_BROWSER_HOME ?? "/opt/himawari-browser";
const executablePath =
  process.env.HIMAWARI_BROWSER_EXECUTABLE ?? "/usr/local/bin/himawari-chromium";
const { chromium } = createRequire(path.join(browserHome, "package.json"))("playwright-core");

const SETTLE_MS = 600;
const VISITS = [
  {
    name: "phone",
    label: "手机上用手指点",
    context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    press: (page, x, y) => page.touchscreen.tap(x, y),
  },
  {
    name: "desktop",
    label: "电脑上用鼠标点",
    context: { viewport: { width: 1280, height: 800 } },
    press: (page, x, y) => page.mouse.click(x, y),
  },
];

function listenToSound() {
  const contexts = [];
  const media = new Set();
  const session = { type: "auto" };
  Object.defineProperty(navigator, "audioSession", { value: session, configurable: true });
  const RealContext = window.AudioContext;
  class HeardContext extends RealContext {
    constructor(...options) {
      super(...options);
      contexts.push(this);
    }
  }
  window.AudioContext = HeardContext;
  window.webkitAudioContext = HeardContext;
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function heardPlay() {
    media.add(this);
    return play.call(this);
  };
  window.__himawariSound = () => ({
    synthesizes: contexts.length > 0,
    used: contexts.length > 0 || media.size > 0,
    on:
      contexts.some((context) => context.state === "running") ||
      [...media].some((element) => !element.muted && element.played.length > 0),
    ignoresMuteSwitch: session.type === "playback",
  });
}

async function open(browser, visit, url, found) {
  const context = await browser.newContext({ ...visit.context, offline: true });
  await context.addInitScript(listenToSound);
  const page = await context.newPage();
  page.on("pageerror", (error) => found.add(`${visit.label}：脚本出错：${error.message}`));
  page.on("request", (request) => {
    const wanted = request.url();
    if (/^(data|blob|about):/u.test(wanted) || wanted.split(/[?#]/u)[0] === url) return;
    found.add(`引用了文件以外的东西，转发或断网时会缺：${wanted.slice(0, 200)}`);
  });
  await page.goto(url, { waitUntil: "load" });
  await page.waitForTimeout(SETTLE_MS);
  return { context, page };
}

function placesToPress(page) {
  return page.evaluate(() => {
    const centre = { x: innerWidth / 2, y: innerHeight / 2 };
    const buttons = [...document.querySelectorAll("button, [role=button], a, input[type=button]")]
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0)
      .map((box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }))
      .filter(({ x, y }) => x > 0 && y > 0 && x < innerWidth && y < innerHeight);
    return [centre, ...buttons];
  });
}

async function soundAfterOnePress(browser, visit, url, found, picture) {
  const first = await open(browser, visit, url, found);
  const places = await placesToPress(first.page);
  await first.page.screenshot({ path: picture });
  await first.context.close();
  let best = { synthesizes: false, used: false, on: false, ignoresMuteSwitch: false };
  for (const { x, y } of places) {
    const { context, page } = await open(browser, visit, url, found);
    await visit.press(page, x, y);
    await page
      .waitForFunction(() => window.__himawariSound().on, null, { timeout: SETTLE_MS })
      .catch(() => {});
    const heard = await page.evaluate(() => window.__himawariSound());
    await context.close();
    if (heard.on) return heard;
    if (heard.used) best = heard;
  }
  return best;
}

async function shownText(browser, url, javaScriptEnabled) {
  const context = await browser.newContext({ javaScriptEnabled, offline: true });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "load" });
  await page.waitForTimeout(javaScriptEnabled ? SETTLE_MS : 0);
  const shown = {
    text: (await page.locator("body").innerText()).trim(),
    draws: (await page.locator("canvas").count()) > 0,
    sendsToBrowser: await page.locator("#needs-browser").isVisible(),
  };
  await context.close();
  return shown;
}

async function noticeProblems(browser, url) {
  const [without, withScripts] = await Promise.all([
    shownText(browser, url, false),
    shownText(browser, url, true),
  ]);
  if (withScripts.sendsToBrowser)
    return ["脚本运行了，那句“请用浏览器打开”还留在画面上：脚本第一句就去掉 #needs-browser"];
  const needsScripts = withScripts.draws || withScripts.text !== without.text;
  if (needsScripts && !without.sendsToBrowser)
    return [
      '不运行脚本的地方（例如文件预览）只看到空白或残缺的页面：在 body 开头加一段 id="needs-browser" 的话，请人用浏览器打开',
    ];
  return [];
}

async function check(file) {
  const url = pathToFileURL(path.resolve(file)).href;
  const source = readFileSync(file, "utf8");
  const folder = mkdtempSync(path.join(tmpdir(), "page-check-"));
  const pictures = {};
  const found = new Set();
  const sound = {};
  const browser = await chromium.launch({
    executablePath,
    chromiumSandbox: false,
    args: ["--disable-dev-shm-usage", "--autoplay-policy=document-user-activation-required"],
  });
  try {
    for (const problem of await noticeProblems(browser, url)) found.add(problem);
    for (const visit of VISITS) {
      const picture = path.join(folder, `${visit.name}.png`);
      pictures[visit.name] = picture;
      const heard = await soundAfterOnePress(browser, visit, url, found, picture);
      sound[visit.name] = heard.on ? "on" : heard.used ? "blocked" : "none";
      if (heard.used && !heard.on)
        found.add(
          `${visit.label}第一下以后声音还没打开：在 pointerup、touchend、click 里也要开声音`,
        );
      if (visit.name === "phone" && heard.synthesizes && !heard.ignoresMuteSwitch)
        found.add(
          'iPhone 拨到静音时没有声音：开声音前先设 navigator.audioSession.type = "playback"',
        );
    }
  } finally {
    await browser.close();
  }
  if (/AudioContext|<audio|new Audio\b/u.test(source) && !Object.values(sound).includes("on"))
    found.add("文件里写了声音，但每个能点的地方各点一下都没有打开声音");
  return { page: file, sound, pictures, problems: [...found] };
}

const files = process.argv.slice(2);
if (files.length !== 1 || !/\.html?$/iu.test(files[0])) {
  console.error("用法：node check_page.mjs 文件名.html");
  process.exit(2);
}

const report = await check(files[0]);
console.log(JSON.stringify(report));
process.exitCode = report.problems.length > 0 ? 1 : 0;
