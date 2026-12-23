import { createServer, type Server } from "node:https";
import type * as net from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openNetworkEgress } from "../../packages/runtime-sandbox/src/network-egress.ts";
import {
  CALL_MS,
  call,
  computer,
  installBrowserToolHarness,
  use,
} from "../fixtures/browser-tool-harness.ts";
import { siteCertificate } from "../fixtures/sign-in-site.ts";

const internet = vi.hoisted(() => ({ address: "8.8.8.8", port: 0 }));

vi.mock("node:dns/promises", async (original) => ({
  ...(await original<typeof import("node:dns/promises")>()),
  lookup: async () => [{ address: internet.address, family: 4 }],
}));
vi.mock("node:net", async (original) => {
  const real = await original<typeof net>();
  const connect = (options: net.TcpNetConnectOpts, connected?: () => void) =>
    real.connect(
      options.host === internet.address
        ? { ...options, host: "127.0.0.1", port: internet.port }
        : options,
      connected,
    );
  return { ...real, connect };
});

installBrowserToolHarness();

const SITES_ONE_PAGE_TALKS_TO = 100;
const HEAVY = "heavy.himawari.test";
const NEXT = "next.himawari.test";
const PIXEL = Buffer.from("R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==", "base64");

let sites: Server;
let egress: Awaited<ReturnType<typeof openNetworkEgress>>;
let keptOpen = 0;

beforeAll(async () => {
  const { key, cert, spki } = await siteCertificate(HEAVY);
  sites = createServer({ key, cert, keepAliveTimeout: 0 }, (request, response) => {
    if (request.url === "/pixel.gif")
      return void response.writeHead(200, { "content-type": "image/gif" }).end(PIXEL);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (request.headers.host === NEXT) return void response.end("<title>next</title><p>next site");
    const images = Array.from(
      { length: SITES_ONE_PAGE_TALKS_TO },
      (_, index) => `<img src="https://s${index}.himawari.test/pixel.gif">`,
    );
    response.end(`<title>heavy</title><p>heavy site${images.join("")}`);
  });
  sites.on("connection", (socket) => {
    keptOpen += 1;
    socket.on("close", () => {
      keptOpen -= 1;
    });
  });
  await new Promise<void>((resolve) => sites.listen(0, "127.0.0.1", resolve));
  internet.port = (sites.address() as net.AddressInfo).port;
  egress = await openNetworkEgress(
    () => true,
    async () => {},
  );
  computer.pageProxy = egress.parentProxy.http;
  computer.trustedSpki = spki;
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  computer.trustedSpki = null;
  await egress.close();
  sites.closeAllConnections();
  await new Promise<void>((resolve) => sites.close(() => resolve()));
}, CALL_MS);

describe("a browser that keeps many connections open, as Chromium does after a few busy sites", () => {
  it(
    "[I-261220-qou7] still opens the next site",
    async () => {
      const heavy = await use(call("call:heavy", { action: "open", url: `https://${HEAVY}/` }));
      expect(heavy.value).toMatchObject({ page: { title: "heavy" } });
      const next = await use(call("call:next", { action: "open", url: `https://${NEXT}/` }));
      expect(next.value).toMatchObject({ page: { title: "next" } });
      expect(keptOpen).toBeGreaterThan(SITES_ONE_PAGE_TALKS_TO);
    },
    CALL_MS,
  );
});
