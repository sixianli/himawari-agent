import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { Agent } from "undici";
import { afterEach, describe, expect, it } from "vitest";
import {
  longTweet,
  pictureTweet,
  profileAnswer,
  shortTweet,
  siteRegistry,
  videoAnswer,
} from "./fixtures/site-post-answers.js";
import {
  matchesScheme,
  OembedSitePostReader,
  parseSitePost,
  parseSiteRegistry,
  registeredSite,
} from "../src/index.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

type Reply = { readonly status: number; readonly body?: unknown; readonly location?: string };

async function sites(answer: (host: string, url: URL) => Reply) {
  const asked: string[] = [];
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `https://${request.headers.host}`);
    asked.push(url.href);
    const reply = answer(url.host, url);
    response
      .writeHead(reply.status, {
        "content-type": "application/json",
        ...(reply.location ? { location: reply.location } : {}),
      })
      .end(reply.body === undefined ? "" : JSON.stringify(reply.body));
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
  return { asked, dispatcher };
}

const registryOr =
  (answer: (url: URL) => Reply) =>
  (host: string, url: URL): Reply =>
    host === "oembed.com" ? { status: 200, body: siteRegistry } : answer(url);

describe("[ADR 0391] which site answers for an address", () => {
  const registry = parseSiteRegistry(siteRegistry);

  it("matches the registry's wildcard addresses without backtracking", () => {
    expect(matchesScheme("https://x.com/*/status/*", "https://x.com/jack/status/20?s=46")).toBe(
      true,
    );
    expect(matchesScheme("https://x.com/*/status/*", "https://x.com/jack")).toBe(false);
    expect(matchesScheme("https://x.com/a*a", "https://x.com/a")).toBe(false);
    const started = performance.now();
    expect(matchesScheme("https://x.com/*a*a*a*a*b", `https://x.com/${"a".repeat(8000)}`)).toBe(
      false,
    );
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("only sends an address to an endpoint of the same site", () => {
    expect(registeredSite(registry, "https://x.com/jack/status/20")?.name).toBe("X");
    expect(registeredSite(registry, "http://mobile.x.com/jack/status/20")?.name).toBe("X");
    expect(registeredSite(registry, "https://www.instagram.com/p/abc")).toBeUndefined();
    expect(registeredSite(registry, "https://example.org/x.com/jack/status/20")).toBeUndefined();
  });

  it("ignores malformed registry entries", () => {
    expect(parseSiteRegistry({ nope: true })).toEqual([]);
    expect(
      parseSiteRegistry([null, { provider_name: "A", endpoints: [{ url: "::", schemes: ["*"] }] }]),
    ).toEqual([]);
  });
});

describe("[ADR 0391] what a site's answer says", () => {
  const parse = (value: { readonly url?: string }) =>
    parseSitePost(value, "X", value.url ?? "https://x.com/jack/status/20");

  it("keeps the words, the author, the date and the link of a post", () => {
    expect(parse(shortTweet)).toEqual({
      site: "X",
      url: "https://x.com/jack/status/20",
      title: null,
      author: "jack",
      authorUrl: "https://x.com/jack",
      text: "just setting up my twttr",
      byline: "— jack (@jack) March 21, 2006",
      textCut: false,
    });
  });

  it("marks a long post whose words were cut and leaves the picture mark in the words", () => {
    expect(parse(longTweet)).toMatchObject({ textCut: true });
    expect(parse(longTweet)?.text).toMatch(/^There's a new kind of coding I call "vibe coding"/u);
    expect(parse(pictureTweet)).toMatchObject({
      textCut: false,
      text: "Entering Twitter HQ – let that sink in! pic.twitter.com/D68z4K2wq7",
    });
  });

  it("says a video has no words and treats a page without a post as nothing", () => {
    expect(
      parseSitePost(videoAnswer, "TikTok", "https://www.tiktok.com/@scout2015/video/67"),
    ).toMatchObject({ text: null, title: "Scramble up ur name", author: "Scout" });
    expect(parse(profileAnswer)).toBeNull();
  });

  it("does not let an answer point at another site", () => {
    expect(
      parseSitePost(
        { ...shortTweet, url: "https://evil.example/post" },
        "X",
        "https://x.com/jack/status/20?s=46",
      )?.url,
    ).toBe("https://x.com/jack/status/20?s=46");
  });
});

describe("[ADR 0391] asking the site for a post", () => {
  it("reads the registry once and asks the site's own endpoint", async () => {
    const { asked, dispatcher } = await sites(
      registryOr(() => ({ status: 200, body: shortTweet })),
    );
    const reader = new OembedSitePostReader({ dispatcher });
    for (const url of ["https://x.com/jack/status/20?s=46", "https://x.com/jack/status/20"])
      expect(await reader.read(url)).toMatchObject({
        status: "read",
        post: { url: "https://x.com/jack/status/20", text: "just setting up my twttr" },
      });
    expect(asked.filter((url) => url.startsWith("https://oembed.com/"))).toHaveLength(1);
    expect(asked.filter((url) => url.startsWith("https://publish.x.com/oembed?"))).toHaveLength(2);
  });

  it("follows the site's own move and gives old and new addresses the same link", async () => {
    const { dispatcher } = await sites(
      registryOr((url) =>
        url.host === "publish.twitter.com"
          ? { status: 301, location: `https://publish.x.com${url.pathname}${url.search}` }
          : { status: 200, body: shortTweet },
      ),
    );
    const reader = new OembedSitePostReader({ dispatcher });
    for (const host of ["twitter.com", "mobile.twitter.com", "x.com"])
      expect(await reader.read(`https://${host}/jack/status/20`)).toMatchObject({
        status: "read",
        post: { url: "https://x.com/jack/status/20" },
      });
  });

  it("tells a refusal from an outage and never asks for a site that is not registered", async () => {
    let status = 404;
    const { asked, dispatcher } = await sites(registryOr(() => ({ status })));
    const reader = new OembedSitePostReader({ dispatcher });
    expect(await reader.read("https://x.com/jack/status/20")).toEqual({
      status: "refused",
      site: "X",
    });
    status = 503;
    expect(await reader.read("https://x.com/jack/status/20")).toEqual({
      status: "unreachable",
      site: "X",
    });
    const before = asked.length;
    expect(await reader.read("https://example.org/post")).toEqual({ status: "unsupported" });
    expect(await reader.read("http://127.0.0.1/post")).toEqual({ status: "unsupported" });
    expect(asked).toHaveLength(before);
  });

  it("keeps the last registry when a refresh fails and recovers from a first failure", async () => {
    let now = 0;
    let registry = 503;
    const { asked, dispatcher } = await sites((host) =>
      host === "oembed.com"
        ? { status: registry, body: siteRegistry }
        : { status: 200, body: shortTweet },
    );
    const reader = new OembedSitePostReader({ dispatcher, now: () => now });
    const read = () => reader.read("https://x.com/jack/status/20");
    expect(await read()).toEqual({ status: "unsupported" });
    registry = 200;
    expect(await read()).toMatchObject({ status: "read" });
    registry = 503;
    now += 25 * 60 * 60 * 1000;
    expect(await read()).toMatchObject({ status: "read" });
    expect(await read()).toMatchObject({ status: "read" });
    expect(asked.filter((url) => url.startsWith("https://oembed.com/"))).toHaveLength(3);
  });
});
