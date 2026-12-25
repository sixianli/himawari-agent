import { createServer, request } from "node:http";
import type * as net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NETWORK_EGRESS_CLIENT_LIMIT, openNetworkEgress } from "../src/network-egress.ts";
import { isPublicEgressAddress } from "../src/public-egress-address.ts";

const { lookup, dial } = vi.hoisted(() => ({ lookup: vi.fn(), dial: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:net", async (original) => ({
  ...(await original<typeof import("node:net")>()),
  connect: dial,
}));
afterEach(() => {
  vi.clearAllMocks();
});

function get(
  proxy: Awaited<ReturnType<typeof openNetworkEgress>>,
  url = "http://example.com/test",
  auth = true,
) {
  const endpoint = new URL(proxy.parentProxy.http);
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      {
        host: endpoint.hostname,
        port: endpoint.port,
        path: url,
        headers: auth
          ? {
              "Proxy-Authorization": `Basic ${Buffer.from(`${endpoint.username}:${endpoint.password}`).toString("base64")}`,
            }
          : {},
      },
      (res) => {
        let body = "";
        res.on("data", (data) => {
          body += data;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("per-job public network egress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.31.1.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.100.100.200",
    "0.0.0.0",
    "224.0.0.1",
    "192.0.2.1",
    "198.18.0.1",
    "::1",
    "::ffff:8.8.8.8",
    "::ffff:127.0.0.1",
    "64:ff9b::a00:1",
    "fe80::1",
    "fc00::1",
    "2002:7f00:1::",
    "2001:db8::1",
    "3fff::1",
    "invalid",
  ])("rejects non-public address %s", (address) => {
    expect(isPublicEgressAddress(address)).toBe(false);
  });
  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2001:4860:4860::8888"])(
    "accepts public unicast %s",
    (address) => {
      expect(isPublicEgressAddress(address)).toBe(true);
    },
  );
  it("rejects wrong credentials and unapproved ports without DNS", async () => {
    const proxy = await openNetworkEgress(["example.com:80"], async () => {});
    try {
      expect((await get(proxy, undefined, false)).status).toBe(407);
      expect((await get(proxy, "http://example.com:81/")).status).toBe(403);
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      await proxy.close();
    }
  });
  it("challenges unauthenticated HTTP and CONNECT requests with a Basic proxy scheme", async () => {
    const real = await vi.importActual<typeof import("node:net")>("node:net");
    const proxy = await openNetworkEgress(["example.com:443"], async () => {});
    const endpoint = new URL(proxy.parentProxy.http);
    try {
      const challenge = await new Promise<string | undefined>((resolve, reject) => {
        request(
          { host: endpoint.hostname, port: endpoint.port, path: "http://example.com/" },
          (res) => {
            res.resume();
            resolve(res.headers["proxy-authenticate"]);
          },
        )
          .on("error", reject)
          .end();
      });
      expect(challenge).toBe('Basic realm="himawari-egress"');
      const tunnel = await new Promise<string>((resolve, reject) => {
        const client = real.connect(Number(endpoint.port), endpoint.hostname);
        let response = "";
        client.on("data", (data) => {
          response += data;
        });
        client.on("close", () => resolve(response));
        client.on("error", reject);
        client.write("CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n");
      });
      expect(tunnel).toMatch(/^HTTP\/1\.1 407 /);
      expect(tunnel).toContain('\r\nProxy-Authenticate: Basic realm="himawari-egress"\r\n');
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      await proxy.close();
    }
  });
  it("listens on a configured address with a caller-provided token", async () => {
    const token = "a".repeat(64);
    const probe = await openNetworkEgress(["example.com:80"], async () => {});
    const port = Number(new URL(probe.parentProxy.http).port);
    await probe.close();
    const proxy = await openNetworkEgress(["example.com:80"], async () => {}, {
      host: "127.0.0.1",
      port,
      token,
    });
    try {
      expect(proxy.parentProxy.http).toBe(`http://job:${token}@127.0.0.1:${port}`);
      expect((await get(proxy, "http://example.com:81/")).status).toBe(403);
      const wrong = { parentProxy: { http: `http://job:${"b".repeat(64)}@127.0.0.1:${port}` } };
      expect((await get(wrong as typeof proxy, "http://example.com/")).status).toBe(407);
    } finally {
      await proxy.close();
    }
    await expect(
      openNetworkEgress(["example.com:80"], async () => {}, {
        host: "127.0.0.1",
        port,
        token: "short",
      }),
    ).rejects.toThrow("EGRESS_TOKEN_INVALID");
  });
  it("rejects mixed public/private answers before connecting", async () => {
    lookup.mockResolvedValue([
      { address: "8.8.8.8", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]);
    const proxy = await openNetworkEgress(["example.com:80"], async () => {});
    try {
      expect((await get(proxy)).status).toBe(403);
      expect(dial).not.toHaveBeenCalled();
    } finally {
      await proxy.close();
    }
  });
  it.each([
    ["10.0.0.5", 4],
    ["192.168.1.20", 4],
    ["127.0.0.1", 4],
    ["169.254.169.254", 4],
    ["fd00::1", 6],
  ])(
    "refuses an allowed domain that resolves only to the private address %s",
    async (address, family) => {
      lookup.mockResolvedValue([{ address, family }]);
      const proxy = await openNetworkEgress(["example.com:80"], async () => {});
      try {
        expect((await get(proxy)).status).toBe(403);
        expect(dial).not.toHaveBeenCalled();
        expect(proxy.observation()).toMatchObject({ deniedAddresses: 1 });
      } finally {
        await proxy.close();
      }
    },
  );
  it("does not dial when a pending resolver completes after revocation", async () => {
    let resolved!: (value: unknown) => void;
    lookup.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolved = resolve;
        }),
    );
    const proxy = await openNetworkEgress(["example.com:80"], async () => {});
    const result = get(proxy).catch(() => null);
    await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
    await proxy.close();
    resolved([{ address: "8.8.8.8", family: 4 }]);
    await result;
    expect(dial).not.toHaveBeenCalled();
    await proxy.close();
  });
  it("pins a CONNECT dial to the checked address and closes established tunnels", async () => {
    const real = await vi.importActual<typeof import("node:net")>("node:net");
    const server = createServer((_req, res) => res.end("synthetic"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    dial.mockImplementation((options) => real.connect({ ...options, host: "127.0.0.1", port }));
    lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    let active = true;
    const proxy = await openNetworkEgress(["example.com:443"], async () => {
      if (!active) throw new Error("revoked");
    });
    try {
      const endpoint = new URL(proxy.parentProxy.http);
      const client = real.connect(Number(endpoint.port), endpoint.hostname);
      client.on("error", () => {});
      const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
      const data = new Promise<string>((resolve) =>
        client.once("data", (chunk) => resolve(chunk.toString())),
      );
      client.write(
        `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\nProxy-Authorization: Basic ${Buffer.from(`${endpoint.username}:${endpoint.password}`).toString("base64")}\r\n\r\n`,
      );
      expect(await data).toContain("200 Connection Established");
      expect(dial).toHaveBeenCalledWith({
        host: "8.8.8.8",
        family: 4,
        port: 443,
        allowHalfOpen: true,
      });
      expect(lookup).toHaveBeenCalledTimes(1);
      active = false;
      await closed;
    } finally {
      await proxy.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  it("[I-261220-qou7] makes room for the newest connection by closing the one quiet for longest", async () => {
    const real = await vi.importActual<typeof import("node:net")>("node:net");
    const server = real.createServer((socket) => socket.pipe(socket));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    dial.mockImplementation((options) => real.connect({ ...options, host: "127.0.0.1", port }));
    lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const proxy = await openNetworkEgress(["example.com:443"], async () => {});
    const endpoint = new URL(proxy.parentProxy.http);
    const connectRequest = `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\nProxy-Authorization: Basic ${Buffer.from(`${endpoint.username}:${endpoint.password}`).toString("base64")}\r\n\r\n`;
    const answer = (client: net.Socket, text: string) => {
      const answered = new Promise<string>((resolve) => {
        client.once("data", (chunk) => resolve(chunk.toString()));
        client.once("close", () => resolve("closed without an answer"));
      });
      client.write(text);
      return answered;
    };
    const tunnel = async () => {
      const client = real.connect(Number(endpoint.port), endpoint.hostname);
      client.on("error", () => {});
      expect(await answer(client, connectRequest)).toContain("200 Connection Established");
      return client;
    };
    const opened: net.Socket[] = [];
    try {
      const first = await tunnel();
      const quietest = await tunnel();
      opened.push(first, quietest);
      expect(await answer(first, "still in use")).toBe("still in use");
      const rest = NETWORK_EGRESS_CLIENT_LIMIT - opened.length;
      for (let left = rest; left > 0; left -= 64)
        opened.push(...(await Promise.all(Array.from({ length: Math.min(left, 64) }, tunnel))));
      const closed = new Promise<void>((resolve) => quietest.once("close", () => resolve()));
      opened.push(await tunnel());
      await closed;
      expect(await answer(first, "used again")).toBe("used again");
      expect(opened.filter((client) => client.destroyed)).toEqual([quietest]);
    } finally {
      for (const client of opened) client.destroy();
      await proxy.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);
  it("rechecks current authority after DNS and rejects before an outbound dial", async () => {
    const real = await vi.importActual<typeof import("node:net")>("node:net");
    const server = real.createServer();
    const upstreams = new Set<net.Socket>();
    server.on("connection", (socket) => {
      upstreams.add(socket);
      socket.on("close", () => upstreams.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    dial.mockImplementation((options) => real.connect({ ...options, host: "127.0.0.1", port }));
    let active = true;
    const authority = vi.fn(async () => {
      if (!active) throw new Error("revoked");
    });
    lookup.mockImplementation(async () => {
      active = false;
      return [{ address: "8.8.8.8", family: 4 }];
    });
    const proxy = await openNetworkEgress(["example.com:443"], authority);
    try {
      const endpoint = new URL(proxy.parentProxy.http);
      const status = await new Promise<number>((resolve, reject) => {
        const req = request({
          host: endpoint.hostname,
          port: endpoint.port,
          method: "CONNECT",
          path: "example.com:443",
          headers: {
            "Proxy-Authorization": `Basic ${Buffer.from(`${endpoint.username}:${endpoint.password}`).toString("base64")}`,
          },
        });
        req.on("connect", (response, socket) => {
          socket.destroy();
          resolve(response.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end();
      });
      expect(status).toBe(403);
      expect(authority).toHaveBeenCalledTimes(2);
      expect(dial).not.toHaveBeenCalled();
    } finally {
      await proxy.close();
      for (const socket of upstreams) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
