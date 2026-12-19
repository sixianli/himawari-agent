import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CALL_MS,
  call,
  computer,
  installBrowserToolHarness,
  use,
} from "../fixtures/browser-tool-harness.ts";

installBrowserToolHarness();

const STUCK_URL = "http://stuck-site.invalid/";
const FINE_URL = "http://fine-site.invalid/";
const ANSWER_MS = 15_000;
const RUN_MS = 30 * 60_000;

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
});
