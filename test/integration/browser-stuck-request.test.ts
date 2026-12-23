import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { UserComputerLiveMessage } from "@himawari-agent/runtime-sandbox/computers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  browserTools,
  CALL_MS,
  call,
  chromiumEnv,
  computer,
  installBrowserToolHarness,
  liveOnThisMachine,
  use,
} from "../fixtures/browser-tool-harness.ts";

installBrowserToolHarness();

const STUCK_URL = "http://stuck-site.invalid/";
const FINE_URL = "http://fine-site.invalid/";
const ANSWER_MS = 15_000;
const RUN_MS = 30 * 60_000;
const THREAD_ID = "thread-capability-invocation";

let pageServer: Server;
let stuckRequests = 0;

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (request.url?.startsWith(STUCK_URL)) {
      stuckRequests += 1;
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>fine</title><p>fine</p>");
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const address = pageServer.address();
  computer.pageProxy = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  pageServer.closeAllConnections();
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
}, CALL_MS);

async function until(check: () => boolean, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function watchThePublicBrowser() {
  const messages: UserComputerLiveMessage[] = [];
  const channel = liveOnThisMachine(() => ({
    PATH: process.env["PATH"] ?? "",
    HOME: computer.home,
    HTTP_PROXY: computer.pageProxy ?? "",
    HTTPS_PROXY: computer.pageProxy ?? "",
    ...chromiumEnv(),
  })).live({
    ownerId: "owner",
    profile: "public",
    session: createHash("sha256").update(THREAD_ID).digest("hex").slice(0, 32),
    maxWidth: 390,
    maxHeight: 844,
    quality: 50,
    controlLimitMs: 600_000,
    controlWarnMs: 60_000,
    maxFileBytes: 1_000_000,
  });
  channel.onMessage((message) => {
    messages.push(message);
    if (message["type"] === "frame") channel.send({ type: "ack" });
  });
  return { channel, messages };
}

describe("a browser step that never finishes", () => {
  it(
    "[I-261220-qou7] stops when the run is stopped, and the next step in the browser answers right away",
    async () => {
      const stopping = new AbortController();
      const stuck = use(
        {
          ...call("call:stuck-open", { action: "open", url: STUCK_URL }),
          executionDeadlineAt: new Date(Date.now() + RUN_MS).toISOString(),
        },
        undefined,
        stopping.signal,
      );
      const settled = stuck.then(
        () => "answered",
        () => "stopped",
      );
      await until(() => stuckRequests > 0, ANSWER_MS);
      const stopped = Date.now();
      stopping.abort();
      expect(await settled).toBe("stopped");
      expect(Date.now() - stopped).toBeLessThan(ANSWER_MS);
      const started = Date.now();
      const next = await use(call("call:after-stuck", { action: "open", url: FINE_URL }));
      expect(next.value).toMatchObject({ page: { title: "fine" } });
      expect(Date.now() - started).toBeLessThan(ANSWER_MS);
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] keeps someone watching connected through the stop, and shows them the next page",
    async () => {
      await use(call("call:first-page", { action: "open", url: FINE_URL }));
      const watching = watchThePublicBrowser();
      await until(
        () => watching.messages.some((message) => message["type"] === "ready"),
        ANSWER_MS,
      );
      const stopping = new AbortController();
      const before = stuckRequests;
      const stuck = use(
        {
          ...call("call:stuck-while-watched", { action: "open", url: STUCK_URL }),
          executionDeadlineAt: new Date(Date.now() + RUN_MS).toISOString(),
        },
        undefined,
        stopping.signal,
      ).catch(() => undefined);
      await until(() => stuckRequests > before, ANSWER_MS);
      stopping.abort();
      await stuck;
      const shown = watching.messages.length;
      await use(call("call:after-stop-while-watched", { action: "open", url: `${FINE_URL}again` }));
      await until(
        () =>
          watching.messages
            .slice(shown)
            .some(
              (message) => message["type"] === "frame" && String(message["url"]).endsWith("/again"),
            ),
        ANSWER_MS,
      );
      expect(watching.messages.filter((message) => message["type"] === "end")).toEqual([]);
      watching.channel.close();
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] says which site never answered when a page does not open in time",
    async () => {
      const failed = await use({
        ...call("call:stuck-until-deadline", { action: "open", url: `${STUCK_URL}slow` }),
        executionDeadlineAt: new Date(Date.now() + 12_000).toISOString(),
      }).catch((error: unknown) => error);
      expect(failed).toMatchObject({ code: "BROWSER_NAVIGATION_FAILED" });
      expect(String((failed as { detail?: unknown }).detail)).toMatch(
        /stuck-site\.invalid document no response from \d+ms/,
      );
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] gives up on a page that never answers after the configured page wait, not at the end of the run",
    async () => {
      const started = Date.now();
      const failed = await use(
        {
          ...call("call:stuck-page-wait", { action: "open", url: `${STUCK_URL}page-wait` }),
          executionDeadlineAt: new Date(Date.now() + RUN_MS).toISOString(),
        },
        browserTools({ navigationTimeoutMs: 3_000 }),
      ).catch((error: unknown) => error);
      expect(failed).toMatchObject({ code: "BROWSER_NAVIGATION_FAILED" });
      expect(String((failed as { detail?: unknown }).detail)).toMatch(/stuck-site\.invalid/);
      expect(Date.now() - started).toBeLessThan(ANSWER_MS);
    },
    CALL_MS,
  );
});
