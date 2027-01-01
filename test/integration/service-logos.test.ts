import type { AppConnectionProfile } from "@himawari-agent/application";
import {
  AppConnectionProfiles,
  type AppIconFetch,
  LineChatApp,
  ServiceLogos,
} from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Harness,
  harness,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";

afterEach(async () => {
  await removeDeviceHarnessDirectories();
});

const drawing = (colour: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="${colour}"/><rect x="20" y="28" width="24" height="8" fill="#fff"/></svg>`;

function internet(pages: Readonly<Record<string, string>>) {
  const asked: string[] = [];
  let hold: Promise<void> = Promise.resolve();
  const fetchIcon: AppIconFetch = async (url) => {
    asked.push(url.href);
    await hold;
    const body = pages[url.href];
    return body === undefined
      ? new Response("", { status: 404 })
      : new Response(body, { headers: { "content-type": "text/html" } });
  };
  return {
    asked,
    fetchIcon,
    pause: () => {
      let go = () => {};
      hold = new Promise((resolve) => {
        go = resolve;
      });
      return go;
    },
  };
}

const ICON = '<link rel="icon" href="/icon.svg" type="image/svg+xml">';

function setup(pages: Readonly<Record<string, string>>, waitMs = 5_000) {
  const web = internet(pages);
  const saved = new Map<string, AppConnectionProfile>();
  let now = Date.parse("2027-01-01T00:00:00.000Z");
  const profiles = new AppConnectionProfiles({
    scope: { ownerId: "owner-1", agentId: "agent-1" },
    store: {
      listProfiles: async () => [...saved.values()],
      saveProfile: async ({ profile }) => {
        saved.set(profile.name, profile);
      },
    },
    fetchIcon: web.fetchIcon,
    now: () => new Date(now).toISOString(),
  });
  const logos = new ServiceLogos({
    profiles,
    chatApps: [new LineChatApp()],
    fetchIcon: web.fetchIcon,
    nowMs: () => now,
    waitMs,
  });
  return {
    ...web,
    logos,
    saved,
    later: (hours: number) => {
      now += hours * 3_600_000;
    },
  };
}

async function ask(h: Harness, client: PairedClient, body: unknown) {
  const response = await send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: "/api/device/v1/services/logo",
      body: JSON.stringify(body),
    }),
  );
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
}

const PICTURE = {
  logo: { light: expect.stringMatching(/^data:image\/png;base64,/u), dark: null },
  pending: false,
};

describe("any outside service shown in the app has its own sharp logo", () => {
  it("answers the phone for a chat app, a website and an app that is connected, and for nothing else", async () => {
    const s = setup({
      "https://line.me/": `<title>LINE</title>${ICON}`,
      "https://line.me/icon.svg": drawing("#06c755"),
      "https://maker.example/": ICON,
      "https://maker.example/icon.svg": drawing("#1677ff"),
    });
    s.saved.set("github", {
      name: "github",
      canChange: null,
      light: "data:image/png;base64,AAAA",
      dark: null,
      readAt: "2027-01-01T00:00:00.000Z",
    });
    const h = await harness({ serviceLogos: s.logos });
    const client = await pairAndConfirm(h);
    expect(await ask(h, client, { kind: "chat_app", name: "line" })).toEqual({
      status: 200,
      body: PICTURE,
    });
    expect(await ask(h, client, { kind: "site", host: "login.maker.example" })).toEqual({
      status: 200,
      body: PICTURE,
    });
    expect((await ask(h, client, { kind: "app", name: "github" })).body).toEqual({
      logo: { light: "data:image/png;base64,AAAA", dark: null },
      pending: false,
    });
    for (const unknown of [
      { kind: "chat_app", name: "nobody" },
      { kind: "app", name: "nobody" },
      { kind: "site", host: "nothing.example" },
    ])
      expect((await ask(h, client, unknown)).body).toEqual({ logo: null, pending: false });
    for (const wrong of [
      { kind: "site", host: "http://maker.example" },
      { kind: "site", name: "line" },
      { kind: "app", name: "line", host: "maker.example" },
      { kind: "file", name: "line" },
      {},
    ])
      expect((await ask(h, client, wrong)).status).toBe(400);
  });

  it("keeps a chat app's logo for next time, and never writes down which websites were asked about", async () => {
    const s = setup({
      "https://line.me/": ICON,
      "https://line.me/icon.svg": drawing("#06c755"),
      "https://maker.example/": ICON,
      "https://maker.example/icon.svg": drawing("#1677ff"),
    });
    await s.logos.read({ kind: "chat_app", name: "line" });
    await s.logos.read({ kind: "site", host: "maker.example" });
    expect([...s.saved.keys()]).toEqual(["chat_line"]);
    const first = s.asked.length;
    await s.logos.read({ kind: "chat_app", name: "line" });
    await s.logos.read({ kind: "site", host: "maker.example" });
    expect(s.asked.length).toBe(first);
    s.later(25);
    await s.logos.read({ kind: "site", host: "maker.example" });
    expect(s.asked.length).toBeGreaterThan(first);
  });

  it("says a slow website is still being read instead of saying it has no logo", async () => {
    const s = setup(
      { "https://maker.example/": ICON, "https://maker.example/icon.svg": drawing("#1677ff") },
      20,
    );
    const go = s.pause();
    const both = await Promise.all([
      s.logos.read({ kind: "site", host: "maker.example" }),
      s.logos.read({ kind: "site", host: "maker.example" }),
    ]);
    expect(both).toEqual([
      { logo: null, pending: true },
      { logo: null, pending: true },
    ]);
    go();
    await expect
      .poll(() => s.logos.read({ kind: "site", host: "maker.example" }), { timeout: 5_000 })
      .toEqual(PICTURE);
    expect(s.asked.filter((url) => url === "https://maker.example/icon.svg")).toHaveLength(1);
  });
});
