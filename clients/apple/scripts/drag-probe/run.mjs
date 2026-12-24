import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";

const [out] = process.argv.slice(2);
const here = new URL(".", import.meta.url).pathname;
const repo = `${here}../../../..`;
const chrome =
  process.env.PROBE_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const profile = mkdtempSync(`${tmpdir()}/drag-profile-`);
const probe = `${profile}-probe`;
execFileSync("swiftc", ["-swift-version", "5", "-o", probe, `${here}main.swift`], {
  stdio: "inherit",
});
console.log(execFileSync(chrome, ["--version"], { encoding: "utf8" }).trim());

const hidden = `${process.env.HOME}/Library/Application Support/himawari-drag-probe`;
rmSync(hidden, { recursive: true, force: true });
const folders = ["one", "two"].map((name) => {
  const folder = `${hidden}/${name}/chrome-extension`;
  mkdirSync(`${hidden}/${name}`, { recursive: true });
  cpSync(`${repo}/clients/chrome-extension`, folder, { recursive: true });
  writeFileSync(`${folder}/browser-page-scripts.mjs`, "export const nothing = null;\n");
  return folder;
});
const second = JSON.parse(readFileSync(`${folders[1]}/manifest.json`, "utf8"));
delete second.key;
writeFileSync(`${folders[1]}/manifest.json`, JSON.stringify(second));

const port = 9444;
const browser = spawn(
  chrome,
  [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-position=0,40",
    "--window-size=620,680",
    "about:blank",
  ],
  { stdio: "ignore" },
);
let target;
for (let tries = 0; tries < 60 && !target; tries += 1) {
  await wait(1000);
  const list = await fetch(`http://127.0.0.1:${port}/json/list`)
    .then((r) => r.json())
    .catch(() => []);
  target = list.find((entry) => entry.type === "page" && entry.url === "about:blank");
  if (!target) console.log("TARGETS", JSON.stringify(list.map(({ type, url }) => [type, url])));
}
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => socket.addEventListener("open", resolve));
let id = 0;
const waiting = new Map();
socket.addEventListener("message", ({ data }) => {
  const message = JSON.parse(data);
  waiting.get(message.id)?.(message);
});
const call = (method, params = {}) =>
  new Promise((resolve) => {
    id += 1;
    waiting.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
await call("Page.navigate", { url: "chrome://extensions/" });
await wait(3000);
const evaluate = async (expression) => {
  const { result } = await call("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  return result.exceptionDetails
    ? `ERROR ${JSON.stringify(result.exceptionDetails.exception?.description)}`
    : result.result.value;
};
const picture = async (name) => {
  const { result } = await call("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${out}/${name}-page.png`, Buffer.from(result.data, "base64"));
  try {
    execFileSync("screencapture", ["-x", `${out}/${name}-screen.png`]);
  } catch (error) {
    console.log("SCREENCAPTURE_FAILED", error.message);
  }
};
const installed = () =>
  evaluate(
    "chrome.developerPrivate.getExtensionsInfo({ includeDisabled: true }).then((all) => all.map((one) => [one.name, one.location, one.state, one.path].join(' | ')))",
  );
const page = await evaluate(
  "({ x: screenX, y: screenY + outerHeight - innerHeight, w: innerWidth, h: innerHeight })",
);
console.log("PAGE", JSON.stringify(page));

const shown = spawn(probe, ["show", ...folders], { stdio: ["ignore", "pipe", "inherit"] });
let said = "";
shown.stdout.on("data", (chunk) => {
  said += chunk;
  process.stdout.write(`  probe: ${chunk}`);
});
await wait(3000);
const chip = (name) => said.match(new RegExp(`CHIP ${name} (\\d+) (\\d+)`)).slice(1);
const drop = [Math.round(page.x + page.w / 2), Math.round(page.y + page.h / 2)].map(String);
const pull = async (name, label) => {
  await call("Page.bringToFront");
  await wait(500);
  execFileSync(probe, ["drag", ...chip(name), ...drop], { stdio: "inherit" });
  await wait(3000);
  await picture(label);
  const list = await installed();
  console.log(`RESULT ${label}`, JSON.stringify(list));
  return list.length;
};
await picture("0-before");
const flipDeveloperMode = async () => {
  await evaluate(
    "document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode').click()",
  );
  await wait(1000);
};
const before = (await installed()).length;
await flipDeveloperMode();
const appKit = await pull("appkit", "1-appkit");
const swiftUI = await pull("swiftui", "2-swiftui");
await flipDeveloperMode();
const withoutSwitch = await pull("appkit", "3-developer-mode-off");
console.log("VERDICT", JSON.stringify({ before, appKit, swiftUI, withoutSwitch }));
shown.kill();
browser.kill();
rmSync(hidden, { recursive: true, force: true });
process.exit(swiftUI > before ? 0 : 1);
