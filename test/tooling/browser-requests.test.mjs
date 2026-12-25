import { describe, expect, it } from "vitest";
import {
  linkSecrets,
  maskSecrets,
  validateLiveInput,
  validateLiveRequest,
  validateRequest,
} from "../../packages/runtime-sandbox/computer-image/himawari-browser.mjs";

const common = {
  profile: "public",
  session: "a".repeat(32),
  timeoutMs: 60_000,
  navigationTimeoutMs: 30_000,
  actionTimeoutMs: 10_000,
  settleMs: 500,
  maxTextChars: 8_000,
};
const opening = {
  ...common,
  action: "open",
  url: "https://example.com/",
  slowAfterMs: 8_000,
  reopenAfterMs: 20_000,
  giveUpAfterMs: 20_001,
};
const refused = (detail) => expect.objectContaining({ code: "BROWSER_INPUT_INVALID", detail });

describe("[ADR-0392] what the browser in the computer accepts", () => {
  it("opens a page when it knows when to call it slow, open it again and give up", () => {
    expect(validateRequest(opening)).toEqual(opening);
  });

  it("refuses to open a page it would give up on before opening it again", () => {
    expect(() => validateRequest({ ...opening, giveUpAfterMs: 20_000 })).toThrow(
      refused("giveUpAfterMs"),
    );
  });

  it("refuses to open a page without the time after which it counts as slow", () => {
    const { slowAfterMs, ...rest } = opening;
    expect(slowAfterMs).toBe(8_000);
    expect(() => validateRequest(rest)).toThrow(refused("slowAfterMs"));
  });

  it("asks the owner only when told whether Himawari is waiting", () => {
    const asking = { ...common, action: "ask_owner", waiting: true };
    expect(validateRequest(asking)).toEqual(asking);
    expect(() => validateRequest({ ...common, action: "ask_owner" })).toThrow(refused("waiting"));
  });

  it("[I-261223-xkg9] takes the job that is acting and the finished one it goes on from, and refuses a name that is no job", () => {
    const acting = { ...common, action: "read", run: "run-later", follows: "run-earlier" };
    expect(validateRequest(acting)).toEqual(acting);
    expect(() => validateRequest({ ...acting, run: "" })).toThrow(refused("run"));
    expect(() => validateRequest({ ...acting, follows: 7 })).toThrow(refused("follows"));
  });

  it("[I-261223-xkg9] lists the tabs of one conversation only", () => {
    const listing = { ...common, action: "tabs", task: "b".repeat(32) };
    expect(validateRequest(listing)).toEqual(listing);
    expect(() => validateRequest({ ...listing, task: undefined })).toThrow(refused("task"));
    expect(() => validateRequest({ ...listing, task: "every" })).toThrow(refused("task"));
  });

  it("[ADR-0381] clears one site or everything the signed-out browser kept, and never everything of the owner's own", () => {
    const { session, ...anyone } = common;
    expect(session).toBeTruthy();
    const one = { ...anyone, action: "sign_out", host: "shop.example.com", keepMs: 1_000 };
    expect(validateRequest(one)).toEqual(one);
    const all = { ...anyone, action: "sign_out", everything: true };
    expect(validateRequest(all)).toEqual(all);
    expect(() => validateRequest({ ...all, profile: "owner" })).toThrow(refused("host"));
    expect(() => validateRequest({ ...anyone, action: "sign_out" })).toThrow(refused("host"));
    expect(() => validateRequest({ ...one, keepMs: 0 })).toThrow(refused("keepMs"));
  });

  it("[ADR-0381] opens the page of a card for the phone only when told which job left it", () => {
    const { profile, session, ...limits } = common;
    const { action, ...page } = opening;
    expect(action).toBe("open");
    const looking = {
      profile,
      session,
      maxWidth: 640,
      maxHeight: 480,
      quality: 50,
      controlLimitMs: 600_000,
      controlWarnMs: 60_000,
      open: { ...limits, ...page, run: "run-left" },
    };
    expect(validateLiveRequest(looking)).toEqual(looking);
    const { run, ...nobody } = looking.open;
    expect(run).toBe("run-left");
    expect(() => validateLiveRequest({ ...looking, open: nobody })).toThrow(refused("run"));
    expect(() =>
      validateLiveRequest({ ...looking, open: { ...looking.open, url: "file:///etc/passwd" } }),
    ).toThrow(refused("url"));
  });

  it("lets the phone ask for the page again, and refuses a message it does not know", () => {
    expect(validateLiveInput({ type: "again" })).toEqual({ type: "again" });
    expect(() => validateLiveInput({ type: "refresh" })).toThrow(refused("type"));
  });

  const phone = { width: 390, height: 700, scale: 3, mobile: true };

  it("turns the page into the shape of the owner's phone, or of a desk when the owner asks", () => {
    for (const desk of [false, true]) {
      const shaping = { type: "shape", screen: phone, desk };
      expect(validateLiveInput(shaping)).toEqual(shaping);
    }
  });

  it("refuses a shape no screen has, and one that does not say which of the two it wants", () => {
    const shaping = { type: "shape", screen: phone, desk: false };
    expect(() => validateLiveInput({ ...shaping, screen: { ...phone, width: 0 } })).toThrow(
      refused("screen"),
    );
    expect(() => validateLiveInput({ ...shaping, screen: undefined })).toThrow(refused("screen"));
    expect(() => validateLiveInput({ ...shaping, desk: undefined })).toThrow(refused("desk"));
  });

  it("[ADR-0382] opens a link from a letter as a secret only in Himawari's own browser and only over https", () => {
    const confirming = { ...opening, profile: "himawari", session: undefined, secret: true };
    expect(validateRequest(confirming)).toEqual(confirming);
    expect(() => validateRequest({ ...opening, secret: true })).toThrow(refused("secret"));
    expect(() => validateRequest({ ...confirming, profile: "owner" })).toThrow(refused("secret"));
    expect(() => validateRequest({ ...confirming, url: "http://example.com/" })).toThrow(
      refused("secret"),
    );
  });

  it("[ADR-0382] keeps the owner's signed-in sites out of reach of Himawari's own browser", () => {
    const listing = { ...common, action: "sites", session: undefined };
    expect(validateRequest({ ...listing, profile: "owner" })).toMatchObject({ action: "sites" });
    expect(() => validateRequest({ ...listing, profile: "himawari" })).toThrow(refused("profile"));
  });

  it("[ADR-0382] hides every telling part of a link from a letter, and leaves ordinary words alone", () => {
    const link = "https://shop.example/confirm/a1b2c3d4e5?token=Qx81mZ&lang=ja";
    const hidden = linkSecrets(link);
    expect(maskSecrets("open a1b2c3d4e5 with Qx81mZ", hidden)).toBe("open [hidden] with [hidden]");
    expect(maskSecrets("please confirm at shop.example, lang ja", hidden)).toBe(
      "please confirm at shop.example, lang ja",
    );
  });
});
