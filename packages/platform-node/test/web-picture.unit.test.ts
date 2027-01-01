import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { Agent } from "undici";
import { afterEach, describe, expect, it } from "vitest";
import { createPublicWebDispatcher, PublicWebPictureReader, pictureKind } from "../src/index.js";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000, 7)]);
const PAGE = Buffer.from(`<!doctype html><title>菜单</title>${"<p>今日特餐</p>".repeat(20)}`);
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function site(answer: (url: URL, response: ServerResponse) => void) {
  const asked: { readonly url: string; readonly headers: IncomingMessage["headers"] }[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `https://${request.headers.host}`);
    asked.push({ url: url.href, headers: request.headers });
    answer(url, response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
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
  return { asked, reader: new PublicWebPictureReader({ dispatcher }) };
}

const limits = { maximumBytes: 1024 * 1024 };

describe("[ADR-0443] 服务器自己取网上的图片", () => {
  it("只看内容认图片：网址没有图片后缀、响应头写错，也取回一字不差的原图", async () => {
    const { reader, asked } = await site((_url, response) =>
      response.writeHead(200, { "content-type": "text/plain" }).end(JPEG),
    );
    const answer = await reader.read("https://cdn.example.org/media/menu?size=orig", limits);
    if (answer.status !== "picture") throw new Error(answer.status);
    expect(answer.picture).toMatchObject({
      name: "menu.jpg",
      mediaType: "image/jpeg",
      bytes: JPEG.byteLength,
      url: "https://cdn.example.org/media/menu?size=orig",
    });
    expect(await readFile(answer.picture.file)).toEqual(JPEG);
    expect(asked[0]?.headers).not.toHaveProperty("cookie");
    expect(asked[0]?.headers).not.toHaveProperty("authorization");
    await answer.picture.discard();
    expect(existsSync(answer.picture.file)).toBe(false);
  });

  it("反向：名字叫图片、响应头也说是图片，内容其实是网页，就不当图片，并且立刻断开", async () => {
    let closedEarly: Promise<unknown> = Promise.resolve();
    const { reader } = await site((_url, response) => {
      closedEarly = once(response, "close");
      response.writeHead(200, { "content-type": "image/jpeg" }).write(PAGE);
    });
    expect(await reader.read("https://example.org/menu.jpg", limits)).toEqual({
      status: "not_picture",
    });
    await closedEarly;
  });

  it("跳转后的图片照样取，名字照最后的地址", async () => {
    const { reader, asked } = await site((url, response) =>
      url.pathname === "/go"
        ? response.writeHead(302, { location: "https://cdn.example.net/a/board.png" }).end()
        : response.writeHead(200).end(JPEG),
    );
    const answer = await reader.read("http://example.org/go", limits);
    if (answer.status !== "picture") throw new Error(answer.status);
    await answer.picture.discard();
    expect(answer.picture.name).toBe("board.jpg");
    expect(asked.map(({ url }) => url)).toEqual([
      "https://example.org/go",
      "https://cdn.example.net/a/board.png",
    ]);
  });

  it.each([
    "http://192.168.1.1/a.jpg",
    "https://10.0.0.8/a.jpg",
    "https://169.254.169.254/latest",
    "https://printer.local/a.jpg",
    "https://user:pass@example.net/a.jpg",
  ])("中途跳到内网或带账号密码的地址就拒绝，不再往下连：%s", async (location) => {
    const { reader, asked } = await site((_url, response) =>
      response.writeHead(302, { location }).end(),
    );
    expect(await reader.read("https://example.org/a.jpg", limits)).toEqual({
      status: "address_denied",
    });
    expect(asked).toHaveLength(1);
  });

  it("域名解析到内网、网址直接写内网地址，都在连接之前拒绝", async () => {
    const dispatcher = createPublicWebDispatcher({
      allowedTargets: "any-public-https-site",
      isPublicAddress: () => false,
    });
    cleanup.push(() => dispatcher.close());
    const reader = new PublicWebPictureReader({ dispatcher });
    expect(await reader.read("https://example.com/a.jpg", limits)).toEqual({
      status: "address_denied",
    });
    expect(await reader.read("https://198.18.0.1/a.jpg", limits)).toEqual({
      status: "address_denied",
    });
  });

  it("超过大小上限就不取：响应头说了大小，或者没说、取到一半才发现，都一样", async () => {
    const { reader } = await site((url, response) => {
      if (url.pathname === "/told") response.writeHead(200, { "content-length": "9000000" });
      else response.writeHead(200);
      response.write(JPEG);
      if (url.pathname !== "/told") response.end(JPEG);
    });
    for (const where of ["told", "untold"])
      expect(await reader.read(`https://example.org/${where}`, { maximumBytes: 6000 })).toEqual({
        status: "too_large",
        maximumBytes: 6000,
      });
  });

  it("图片传到一半断了，说没下载完；要登录的说要登录；没有的不当图片", async () => {
    const { reader } = await site((url, response) => {
      if (url.pathname === "/cut") {
        response.writeHead(200, { "content-length": "90000" }).write(JPEG);
        setTimeout(() => response.destroy(), 20);
      } else response.writeHead(url.pathname === "/private" ? 401 : 404).end();
    });
    const status = async (where: string) =>
      (await reader.read(`https://example.org/${where}`, limits)).status;
    expect(await status("cut")).toBe("interrupted");
    expect(await status("private")).toBe("sign_in_needed");
    expect(await status("gone")).toBe("not_picture");
  });

  it("停下这一轮时，取图跟着停", async () => {
    const { reader } = await site((_url, response) => void response.writeHead(200).write(JPEG));
    const stop = new AbortController();
    const reading = reader.read("https://example.org/slow", { ...limits, signal: stop.signal });
    setTimeout(() => stop.abort(new Error("STOPPED")), 30);
    await expect(reading).rejects.toThrow("STOPPED");
  });
});

it("[ADR-0443] 认得常见的图片开头；反向：文字、PDF、视频都不算", () => {
  const box = (brand: string) => Buffer.from(`\0\0\0\x18ftyp${brand}\0\0\0\0`, "latin1");
  expect(
    [
      JPEG,
      Buffer.from("89504e470d0a1a0a", "hex"),
      Buffer.from("GIF89a"),
      Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1"),
      box("heic"),
      box("avif"),
    ].map((bytes) => pictureKind(bytes)?.extension),
  ).toEqual(["jpg", "png", "gif", "webp", "heic", "avif"]);
  for (const other of [PAGE, Buffer.from("%PDF-1.7"), box("isom"), Buffer.alloc(0)])
    expect(pictureKind(other)).toBeUndefined();
});
