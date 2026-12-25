import type { AppConnectionProfile } from "@himawari-agent/application";
import {
  AppConnectionProfiles,
  type AppIconFetch,
  readAppMark,
  readWebManifestIcons,
} from "@himawari-agent/platform-node";
import { describe, expect, it } from "vitest";

const png = (tag: string) => Buffer.from(`89504e470d0a1a0a${tag}`, "hex");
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

describe("reading an app's own logo", () => {
  it("takes the smallest icon that is still sharp and falls back when that one cannot be read", async () => {
    const web = serving({
      "https://a.example/192.png": png("c0"),
      "https://a.example/32.png": png("20"),
    });
    const icons = [
      { src: "https://a.example/32.png", sizes: ["32x32"] },
      { src: "https://a.example/192.png", sizes: ["192x192"] },
      { src: "https://a.example/96.png", sizes: ["96x96"] },
    ];
    expect(await readAppMark(icons, web.fetchIcon)).toEqual({ light: uri(png("c0")), dark: null });
    expect(web.asked).toEqual(["https://a.example/96.png", "https://a.example/192.png"]);
  });

  it("keeps the light and dark versions apart", async () => {
    const icons = [
      { src: uri(png("0d")), theme: "dark" },
      { src: uri(png("01")), theme: "light" },
    ];
    expect(await readAppMark(icons, serving({}).fetchIcon)).toEqual({
      light: uri(png("01")),
      dark: uri(png("0d")),
    });
    expect(await readAppMark(icons.slice(0, 1), serving({}).fetchIcon)).toEqual({
      light: uri(png("0d")),
      dark: null,
    });
  });

  it("gives no logo for plain http, SVG, something that only claims to be an image, and an oversized file", async () => {
    const web = serving({
      "http://a.example/plain.png": png("01"),
      "https://a.example/page.png": "<html>sign in</html>",
      "https://a.example/huge.png": Buffer.concat([png("01"), Buffer.alloc(200_000)]),
    });
    const icons = [
      { src: "http://a.example/plain.png" },
      { src: "https://a.example/logo.svg", mimeType: "image/svg+xml" },
      { src: "https://a.example/page.png" },
      { src: "https://a.example/huge.png" },
      { src: "not an address" },
    ];
    expect(await readAppMark(icons, web.fetchIcon)).toEqual({ light: null, dark: null });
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
    const open = async (fails = false) => {
      profiles.refresh("app_1", (await profiles.known()).get("app_1"), async () => {
        reads += 1;
        if (fails) throw new TypeError("offline");
        return { icons: [{ src: uri(png("01")) }], canChange: false };
      });
      await profiles.settled();
    };
    return {
      open,
      failures,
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
      light: uri(png("01")),
    });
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
