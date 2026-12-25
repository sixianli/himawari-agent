import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import type { GovernedActionIntent, RuntimeToolInvocation } from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import { ANY_PUBLIC_SITE } from "@himawari-agent/runtime-sandbox/computers";
import { describe, expect, it } from "vitest";
import {
  BROWSER_SITE_TARGET,
  browserToolDescriptors,
} from "../../apps/agent-service/src/production-browser-tools.js";
import {
  CALL_MS,
  call,
  computer,
  externalContent,
  home,
  installBrowserToolHarness,
  pending,
  pendingCount,
  resource,
  respond,
  Stopped,
  use,
} from "../fixtures/browser-tool-harness.ts";
import { AGENT_ID, OWNER_ID, RUN_ID } from "../fixtures/sqlite-capability-invocation-fixture.js";

installBrowserToolHarness();

const SITE = "https://unreachable-site.invalid/";
const KEPT_PROFILE = () => path.join(home, ".himawari/browser/public-kept");

function sessionOf(threadId: string): string {
  return createHash("sha256").update(threadId).digest("hex").slice(0, 32);
}

function inThread(invocation: RuntimeToolInvocation, threadId: string): RuntimeToolInvocation {
  return { ...invocation, context: { ...invocation.context, threadId } as never };
}

async function openPublicly(invocation: RuntimeToolInvocation) {
  await use(invocation).catch((error: unknown) => {
    if (error instanceof Stopped) throw error;
  });
  const sent = computer.calls.at(-1);
  return JSON.parse(new TextDecoder().decode(sent?.stdin)) as {
    profile?: string;
    session: string;
  };
}

