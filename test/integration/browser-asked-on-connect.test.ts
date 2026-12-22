import { createServer, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CALL_MS,
  call,
  computer,
  installBrowserToolHarness,
  use,
} from "../fixtures/browser-tool-harness.ts";
import {
  type SiteThatAsksOnConnect,
  startSiteThatAsksOnConnect,
} from "../fixtures/site-that-asks-on-connect.ts";

installBrowserToolHarness();

const HOST = "asks-on-connect.himawari.test";
const PASSWORD = `Basic ${Buffer.from("job:opensesame").toString("base64")}`;

let site: SiteThatAsksOnConnect;
let egress: Server;
const passwords: (string | undefined)[] = [];
const sockets = new Set<Socket>();

beforeAll(async () => {
  site = await startSiteThatAsksOnConnect(
    HOST,
    "<!doctype html><title>asked on connect</title><p>what the site says</p>",
  );
  egress = createServer((_request, response) => response.writeHead(403).end());
  egress.on("connection", (socket) => sockets.add(socket));
  egress.on("connect", (request, client, head) => {
    client.on("error", () => client.destroy());
    if (request.url !== `${HOST}:443`) {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    passwords.push(request.headers["proxy-authorization"]);
    if (request.headers["proxy-authorization"] !== PASSWORD) {
      client.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="egress"\r\nConnection: close\r\n\r\n',
      );
      return;
    }
    const onward = connect(site.port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      onward.write(head);
      onward.pipe(client);
      client.pipe(onward);
    });
    onward.on("error", () => client.destroy());
  });
  await new Promise<void>((resolve) => egress.listen(0, "127.0.0.1", resolve));
  const address = egress.address();
  computer.pageProxy = `http://job:opensesame@127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  computer.trustedSpki = site.trustedSpki;
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  computer.trustedSpki = null;
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => egress.close(() => resolve()));
  await site.close();
}, CALL_MS);

describe("a site that asks the browser for details while connecting, as Google does", () => {
  it(
    "[I-261220-qou7] opens through the egress that wants a password",
    async () => {
      const opened = await use(call("call:asked", { action: "open", url: `${site.origin}/` }));
      expect(opened.value).toMatchObject({ page: { title: "asked on connect" } });
      expect(JSON.stringify(opened.value)).toContain("what the site says");
      expect(site.asked()).toBeGreaterThan(0);
      expect(site.answered()).toContain("/");
      expect(new Set(passwords)).toEqual(new Set([PASSWORD]));
    },
    CALL_MS,
  );
});
