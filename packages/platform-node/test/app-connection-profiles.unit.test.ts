import { crc32, deflateSync, inflateSync } from "node:zlib";
import type { AppConnectionProfile } from "@himawari-agent/application";
import {
  AppConnectionProfiles,
  type AppIconFetch,
  appWebsites,
  readAppMark,
  readWebManifestIcons,
} from "@himawari-agent/platform-node";
import { describe, expect, it } from "vitest";

type Colour = readonly [number, number, number, number];
type Shape = (x: number, y: number) => boolean;

const CLEAR: Colour = [0, 0, 0, 0];
const INK: Colour = [36, 41, 47, 255];
const PAPER: Colour = [255, 255, 255, 255];
const RED: Colour = [220, 40, 40, 255];
const BLUE: Colour = [40, 80, 220, 255];

const ring: Shape = (x, y) => {
  const far = Math.hypot(x - 0.5, y - 0.5);
  return far < 0.48 && (far > 0.28 || (x > 0.4 && x < 0.6 && y > 0.5));
};
const disc: Shape = (x, y) => Math.hypot(x - 0.5, y - 0.5) < 0.48;
const bar: Shape = (x, y) => x > 0.1 && x < 0.9 && y > 0.4 && y < 0.6;

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
}

function png(side: number, ink: Colour = RED, shape: Shape = disc, behind: Colour = CLEAR): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const rows = Array.from({ length: side }, (_row, y) => [
    0,
    ...Array.from({ length: side }, (_column, x) =>
      shape((x + 0.5) / side, (y + 0.5) / side) ? ink : behind,
    ).flat(),
  ]);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.from(rows.flat()))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function widthOf(picture: string | null): number {
  return Buffer.from((picture ?? "").split(",")[1] ?? "", "base64").readUInt32BE(16);
}

