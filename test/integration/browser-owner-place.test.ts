import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  browserTools,
  CALL_MS,
  call,
  chromiumExecutable,
  computer,
  home,
  installBrowserToolHarness,
  pending,
  refOf,
  respond,
  Stopped,
  use,
} from "../fixtures/browser-tool-harness.ts";

const LAUNCHES = "launches.txt";
const SITE = "http://owner-place.invalid";
const MOMENT = "2026-12-21T23:30:00Z";
const REPORT = `[
  "language " + navigator.language,
  "zone " + Intl.DateTimeFormat().resolvedOptions().timeZone,
  "day " + new Date("${MOMENT}").getDate(),
  "written " + new Date("${MOMENT}").toLocaleDateString(undefined, { month: "long" }),
]`;
const TOKYO = ["language ja", "zone Asia/Tokyo", "day 22", "written 12月"];
const PARIS = ["language ja", "zone Europe/Paris", "day 22", "written 12月"];

let pageServer: Server;
let timeZone = "Asia/Tokyo";

installBrowserToolHarness();

function page(asked: string | undefined, cookie: string | undefined): string {
  return `<!doctype html><title>place</title>
  <p>header ${asked}</p><p>cookie ${cookie ?? "none"}</p>
  <div id="page"></div><div id="worker"></div>
  <a href="/tab" target="_blank">Open another tab</a>
  <script>
    const show = (id, lines) => {
      document.querySelector(id).innerHTML = lines.map((line) => "<p>" + id.slice(1) + " " + line + "</p>").join("");
    };
    show("#page", ${REPORT});
    new Worker("/worker.js").onmessage = ({ data }) => show("#worker", data);
  </script>`;
}

beforeAll(async () => {
  const launcher = path.join(home, "chromium-that-counts.sh");
  const launches = path.join(home, LAUNCHES);
  writeFileSync(launches, "");
  writeFileSync(
    launcher,
    `#!/bin/sh\n[ "$1" = --version ] || echo launched >> '${launches}'\nexec '${chromiumExecutable()}' "$@"\n`,
  );
  chmodSync(launcher, 0o755);
  vi.stubEnv("HIMAWARI_CHROMIUM_PATH", launcher);
  pageServer = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    if (request.url?.endsWith("/worker.js")) {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(`postMessage(${REPORT})`);
      return;
    }
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "set-cookie": "member=andy; Max-Age=3600; Path=/",
    });
    response.end(page(request.headers["accept-language"], request.headers.cookie));
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const address = pageServer.address();
  computer.pageProxy = `http://job:secret@127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, CALL_MS);

afterAll(async () => {
  vi.unstubAllEnvs();
  computer.pageProxy = null;
  pageServer.closeAllConnections();
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
}, CALL_MS);

const local = () =>
  browserTools({ readLocale: async () => "ja", timeZone: { current: () => timeZone } });

const act = async (id: string, args: Record<string, unknown>, tools = local()) => {
  const step = call(id, { ...args, browser: "owner" });
  const first = await use(step, tools).catch((error: unknown) => {
    if (error instanceof Stopped) return undefined;
    throw error;
  });
  if (first) return linesOf(first.value);
  await respond(await pending(), "approved");
  return linesOf((await use(step, tools)).value);
};

const linesOf = (value: unknown): readonly string[] => (value as { text: string }).text.split("\n");

const launched = (): number =>
  readFileSync(path.join(home, LAUNCHES), "utf8").split("\n").filter(Boolean).length;

const shown = (lines: readonly string[]): readonly string[] =>
  lines.flatMap((line) => [`page ${line}`, `worker ${line}`]);

describe("the cloud browser is set up like the owner's own phone", () => {
  it(
    "[I-261220-qou7] pages see the owner's language and time zone, also in a worker and in a new tab, after one start",
    async () => {
      const tools = local();
      await tools.signedInSites();
      const opened = await act("open", { action: "open", url: `${SITE}/place` }, tools);
      expect(opened).toEqual(expect.arrayContaining([...shown(TOKYO)]));
      expect(opened.find((line) => line.startsWith("header "))).toMatch(/^header ja\b/u);
      const link = refOf(opened.join("\n"), /^link Open another tab$/u);
      const tab = await act("tab", { action: "click", ref: link }, tools);
      expect(tab).toEqual(expect.arrayContaining([...shown(TOKYO)]));
      expect(launched()).toBe(1);
    },
    CALL_MS,
  );

  it(
    "after the owner travels the next page opened uses the new time zone, and the sign-ins stay",
    async () => {
      timeZone = "Europe/Paris";
      const opened = await act("abroad", { action: "open", url: `${SITE}/place` });
      expect(opened).toEqual(expect.arrayContaining([...shown(PARIS), "cookie member=andy"]));
      expect(launched()).toBe(2);
    },
    CALL_MS,
  );

  it(
    "[reverse] a time zone that changes in the middle of the work does not lose the open page",
    async () => {
      timeZone = "Asia/Tokyo";
      const read = await act("read", { action: "read" });
      expect(read).toEqual(expect.arrayContaining([...shown(PARIS)]));
      expect(launched()).toBe(2);
    },
    CALL_MS,
  );
});
