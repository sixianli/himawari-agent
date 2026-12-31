import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import type { GovernedActionIntent, RuntimeToolInvocation } from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import { ANY_PUBLIC_SITE } from "@himawari-agent/runtime-sandbox/computers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BROWSER_SITE_TARGET,
  browserToolDescriptors,
} from "../../apps/agent-service/src/production-browser-tools.js";
import {
  CALL_MS,
  call,
  computer,
  externalContent,
  installBrowserToolHarness,
  ownerSignedInTo,
  pending,
  pendingCount,
  resource,
  respond,
  Stopped,
  savedDownloads,
  use,
} from "../fixtures/browser-tool-harness.ts";
import { AGENT_ID, OWNER_ID, RUN_ID } from "../fixtures/sqlite-capability-invocation-fixture.js";

installBrowserToolHarness();

const SITE = "https://unreachable-site.invalid/";
const PICTURED = "http://pictured.invalid/";
const MEMBERS = "http://members.invalid/";
const CLUB = "http://club.invalid/";

let pageServer: Server;
let asked = 0;
let connected = 0;

beforeAll(async () => {
  pageServer = createServer((_request, response) => {
    asked += 1;
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "set-cookie": "member=yes; Max-Age=3600; Path=/",
    });
    response.end("<!doctype html><title>Members</title><p>Hello member</p>");
  });
  pageServer.on("connect", (request, socket) => {
    if (request.url?.startsWith(new URL(SITE).hostname)) connected += 1;
    socket.destroy();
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

function sessionOf(threadId: string): string {
  return createHash("sha256").update(threadId).digest("hex").slice(0, 32);
}

function inThread(invocation: RuntimeToolInvocation, threadId: string): RuntimeToolInvocation {
  return { ...invocation, context: { ...invocation.context, threadId } as never };
}

const properties = (descriptor: unknown) =>
  (descriptor as { parameters: { properties: Record<string, unknown> } }).parameters.properties;

async function openPublicly(invocation: RuntimeToolInvocation) {
  await use(invocation).catch((error: unknown) => {
    if (error instanceof Stopped) throw error;
  });
  const sent = computer.calls.at(-1);
  return JSON.parse(new TextDecoder().decode(sent?.stdin)) as {
    session: string;
  };
}

describe("browser tool in the owner's own computer", () => {
  it(
    "[ADR-0392] opens a site nobody signed in to without asking, asks before it uses one the owner is signed in to, and reads nothing there when the owner says no",
    async () => {
      const opened = await use(call("call:member-new", { action: "open", url: MEMBERS }));
      expect((opened.value as { text: string }).text).toContain("Hello member");
      expect(await pendingCount()).toBe(0);
      await use(call("call:club-new", { action: "open", url: CLUB }));
      await ownerSignedInTo("members.invalid", "club.invalid");
      const opening = call("call:member", { action: "open", url: MEMBERS });
      const before = asked;
      await expect(use(opening)).rejects.toBeInstanceOf(Stopped);
      const approval = await pending();
      expect(approval.display).toMatchObject({
        displayTitle: "用你登录着的 members.invalid",
      });
      expect(
        (approval.intentSnapshot as GovernedActionIntent).targets.filter(
          ({ type }) => type === BROWSER_SITE_TARGET,
        ),
      ).toEqual([{ type: BROWSER_SITE_TARGET, ref: "members.invalid" }]);
      await respond(approval, "denied");
      await expect(use(opening)).rejects.toBeInstanceOf(Stopped);
      expect(asked).toBe(before);
    },
    CALL_MS,
  );

  it(
    "[ADR-0392] asks once per site for a whole task, and again for another site",
    async () => {
      const opening = call("call:member-yes", { action: "open", url: MEMBERS });
      await expect(use(opening)).rejects.toBeInstanceOf(Stopped);
      await respond(await pending(), "approved");
      expect(((await use(opening)).value as { text: string }).text).toContain("Hello member");
      const read = await use(call("call:member-read", { action: "read" }));
      expect((read.value as { text: string }).text).toContain("Hello member");
      await use(call("call:elsewhere", { action: "open", url: "http://elsewhere.invalid/" }));
      await expect(
        use(call("call:member-again", { action: "open", url: MEMBERS })),
      ).resolves.toBeDefined();
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );

  it(
    "words the approval in the language the owner picked",
    async () => {
      const preferences = resource.repository.ownerPreferences();
      const current = await preferences.read({ ownerId: OWNER_ID, agentId: AGENT_ID });
      await preferences.write({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        name: current.name,
        locale: "en",
        accent: current.accent,
        theme: current.theme,
        modelRef: current.modelRef,
        thinkingLevel: current.thinkingLevel,
        expectedRevision: current.revision,
        now: new Date().toISOString(),
      });
      try {
        await expect(
          use(call("call:english", { action: "open", url: CLUB })),
        ).rejects.toBeInstanceOf(Stopped);
        const approval = await pending();
        expect(approval.display).toMatchObject({
          displayTitle: "Use club.invalid, where you are signed in",
        });
        await respond(approval, "denied");
      } finally {
        const latest = await preferences.read({ ownerId: OWNER_ID, agentId: AGENT_ID });
        await preferences.write({
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          name: latest.name,
          locale: null,
          accent: latest.accent,
          theme: latest.theme,
          modelRef: latest.modelRef,
          thinkingLevel: latest.thinkingLevel,
          expectedRevision: latest.revision,
          now: new Date().toISOString(),
        });
      }
    },
    CALL_MS,
  );

  it(
    "hands the screenshot to a model that can see images and only a note to one that cannot",
    async () => {
      await use(call("call:shot-open", { action: "open", url: PICTURED }));
      const seen = await use(
        call("call:shot-image", { action: "screenshot" }, "model-with-images"),
      );
      expect(seen.images?.[0]?.mimeType).toBe("image/png");
      expect(
        Buffer.from(seen.images?.[0]?.data ?? "", "base64")
          .subarray(1, 4)
          .toString(),
      ).toBe("PNG");
      const blind = await use(call("call:shot-text", { action: "screenshot" }));
      expect(blind.images).toBeUndefined();
      expect(blind.value).toMatchObject({ note: expect.stringContaining("read") });
    },
    CALL_MS * 2,
  );

  it(
    "[I-261224-ugnp] leaves a page that did not open alone, because Chromium trying it again by itself stops the page from ever being drawn",
    async () => {
      const before = connected;
      await openPublicly(call("call:unopened", { action: "open", url: SITE }));
      const tried = connected;
      expect(tried).toBeGreaterThan(before);
      await delay(2_500);
      expect(connected).toBe(tried);
    },
    CALL_MS,
  );

  it(
    "[I-261224-ugnp] says at once that a page that did not open has no picture, because Chromium sometimes never draws its own error page",
    async () => {
      await openPublicly(call("call:unopened-shot", { action: "open", url: SITE }));
      await expect(
        use(call("call:no-picture", { action: "screenshot", send: true })),
      ).rejects.toMatchObject({
        code: "BROWSER_NAVIGATION_FAILED",
        detail: expect.stringContaining("no picture"),
      });
    },
    CALL_MS,
  );

  it(
    "puts a screenshot the user asked for under the answer, and says so when the user cannot see one",
    async () => {
      savedDownloads.length = 0;
      await use(call("call:shown-open", { action: "open", url: PICTURED }));
      const looked = await use(call("call:only-looked", { action: "screenshot" }));
      expect(savedDownloads).toEqual([]);
      expect(looked.value).toMatchObject({ note: expect.stringContaining("用户那边没有") });
      for (const model of ["model-with-images", undefined]) {
        savedDownloads.length = 0;
        const shown = await use(
          call(`call:shown-${model}`, { action: "screenshot", send: true }, model),
        );
        expect(savedDownloads).toHaveLength(1);
        const [picture] = savedDownloads;
        expect(picture?.name).toMatch(/\.png$/);
        expect(
          Buffer.from(picture?.bytes ?? [])
            .subarray(1, 4)
            .toString(),
        ).toBe("PNG");
        expect(shown.value).toMatchObject({
          files: [{ name: picture?.name, saved: `saved ${picture?.name}` }],
          note: expect.stringContaining("放在你这条回答下面"),
        });
        expect(JSON.stringify(shown.value)).not.toContain("用户那边没有");
      }
    },
    CALL_MS * 3,
  );

  it(
    "closes the page without asking or opening anything, whether or not one is open",
    async () => {
      const closing = (id: string) => use(call(id, { action: "close" }));
      await openPublicly(call("call:close-open", { action: "open", url: SITE }));
      const [before, cards] = [asked, await pendingCount()];
      expect((await closing("call:close-1")).value).toMatchObject({ outcome: "closed" });
      expect((await closing("call:close-2")).value).toMatchObject({ outcome: "closed" });
      expect(asked).toBe(before);
      expect(await pendingCount()).toBe(cards);
    },
    CALL_MS * 2,
  );

  it(
    "keeps a picture of the page after each step for the steps page without giving it to the model",
    async () => {
      const step = await use(call("call:step-picture", { action: "read" }));
      expect(step.images).toBeUndefined();
      expect(step.displayImages?.[0]?.mimeType).toBe("image/jpeg");
      expect(
        Buffer.from(step.displayImages?.[0]?.data ?? "", "base64")
          .subarray(0, 3)
          .toString("hex"),
      ).toBe("ffd8ff");
      expect(JSON.stringify(step.value)).not.toContain(step.displayImages?.[0]?.data ?? "");
      const sent = JSON.parse(new TextDecoder().decode(computer.calls.at(-1)?.stdin)) as {
        stepImageQuality?: number;
      };
      expect(sent.stepImageQuality).toBe(50);
    },
    CALL_MS,
  );

  it("rejects arguments that do not belong to the action without touching the computer", async () => {
    const before = computer.calls.length;
    for (const args of [
      { action: "open", url: "file:///etc/passwd" },
      { action: "click" },
      { action: "read", url: "https://example.com/" },
      { action: "delete" },
      { action: "screenshot", show: true },
      { action: "screenshot", send: "yes" },
      { action: "read", send: true },
      { action: "open", where: "phone", url: "https://example.com/" },
      { action: "read", where: "mac" },
    ])
      await expect(use(call(`call:invalid:${JSON.stringify(args)}`, args))).rejects.toMatchObject({
        code: "BROWSER_INPUT_INVALID",
      });
    expect(computer.calls.length).toBe(before);
  });

  it(
    "[ADR-0392] is one browser for every conversation, reaches every public site, and still takes the arguments an older conversation knows",
    async () => {
      await externalContent.mark(createRunId(RUN_ID), "browser_page");
      const before = computer.calls.length;
      const opened = () =>
        computer.calls
          .slice(before)
          .filter(({ stdin }) => JSON.parse(new TextDecoder().decode(stdin)).action === "open");
      const old = { action: "open", browser: "owner", hosts: ["*"], url: SITE };
      const first = await openPublicly(call("call:one-open", old));
      const other = await openPublicly(
        inThread(call("call:one-other", { action: "open", url: SITE }), "thread-other-task"),
      );
      expect(await pendingCount()).toBe(0);
      expect(opened().map(({ allowedDomains }) => allowedDomains)).toEqual([
        [ANY_PUBLIC_SITE],
        [ANY_PUBLIC_SITE],
      ]);
      expect(first).toMatchObject({ session: sessionOf("thread-capability-invocation") });
      expect(first).not.toHaveProperty("profile");
      expect(other).toMatchObject({ session: sessionOf("thread-other-task") });
    },
    CALL_MS * 2,
  );

  it("tells the model to read pages with web_fetch first, because a background task that needs a signed-in site would stall until the owner answers", () => {
    const description = browserToolDescriptors().find(({ name }) => name === "browser");
    const text = description && "description" in description ? description.description : "";
    expect(text).toContain("只是查资料、读网页文字时先用 web_fetch");
    expect(text).toContain("web_fetch 读不到");
    expect(text).toContain("能不用登录就办成的就不用登录着的网站");
  });

  it("tells the model the browser runs in the user's cloud computer, where sites the user signed in to on the phone or Mac are not signed in (ADR 0330)", () => {
    const descriptor = browserToolDescriptors().find(({ name }) => name === "browser");
    const text = descriptor && "description" in descriptor ? descriptor.description : "";
    expect(text).toContain("不是用户的 iPhone 或 Mac");
    expect(text).toContain("这里都没有登录");
    expect(text).not.toContain("用户自己的电脑");
    expect(text).toContain("只有一个浏览器，用户和你共用");
    expect(Object.keys(properties(descriptor))).not.toContain("browser");
    expect(Object.keys(properties(descriptor))).not.toContain("hosts");
  });

  it("[ADR-0383] tells the model the browser opens every public site, asks with one full card only before steps with consequences, and hands a captcha over instead of passing it", () => {
    const descriptor = browserToolDescriptors().find(({ name }) => name === "browser");
    const text = descriptor && "description" in descriptor ? descriptor.description : "";
    expect(text).toContain("能打开所有公网网站");
    expect(text).toContain("没有后果的操作（搜索、翻页、选日期、关弹窗、播放）都直接做");
    expect(text).toContain("用户点一次同意，就把 entries 填好、按 ref 指的按钮提交，中间不再问");
    expect(text).toContain("当场付款的最后一步用 pay");
    expect(text).toContain(
      "还有用用户的名义单独注册账号、单独接受服务条款，都用 hand_over 请用户接手",
    );
    expect(text).toContain("一张表有好几格时用 fill 一次填完");
    expect(text).not.toContain("点按钮、输入、按键时系统会先请用户同意");
    expect(text).toContain("人机验证不要自己去过");
    expect(text).toContain("web_search");
  });

  it("[ADR-0330] tells the model hand_over can name the block the owner has to handle, so the phone zooms there", () => {
    const descriptor = browserToolDescriptors().find(({ name }) => name === "browser");
    const whole = JSON.stringify(descriptor);
    expect(whole).toContain(
      "hand_over 请用户接手这个浏览器，reason 写为什么，ref 可以指出要用户处理的那一块",
    );
    expect(whole).toContain("hand_over 也可以填：要用户处理的那一块");
    expect(whole).toContain("用户手机上的画面会先放大到那里");
  });

  it("[I-261222-2kpb] tells the model the owner can watch and drive the browser on the phone, so it asks the owner to take over instead of saying the page is out of reach", () => {
    const whole = JSON.stringify(browserToolDescriptors());
    expect(whole).toContain("用户想自己看、自己点这个浏览器里的网页时");
    expect(whole).toContain("用户能在手机上的 Himawari 里看到它的实时画面");
    expect(whole).toContain("不要说用户看不到或点不了");
    expect(whole).toContain("前面对话里你说过用户看不到、点不了的，以这里为准");
    expect(whole).toContain("替用户操作时，不要请用户接手");
  });

  it("[I-261222-2kpb] tells the model the phone shows the browser even when a page would not open", () => {
    const whole = JSON.stringify(browserToolDescriptors());
    expect(whole).toContain("用户在手机上的 Himawari 里能看到这个浏览器的实时画面");
    expect(whole).toContain("包括网页没打开、打开失败时，不要说用户在手机上看不到它");
  });

  it("[I-261224-aqrx] tells the model to hand over at once when a page asks for a person in the middle of an errand", () => {
    const whole = JSON.stringify(browserToolDescriptors());
    expect(whole).toMatch(/不要请用户接手。做到一半网页跳出人机验证.*是例外：当场就用 hand_over/u);
    expect(whole).toContain("不要先在对话里问要不要接手");
    expect(whole).toContain("前面的对话或摘要写着改用别的办法的，也以这里为准");
  });

  it("tells the model to leave the owner's screen alone when the owner wants an answer rather than the page", () => {
    const browser = browserToolDescriptors().find(({ name }) => name === "browser");
    const { show } = (
      browser as unknown as { parameters: { properties: { show: { description: string } } } }
    ).parameters.properties;
    expect(show.description).toMatch(/只是要网页，想自己看、自己用时填 true.*不填/u);
    expect(show.description).toContain("还要你告诉什么、去查、去办、去填时不填");
    expect(show.description).toContain("说了“用浏览器打开”也不填");
  });
});