const ringSvg = (colour: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="${colour}" fill-rule="evenodd" d="M50 2a48 48 0 1 0 0 96 48 48 0 0 0 0-96zM50 22a28 28 0 0 1 10 54V50H40v26a28 28 0 0 1 10-54z"/></svg>`;
const uri = (bytes: Buffer, type = "image/png") =>
  `data:${type};base64,${bytes.toString("base64")}`;

function serving(files: Record<string, Buffer | string>) {
  const asked: string[] = [];
  const fetchIcon: AppIconFetch = async (url) => {
    asked.push(url.href);
    const file = files[url.href];
    return file === undefined
      ? new Response(null, { status: 404 })
      : new Response(typeof file === "string" ? file : new Uint8Array(file));
  };
  return { asked, fetchIcon };
}

function pixelsOf(picture: string | null): readonly Buffer[] {
  const bytes = Buffer.from((picture ?? "").split(",")[1] ?? "", "base64");
  const side = bytes.readUInt32BE(16);
  const packed: Buffer[] = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at))
    if (bytes.subarray(at + 4, at + 8).toString("latin1") === "IDAT")
      packed.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  const rows = inflateSync(Buffer.concat(packed));
  const stride = side * 4;
  const lines: Buffer[] = [];
  let above = Buffer.alloc(stride);
  for (let row = 0; row < side; row += 1) {
    const filter = rows[row * (stride + 1)];
    const line = Buffer.from(rows.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1)));
    for (let at = 0; at < stride; at += 1) {
      const a = at < 4 ? 0 : (line[at - 4] ?? 0);
      const b = above[at] ?? 0;
      const c = at < 4 ? 0 : (above[at - 4] ?? 0);
      const p = a + b - c;
      const near = [a, b, c].reduce((best, next) =>
        Math.abs(p - next) < Math.abs(p - best) ? next : best,
      );
      const guess = [0, a, b, (a + b) >> 1, near][filter ?? 0] ?? 0;
      line[at] = ((line[at] ?? 0) + guess) & 255;
    }
    lines.push(line);
    above = line;
  }
  return lines;
}

function widthOfLogo(picture: string | null): number | null {
  return picture === null ? null : widthOf(picture);
}

function brightest(picture: string | null): number {
  let most = 0;
  for (const line of pixelsOf(picture))
    for (let at = 0; at < line.length; at += 4)
      if (line[at + 3] === 255) most = Math.max(most, line[at] ?? 0);
  return most;
}

function cornerAlpha(picture: string | null): number | undefined {
  return pixelsOf(picture)[0]?.[3];
}

describe("reading an app's own logo", () => {
  it("takes the smallest icon that is still sharp and falls back when that one cannot be read", async () => {
    const web = serving({
      "https://a.example/192.png": png(192),
      "https://a.example/32.png": png(32),
    });
    const icons = [
      { src: "https://a.example/32.png", sizes: ["32x32"] },
      { src: "https://a.example/192.png", sizes: ["192x192"] },
      { src: "https://a.example/96.png", sizes: ["96x96"] },
    ];
    expect(await readAppMark(icons, web.fetchIcon)).toEqual({ light: uri(png(192)), dark: null });
    expect(web.asked).toEqual(["https://a.example/96.png", "https://a.example/192.png"]);
  });

  it("keeps the light and dark versions apart", async () => {
    const icons = [
      { src: uri(png(128, BLUE)), theme: "dark" },
      { src: uri(png(128, RED)), theme: "light" },
    ];
    expect(await readAppMark(icons, serving({}).fetchIcon)).toEqual({
      light: uri(png(128, RED)),
      dark: uri(png(128, BLUE)),
    });
    expect(await readAppMark(icons.slice(0, 1), serving({}).fetchIcon)).toEqual({
      light: uri(png(128, BLUE)),
      dark: null,
    });
  });

  it("goes by the real pixels, not by the size an app claims", async () => {
    const claimed = [{ src: uri(png(24)), sizes: ["512x512"] }];
    expect(await readAppMark(claimed, serving({}).fetchIcon)).toEqual({ light: null, dark: null });
    const silent = [{ src: uri(png(24)) }, { src: uri(png(128)) }];
    expect((await readAppMark(silent, serving({}).fetchIcon)).light).toBe(uri(png(128)));
  });

  it("draws a vector logo large and gives a one-colour logo a version for the other background", async () => {
    const web = serving({ "https://a.example/logo.svg": ringSvg("#111") });
    const mark = await readAppMark(
      [{ src: "https://a.example/logo.svg", mimeType: "image/svg+xml" }],
      web.fetchIcon,
    );
    expect(widthOf(mark.light)).toBe(256);
    expect(widthOf(mark.dark)).toBe(256);
    expect(brightest(mark.light)).toBeLessThan(40);
    expect(brightest(mark.dark)).toBe(255);
  });

  it("gives no logo for plain http, an unsafe drawing, something that only claims to be an image, and an oversized file", async () => {
    const web = serving({
      "http://a.example/plain.png": png(128),
      "https://a.example/page.png": "<html>sign in</html>",
      "https://a.example/huge.png": Buffer.concat([png(128), Buffer.alloc(1_100_000)]),
      "https://a.example/nested.svg": `<svg xmlns="http://www.w3.org/2000/svg"><image href="${uri(png(24))}"/></svg>`,
      "https://a.example/broken.svg": "<svg xmlns='http://www.w3.org/2000/svg'><path",
    });
    const icons = [
      { src: "http://a.example/plain.png" },
      { src: "https://a.example/page.png" },
      { src: "https://a.example/huge.png" },
      { src: "https://a.example/nested.svg" },
      { src: "not an address" },
    ];
    expect(await readAppMark(icons, web.fetchIcon)).toEqual({ light: null, dark: null });
    expect(await readAppMark([{ src: "https://a.example/broken.svg" }], web.fetchIcon)).toEqual({
      light: null,
      dark: null,
    });
    expect(web.asked).not.toContain("http://a.example/plain.png");
  });

  it("reads the icons a website lists for itself, with addresses relative to the list", async () => {
    const web = serving({
      "https://mail.example/mail/manifest.json": JSON.stringify({
        icons: [
          { src: "//static.example/96.png", sizes: "96x96", type: "image/png" },
          { src: 7 },
          null,
        ],
      }),
    });
    expect(
      await readWebManifestIcons(new URL("https://mail.example/mail/manifest.json"), web.fetchIcon),
    ).toEqual([{ src: "https://static.example/96.png", sizes: ["96x96"], mimeType: "image/png" }]);
  });
});

describe("finding a sharp copy when an app only gives a tiny logo", () => {
  const tiny = [
    { src: uri(png(24, INK, ring)), theme: "light" },
    { src: uri(png(24, PAPER, ring)), theme: "dark" },
  ];
  const page = (...links: readonly string[]) =>
    `<!doctype html><html><head>${links.join("")}</head><body></body></html>`;
  const signIn = [{ url: new URL("https://maker.example/"), own: false }];

  it("takes the same logo from the site the app signs in on, in both colours", async () => {
    const web = serving({
      "https://maker.example/": page(
        '<link rel="alternate icon" type="image/png" href="/small.png" sizes="32x32">',
        '<link rel="icon" type="image/svg+xml" href="//static.example/bar.svg">',
        '<link rel="icon" type="image/svg+xml" href="//static.example/ring.svg">',
        '<link rel="apple-touch-icon" href="/touch.png">',
      ),
      "https://static.example/bar.svg":
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M1 4h8v2H1z"/></svg>',
      "https://static.example/ring.svg": ringSvg("#24292e"),
      "https://maker.example/touch.png": png(180, INK, ring, PAPER),
    });
    const mark = await readAppMark(tiny, web.fetchIcon, signIn);
    expect([widthOf(mark.light), widthOf(mark.dark)]).toEqual([256, 256]);
    expect(brightest(mark.light)).toBeLessThan(60);
    expect(brightest(mark.dark)).toBe(255);
    expect(web.asked).not.toContain("https://maker.example/small.png");
  });

  it("never puts the sign-in company's own logo on an app that looks different", async () => {
    const web = serving({
      "https://maker.example/": page('<link rel="icon" href="/bar.png">'),
      "https://maker.example/bar.png": png(192, INK, bar),
    });
    const none = { light: null, dark: null };
    expect(await readAppMark(tiny, web.fetchIcon, signIn)).toEqual(none);
    expect(await readAppMark([], web.fetchIcon, signIn)).toEqual(none);
    const square = [{ src: uri(png(32, RED)) }];
    const other = serving({
      "https://maker.example/": page('<link rel="icon" href="/blue.png">'),
      "https://maker.example/blue.png": png(192, BLUE),
    });
    expect(await readAppMark(square, other.fetchIcon, signIn)).toEqual(none);
  });

  it("uses the app's own site when the app gives nothing, following it to where it moved", async () => {
    const files: Record<string, Buffer | string> = {
      "https://www.app.example/en": page(
        '<link rel="manifest" href="/site.webmanifest">',
        '<link rel="icon" href="/favicon.ico" sizes="48x48">',
      ),
      "https://www.app.example/site.webmanifest": JSON.stringify({
        icons: [
          { src: "/mask.png", sizes: "512x512", purpose: "maskable" },
          { src: "/app.png", sizes: "192x192" },
        ],
      }),
      "https://www.app.example/mask.png": png(128, BLUE),
      "https://www.app.example/app.png": png(192, RED),
    };
    const web = serving(files);
    const fetchIcon: AppIconFetch = async (url, signal) =>
      url.href === "https://app.example/"
        ? new Response(null, { status: 301, headers: { location: "https://www.app.example/en" } })
        : web.fetchIcon(url, signal);
    const own = [{ url: new URL("https://app.example/"), own: true }];
    expect(await readAppMark([], fetchIcon, own)).toEqual({
      light: uri(png(192, RED)),
      dark: null,
    });
  });

  const linkedApps = "https://app-site-association.cdn-apple.com/a/v1/";
  const lookup = (country: string, bundles: string) =>
    `https://itunes.apple.com/lookup?${new URLSearchParams({ bundleId: bundles, country })}`;
  const search = (country: string, term: string) =>
    `https://itunes.apple.com/search?${new URLSearchParams({ term, country, entity: "software", limit: "25" })}`;
  const artwork = (trackName: string, file: string, more: Record<string, unknown> = {}) => ({
    trackName,
    artworkUrl512: `https://store.example/${file}`,
    ...more,
  });
  const store = (...results: readonly unknown[]) => JSON.stringify({ results });
  const site = (address: string) => ({ url: new URL(address), own: true });
  const linking = (...bundles: readonly string[]) =>
    JSON.stringify({ applinks: { details: bundles.map((id) => ({ appID: `ABCDE12345.${id}` })) } });

  it("takes the icon of the iPhone app the website names as its own, before the website's pages", async () => {
    const web = serving({
      "https://drive.maker.example/": page('<link rel="icon" href="/company.png">'),
      "https://drive.maker.example/company.png": png(192, RED),
      [`${linkedApps}drive.maker.example`]: linking("com.maker.Docs", "com.maker.Drive"),
      [lookup("us", "com.maker.Docs,com.maker.Drive")]: store(
        artwork("Maker Docs", "docs.png"),
        artwork("Maker Drive - Private Edition", "docs.png"),
      ),
      [lookup("cn", "com.maker.Docs,com.maker.Drive")]: store(artwork("Maker Drive", "drive.png")),
      [lookup("jp", "com.maker.Docs,com.maker.Drive")]: store(),
      "https://store.example/docs.png": png(512, RED, () => true),
      "https://store.example/drive.png": png(512, BLUE, () => true),
    });
    const drive = site("https://drive.maker.example/");
    const mark = await readAppMark([], web.fetchIcon, [drive], ["Maker Drive"]);
    expect(widthOf(mark.light)).toBe(256);
    expect(mark.dark).toBeNull();
    expect(web.asked).not.toContain("https://store.example/docs.png");
    expect(web.asked).not.toContain("https://drive.maker.example/company.png");
    expect(cornerAlpha(mark.light)).toBe(0);
    web.asked.length = 0;
    await readAppMark([], web.fetchIcon, [{ ...drive, own: false }], ["Maker Drive"]);
    expect(web.asked).toEqual([]);
  });

  it.each([
    [
      "components",
      "components",
      [{ "/": "/gp/*" }, { exclude: true, "?": { no: "1" } }, { "/": "/" }],
    ],
    ["paths", "paths", ["NOT /music/*", "*"]],
  ])(
    "takes the app that opens the website's home page, not one that opens a corner of it (%s)",
    async (_, key, home) => {
      const ids = { shop: "com.maker.Shop", music: "com.maker.music", old: "com.maker.old" };
      const opening = (id: string, pages: unknown) => ({
        appIDs: [`ABCDE12345.${id}`],
        [key]: pages,
      });
      const corner = key === "paths" ? ["/music/*"] : [{ "/": "/music/*" }];
      const shut = key === "paths" ? ["NOT /", "*"] : [{ "/": "/", exclude: true }, { "/": "*" }];
      const bundles = [ids.shop, ids.music, ids.old].join(",");
      const web = serving({
        [`${linkedApps}maker.example`]: JSON.stringify({
          applinks: {
            details: [opening(ids.music, corner), opening(ids.old, shut), opening(ids.shop, home)],
          },
        }),
        [lookup("us", bundles)]: store(
          artwork("Maker Music: Songs", "music.png", { bundleId: ids.music }),
          artwork("Maker Old Shop", "old.png", { bundleId: ids.old }),
          artwork("Maker Shopping", "shop.png", { bundleId: ids.shop }),
        ),
        "https://store.example/shop.png": png(512, BLUE, () => true),
        "https://store.example/music.png": png(512, RED, () => true),
        "https://store.example/old.png": png(512, RED, () => true),
      });
      const mark = await readAppMark(
        [],
        web.fetchIcon,
        [site("https://maker.example/")],
        ["maker"],
        false,
      );
      expect(widthOf(mark.light)).toBe(256);
      expect(web.asked).toContain("https://store.example/shop.png");
      expect(web.asked).not.toContain("https://store.example/music.png");
    },
  );

  it("knows a website's app by the home page it opens when their names differ, and only for a website", async () => {
    const opens = { appIDs: ["ABCDE12345.com.maker.market"], components: [{ "/": "*" }] };
    const web = serving({
      [`${linkedApps}maker.example`]: JSON.stringify({ applinks: { details: [opens] } }),
      [lookup("us", "com.maker.market")]: store(
        artwork("向日市場", "market.png", { bundleId: "com.maker.market" }),
      ),
      "https://store.example/market.png": png(512, BLUE, () => true),
    });
    const sites = [site("https://maker.example/")];
    const asked = await readAppMark([], web.fetchIcon, sites, ["maker"], false);
    expect(widthOf(asked.light)).toBe(256);
    const connected = await readAppMark([], web.fetchIcon, sites, ["maker notes"]);
    expect(connected.light).toBeNull();
  });

  it("finds an app that only the mainland China store sells, linked from the phone version of its website", async () => {
    const web = serving({
      [`${linkedApps}m.maker.example`]: linking("com.maker.map"),
      [lookup("us", "com.maker.map")]: store(),
      [lookup("jp", "com.maker.map")]: store(),
      [lookup("cn", "com.maker.map")]: store(artwork("向日地图-导航公交出行", "map.png")),
      "https://store.example/map.png": png(512, BLUE, () => true),
    });
    const sites = [site("https://mcp.maker.example/"), site("https://maker.example/")];
    const mark = await readAppMark([], web.fetchIcon, sites, ["向日地图"]);
    expect(widthOf(mark.light)).toBe(256);
  });

  it("finds an app by name only when the same maker also has an app tied to the website", async () => {
    const sites = [site("https://maker.example/")];
    const named = artwork("向日打车-顺风车", "ride.png", {
      bundleId: "com.other.ride",
      artistId: 7,
    });
    const sibling = artwork("向日司机-向日打车出行", "driver.png", {
      bundleId: "com.other.driver",
      artistId: 7,
      sellerUrl: "http://www.maker.example",
    });
    const pictures = {
      "https://store.example/ride.png": png(512, BLUE, () => true),
      "https://store.example/driver.png": png(512, RED, () => true),
    };
    const nothing = {
      [search("us", "向日打车出行")]: store(),
      [search("jp", "向日打车出行")]: store(),
    };
    const tied = serving({
      ...pictures,
      ...nothing,
      [search("cn", "向日打车出行")]: store(named, sibling),
    });
    const mark = await readAppMark([], tied.fetchIcon, sites, ["向日打车出行"]);
    expect(widthOf(mark.light)).toBe(256);
    expect(tied.asked).not.toContain("https://store.example/driver.png");
    const stranger = serving({
      ...pictures,
      ...nothing,
      [search("cn", "向日打车出行")]: store(named, { ...sibling, artistId: 8 }),
    });
    expect(await readAppMark([], stranger.fetchIcon, sites, ["向日打车出行"])).toEqual({
      light: null,
      dark: null,
    });
  });

  it("does not pass off the parent company's logo or its other app as the product's own", async () => {
    const html = { "content-type": "text/html" };
    const company = (title: string) =>
      serving({
        "https://maker.example/": page(`<title>${title}</title><link rel="icon" href="/c.png">`),
        "https://maker.example/c.png": png(192, RED),
        [`${linkedApps}m.maker.example`]: linking("com.maker.guard"),
        [lookup("us", "com.maker.guard")]: store(artwork("Maker Guard", "guard.png")),
        [lookup("cn", "com.maker.guard")]: store(),
        [lookup("jp", "com.maker.guard")]: store(),
        [search("us", "向日音乐")]: store(),
        [search("cn", "向日音乐")]: store(),
        [search("jp", "向日音乐")]: store(),
      });
    const sites = [site("https://music.maker.example/"), site("https://maker.example/")];
    const reading = async (title: string, productHasPage: boolean) => {
      const web = company(title);
      const fetchIcon: AppIconFetch = async (url, signal) =>
        productHasPage && url.href === "https://music.maker.example/"
          ? new Response("<html></html>", { headers: html })
          : web.fetchIcon(url, signal);
      return widthOfLogo((await readAppMark([], fetchIcon, sites, ["向日音乐"])).light);
    };
    expect(await reading("Maker Group", true)).toBeNull();
    expect(await reading("Maker 向日音乐", true)).toBe(192);
    expect(await reading("Maker Group", false)).toBe(192);
  });

  it("does not take the company sign-in page's logo for a product that sends visitors there", async () => {
    const web = serving({
      "https://accounts.maker.com/": page('<link rel="icon" href="/company.png">'),
      "https://accounts.maker.com/company.png": png(192, BLUE),
    });
    const fetchIcon: AppIconFetch = async (url, signal) =>
      url.href === "https://drive.maker.com/"
        ? new Response(null, {
            status: 302,
            headers: { location: "https://accounts.maker.com/" },
          })
        : web.fetchIcon(url, signal);
    const site = [{ url: new URL("https://drive.maker.com/"), own: true }];
    expect(await readAppMark([], fetchIcon, site)).toEqual({ light: null, dark: null });
  });

  it("shows nothing rather than a blurred logo when no site has a sharp one", async () => {
    expect(await readAppMark(tiny, serving({}).fetchIcon, signIn)).toEqual({
      light: null,
      dark: null,
    });
  });

  it("knows an app's own site from the site it signs in on", () => {
    expect(
      appWebsites({
        websiteUrls: [undefined],
        names: ["Another"],
        serverUrl: "https://api.app-server.example.com/mcp/",
        signInUrls: ["https://login.maker.com/oauth", "https://maker.com", undefined],
      }).map(({ url, own }) => [url.href, own]),
    ).toEqual([
      ["https://api.app-server.example.com/", true],
      ["https://app-server.example.com/", true],
      ["https://example.com/", true],
      ["https://maker.com/", false],
    ]);
    expect(
      appWebsites({
        websiteUrls: ["http://app.com"],
        names: [],
        serverUrl: "https://mcp.app.com/",
        signInUrls: ["https://app.com/oauth"],
      }).map(({ url, own }) => [url.href, own]),
    ).toEqual([
      ["https://mcp.app.com/", true],
      ["https://app.com/", true],
    ]);
    expect(
      appWebsites({
        websiteUrls: [],
        names: ["Maker"],
        serverUrl: "https://ai.maker.net/mcp",
        signInUrls: ["https://login.maker.com/oauth", "https://identity.com"],
      }).map(({ url, own }) => [url.href, own]),
    ).toEqual([
      ["https://ai.maker.net/", true],
      ["https://maker.net/", true],
      ["https://maker.com/", true],
      ["https://identity.com/", false],
    ]);
  });
});