describe("browser tool in the owner's own computer", () => {
  it(
    "asks the owner before the first visit to a site and opens nothing when the owner says no",
    async () => {
      const before = computer.calls.length;
      await expect(
        use(call("call:denied", { action: "open", browser: "owner", url: "https://example.org/" })),
      ).rejects.toBeInstanceOf(Stopped);
      const approval = await pending();
      expect(approval.display).toMatchObject({ displayTitle: "用浏览器访问 example.org" });
      expect(
        (approval.intentSnapshot as GovernedActionIntent).targets.filter(
          ({ type }) => type === BROWSER_SITE_TARGET,
        ),
      ).toEqual([{ type: BROWSER_SITE_TARGET, ref: "example.org" }]);
      await respond(approval, "denied");
      await expect(
        use(call("call:denied", { action: "open", browser: "owner", url: "https://example.org/" })),
      ).rejects.toBeInstanceOf(Stopped);
      expect(computer.calls.length).toBe(before);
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
          use(
            call("call:english", { action: "open", browser: "owner", url: "https://example.net/" }),
          ),
        ).rejects.toBeInstanceOf(Stopped);
        const approval = await pending();
        expect(approval.display).toMatchObject({ displayTitle: "Use the browser on example.net" });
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
      await openPublicly(call("call:shot-open", { action: "open", url: SITE }));
      const seen = await use(
        call("call:shot-image", { action: "screenshot" }, "model-with-images"),
      );
      expect(seen.images?.[0]?.mimeType).toBe("image/png");
      expect(
        Buffer.from(seen.images?.[0]?.data ?? "", "base64")
          .subarray(1, 4)
          .toString(),
      ).toBe("PNG");
      expect(computer.calls.at(-1)?.allowedDomains).toEqual([]);
      const blind = await use(call("call:shot-text", { action: "screenshot" }));
      expect(blind.images).toBeUndefined();
      expect(blind.value).toMatchObject({ note: expect.stringContaining("read") });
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
      { action: "open", url: "https://example.com/", hosts: ["not a host"] },
      { action: "open", browser: "owner", url: "https://example.com/", hosts: ["*"] },
      { action: "click" },
      { action: "read", url: "https://example.com/" },
      { action: "delete" },
      { action: "open", browser: "guest", url: "https://example.com/" },
      {
        action: "sign_in",
        browser: "public",
        item: "item-1",
        fields: { password: "e1" },
        purpose: "登录",
      },
    ])
      await expect(use(call(`call:invalid:${JSON.stringify(args)}`, args))).rejects.toMatchObject({
        code: "BROWSER_INPUT_INVALID",
      });
    expect(computer.calls.length).toBe(before);
  });

  it(
    "[ADR-0350] opens a site in the no-login public browser without asking the owner, lets it reach every public site, and keeps what it holds when the computer turns off",
    async () => {
      await externalContent.mark(createRunId(RUN_ID), "browser_page");
      const before = computer.calls.length;
      const opened = () =>
        computer.calls
          .slice(before)
          .filter(({ stdin }) => JSON.parse(new TextDecoder().decode(stdin)).action === "open");
      const first = await openPublicly(call("call:public-open", { action: "open", url: SITE }));
      const other = await openPublicly(
        inThread(call("call:public-other", { action: "open", url: SITE }), "thread-other-task"),
      );
      expect(await pendingCount()).toBe(0);
      expect(opened().map(({ allowedDomains }) => allowedDomains)).toEqual([
        [ANY_PUBLIC_SITE],
        [ANY_PUBLIC_SITE],
      ]);
      expect(first).toMatchObject({
        profile: "public",
        session: sessionOf("thread-capability-invocation"),
      });
      expect(other).toMatchObject({ profile: "public", session: sessionOf("thread-other-task") });
      expect(existsSync(KEPT_PROFILE())).toBe(true);
      await computer.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
      expect(existsSync(KEPT_PROFILE())).toBe(true);
    },
    CALL_MS * 2,
  );

  it(
    "still asks before the owner's own browser, which carries the owner's sign-ins, opens a new site",
    async () => {
      await expect(
        use(call("call:owner-open", { action: "open", browser: "owner", url: SITE })),
      ).rejects.toBeInstanceOf(Stopped);
      const approval = await pending();
      expect(approval.display).toMatchObject({
        displayTitle: "用浏览器访问 unreachable-site.invalid",
      });
      await respond(approval, "denied");
    },
    CALL_MS,
  );

  it("tells the model to read pages with web_fetch first, because every new site here waits for the owner to approve and a background task would stall", () => {
    const description = browserToolDescriptors().find(({ name }) => name === "browser");
    const text = description && "description" in description ? description.description : "";
    expect(text).toContain("只是查资料、读网页文字时先用 web_fetch");
    expect(text).toContain("web_fetch 读不到");
  });

  it("tells the model the browser runs in the user's cloud computer, where sites the user signed in to on the phone or Mac are not signed in (ADR 0330)", () => {
    const descriptor = browserToolDescriptors().find(({ name }) => name === "browser");
    const text = descriptor && "description" in descriptor ? descriptor.description : "";
    expect(text).toContain("不是用户的 iPhone 或 Mac");
    expect(text).toContain("这里都没有登录");
    expect(text).not.toContain("用户自己的电脑");
    expect(JSON.stringify(descriptor)).toContain("owner 是云端电脑里专给用户用的浏览器");
  });

  it("[ADR-0383] tells the model the public browser opens every public site, asks with one full card only before steps with consequences, and hands a captcha over instead of passing it", () => {
    const descriptor = browserToolDescriptors().find(({ name }) => name === "browser");
    const text = descriptor && "description" in descriptor ? descriptor.description : "";
    const whole = JSON.stringify(descriptor);
    expect(text).toContain("能打开所有公网网站");
    expect(text).toContain("没有后果的（搜索、翻页、选日期、关弹窗、播放）直接做");
    expect(text).toContain("用户点一次同意，就把 entries 填好、按 ref 指的按钮提交，中间不再问");
    expect(text).toContain("最后付款、单独注册账号、单独接受服务条款由用户自己做");
    expect(text).toContain("一张表有好几格时用 fill 一次填完");
    expect(text).not.toContain("点按钮、输入、按键时系统会先请用户同意");
    expect(text).toContain("公开浏览器碰到验证码");
    expect(text).toContain("web_search");
    expect(whole).toContain("只用于 owner：open 时一起打开的其他网址主机名");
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
    expect(whole).toContain("用户在手机上的 Himawari 里都能看到实时画面");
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
