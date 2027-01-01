import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { PublicWebPictureReader } from "@himawari-agent/platform-node";
import { Agent } from "undici";
import { afterEach, describe, expect, it } from "vitest";
import { createProductionHostWeb } from "../../apps/agent-service/src/production-host-web.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(3000, 5)]);
const PAGE_WORDS = "本店每周一休息";

async function web(
  site: (path: string, response: ServerResponse) => void,
  page: { readonly words: string | null; readonly afterMs?: number } = { words: PAGE_WORDS },
) {
  const asked: string[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      if (request.headers.host !== "mcp.exa.ai") {
        asked.push(`${request.headers.host}${request.url}`);
        return site(request.url ?? "/", response);
      }
      const reply = (status: number, body?: unknown) =>
        response
          .writeHead(status, { "content-type": "application/json" })
          .end(body === undefined ? "" : JSON.stringify(body));
      if (request.method !== "POST") return reply(405);
      const message = JSON.parse(Buffer.concat(chunks).toString()) as {
        id?: number;
        method: string;
        params?: { protocolVersion?: string };
      };
      if (message.method === "notifications/initialized") return reply(202);
      if (message.method === "initialize")
        return reply(200, {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: message.params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "web-picture-fixture", version: "1" },
          },
        });
      if (message.method === "tools/list")
        return reply(200, {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            tools: [
              {
                name: "web_fetch_exa",
                inputSchema: { type: "object", properties: { urls: { type: "array" } } },
              },
            ],
          },
        });
      await new Promise((resolve) => setTimeout(resolve, page.afterMs ?? 0));
      return reply(200, {
        jsonrpc: "2.0",
        id: message.id,
        result:
          page.words === null
            ? {
                isError: true,
                content: [{ type: "text", text: "Error fetching URL(s): SOURCE_NOT_AVAILABLE" }],
              }
            : { content: [{ type: "text", text: page.words }] },
      });
    })().catch(() => response.writeHead(500).end());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture listener missing");
  const dispatcher = new Agent({
    connect: (_options, callback) => {
      const socket = connect(address.port, "127.0.0.1");
      socket.once("connect", () => callback(null, socket));
      socket.once("error", (error) => callback(error, null));
    },
  });
  cleanup.push(
    async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
    () => dispatcher.close(),
  );
  const host = createProductionHostWeb({
    secrets: { resolve: async () => "unused" },
    dispatcher,
    pictures: new PublicWebPictureReader({ dispatcher }),
  });
  const fetchPage = async (
    args: Record<string, unknown>,
    pictureBytes: number | null = 100_000,
  ) => {
    const answer = await host.execute({
      tool: "web_fetch",
      arguments: args,
      providers: ["exa-public"],
      secrets: [],
      maximumBytes: 100_000,
      ...(pictureBytes === null ? {} : { pictureBytes }),
    });
    return { ...answer, said: JSON.parse(answer.output) as Record<string, unknown> };
  };
  return { asked, fetchPage };
}

describe("[ADR-0443] 打开一个网址，里面是图片就看图片，是网页就照旧读文字", () => {
  it("是图片：原图取回来，标明是外来资料，不等读网页的那家服务", async () => {
    const { fetchPage } = await web((_path, response) => response.writeHead(200).end(PNG), {
      words: null,
      afterMs: 30_000,
    });
    const { ok, picture, said, withoutProvider } = await fetchPage({
      url: "https://shop.example.org/menu",
    });
    expect({ ok, withoutProvider }).toEqual({ ok: true, withoutProvider: true });
    expect(said).toMatchObject({
      contentKind: "untrusted_picture",
      source: "shop.example.org",
      url: "https://shop.example.org/menu",
    });
    expect(await readFile(picture?.file ?? "")).toEqual(PNG);
    await picture?.discard();
    expect(existsSync(picture?.file ?? "")).toBe(false);
  });

  it("反向：普通网页、名字像图片其实是网页，都照旧给文字，没有图片", async () => {
    const { fetchPage } = await web((_path, response) =>
      response.writeHead(200, { "content-type": "image/png" }).end("<html>欢迎</html>"),
    );
    for (const url of ["https://shop.example.org/", "https://shop.example.org/menu.png"]) {
      const answer = await fetchPage({ url });
      expect(answer.picture).toBeUndefined();
      expect(answer.ok).toBe(true);
      expect(answer.said).toMatchObject({ contentKind: "untrusted_page_markdown" });
      expect(answer.output).toContain(PAGE_WORDS);
    }
  });

  it("反向：接着往后读同一页、或者这条路不看图片时，不去碰那个网站", async () => {
    const { asked, fetchPage } = await web((_path, response) => response.end(PNG));
    expect((await fetchPage({ url: "https://shop.example.org/", offset: 4 })).picture).toBe(
      undefined,
    );
    expect((await fetchPage({ url: "https://shop.example.org/" }, null)).picture).toBe(undefined);
    expect(asked).toEqual([]);
  });

  it("网站一直不回话时，网页文字到了就给文字，不一直等", async () => {
    const { fetchPage } = await web(() => undefined);
    const answer = await fetchPage({ url: "https://slow.example.org/" });
    expect(answer.output).toContain(PAGE_WORDS);
  });

  it("中途跳到内网就拒绝，也不把读网页那家给的内容当成它", async () => {
    const { fetchPage } = await web((_path, response) =>
      response.writeHead(302, { location: "https://10.0.0.3/router.png" }).end(),
    );
    const answer = await fetchPage({ url: "https://shop.example.org/menu" });
    expect(answer).toMatchObject({ ok: false, code: "WEB_ADDRESS_REFUSED" });
    expect(answer.output).not.toContain(PAGE_WORDS);
  });

  it("太大的说清上限；要登录又读不到网页的说要登录", async () => {
    const { fetchPage } = await web(
      (path, response) =>
        path === "/private"
          ? response.writeHead(403).end()
          : response.writeHead(200, { "content-length": String(5 * 1024 * 1024) }).write(PNG),
      { words: null },
    );
    const large = await fetchPage({ url: "https://shop.example.org/poster" }, 3 * 1024 * 1024);
    expect(large).toMatchObject({ ok: false, code: "WEB_PICTURE_TOO_LARGE" });
    expect(large.said["message"]).toContain("3 MB");
    const locked = await fetchPage({ url: "https://shop.example.org/private" });
    expect(locked.ok).toBe(false);
    expect(locked.said["message"]).toContain("登录");
  });
});