describe("keeping what was read", () => {
  function setup() {
    const saved: AppConnectionProfile[] = [];
    let now = Date.parse("2026-12-22T00:00:00.000Z");
    const failures: string[] = [];
    const profiles = new AppConnectionProfiles({
      scope: { ownerId: "owner-1", agentId: "agent-1" },
      store: {
        listProfiles: async () => saved,
        saveProfile: async ({ profile }) => {
          saved.splice(0, saved.length, profile);
        },
      },
      fetchIcon: serving({}).fetchIcon,
      now: () => new Date(now).toISOString(),
      onFailure: ({ reason }) => failures.push(reason),
    });
    let reads = 0;
    const open = async (fails = false, side = 128) => {
      profiles.refresh("app_1", (await profiles.known()).get("app_1"), async () => {
        reads += 1;
        if (fails) throw new TypeError("offline");
        return { icons: [{ src: uri(png(side)) }], canChange: false };
      });
      await profiles.settled();
    };
    return {
      open,
      failures,
      saved,
      reads: () => reads,
      later: (hours: number) => {
        now += hours * 3_600_000;
      },
      profiles,
    };
  }

  it("asks the app once and again only after a week", async () => {
    const h = setup();
    await h.open();
    await h.open();
    h.later(6 * 24);
    await h.open();
    expect(h.reads()).toBe(1);
    h.later(24);
    await h.open();
    expect(h.reads()).toBe(2);
    expect((await h.profiles.known()).get("app_1")).toMatchObject({
      canChange: false,
      light: uri(png(128)),
    });
  });

  it("looks again within the hour when the kept logo is blurred, and the next day when there is none", async () => {
    const h = setup();
    h.saved.push({
      name: "app_1",
      canChange: false,
      light: uri(png(24)),
      dark: null,
      readAt: "2026-12-21T23:59:00.000Z",
    });
    await h.open(false, 24);
    expect(h.reads()).toBe(1);
    expect(h.saved[0]?.light).toBeNull();
    h.later(23);
    await h.open();
    expect(h.reads()).toBe(1);
    h.later(1);
    await h.open();
    expect(h.reads()).toBe(2);
    expect(h.saved[0]?.light).toBe(uri(png(128)));
  });

  it("asks a store that turned it away again an hour later, and never trades a sharp logo for none", async () => {
    const h = setup();
    const read = async () => ({
      icons: [],
      canChange: false,
      names: ["向日音乐"],
      websites: [{ url: new URL("https://maker.example/"), own: true }],
    });
    const open = async () => {
      h.profiles.refresh("app_1", h.saved[0], read);
      await h.profiles.settled();
    };
    const first = new Date("2026-12-22T00:00:00.000Z").toISOString();
    await open();
    expect(h.saved[0]).toMatchObject({ light: null, readAt: first });
    h.later(1);
    await open();
    expect(h.saved[0]?.readAt).not.toBe(first);
    h.saved.splice(0, 1, {
      name: "app_1",
      canChange: null,
      light: uri(png(128)),
      dark: null,
      readAt: first,
    });
    h.later(7 * 24);
    await open();
    expect(h.saved[0]).toMatchObject({ canChange: false, light: uri(png(128)) });
    expect(h.saved[0]?.readAt).not.toBe(first);
  });

  it("reports a failed read, does not hammer the app, and tries again an hour later", async () => {
    const h = setup();
    await h.open(true);
    await h.open(true);
    expect(h.reads()).toBe(1);
    expect(h.failures).toEqual(["profile_failed:TypeError"]);
    h.later(1);
    await h.open();
    expect(h.reads()).toBe(2);
    expect((await h.profiles.known()).size).toBe(1);
  });
});
