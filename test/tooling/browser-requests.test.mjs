import { describe, expect, it } from "vitest";
import {
  linkSecrets,
  maskSecrets,
  validateLiveInput,
  validateLiveRequest,
  validateRequest,
} from "../../packages/runtime-sandbox/computer-image/himawari-browser.mjs";

const common = {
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

  it("[ADR-0415] says a card waits only when it asks the owner, and only by saying so", () => {
    const card = { ...common, action: "ask_owner", waiting: true, approval: true };
    expect(validateRequest(card)).toEqual(card);
    expect(() => validateRequest({ ...card, approval: false })).toThrow(refused("approval"));
    expect(() => validateRequest({ ...common, action: "read", approval: true })).toThrow(
      refused("approval"),
    );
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

  it("[ADR-0381] clears one site or everything kept from sites the owner is not signed in to, and asks which when neither is said", () => {
    const { session, ...anyone } = common;
    expect(session).toBeTruthy();
    const one = { ...anyone, action: "sign_out", host: "shop.example.com", keepMs: 1_000 };
    expect(validateRequest(one)).toEqual(one);
    const all = { ...anyone, action: "sign_out", everything: true };
    expect(validateRequest(all)).toEqual(all);
    expect(() => validateRequest({ ...anyone, action: "sign_out" })).toThrow(refused("host"));
    expect(() => validateRequest({ ...one, keepMs: 0 })).toThrow(refused("keepMs"));
  });

  it("[ADR-0381] opens the page of a card for the phone only when told which job left it", () => {
    const { session, ...limits } = common;
    const { action, ...page } = opening;
    expect(action).toBe("open");
    const looking = {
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

  it("presses a pay button only when told what was read on the page before", () => {
    const checking = { ...common, action: "pay_check", ref: "e3", quotes: ["合計 ¥3,480"] };
    const paying = {
      ...checking,
      action: "pay",
      payment: { url: "https://mame.example/", button: "button" },
    };
    expect(validateRequest(checking)).toEqual(checking);
    expect(validateRequest(paying)).toEqual(paying);
    for (const broken of [
      { ...checking, action: "pay" },
      { ...paying, payment: [] },
      { ...paying, payment: { url: "https://mame.example/" } },
      { ...paying, quotes: [] },
      { ...paying, quotes: [" "] },
    ])
      expect(() => validateRequest(broken)).toThrow(refused("pay"));
    expect(() => validateRequest({ ...checking, ref: "d1" })).toThrow(refused("pay_check"));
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

  it("[ADR-0382] opens a link from a letter as a secret only on Himawari's own side and only over https", () => {
    const confirming = { ...opening, own: true, secret: true };
    expect(validateRequest(confirming)).toEqual(confirming);
    expect(() => validateRequest({ ...opening, secret: true })).toThrow(refused("secret"));
    expect(() => validateRequest({ ...confirming, url: "http://example.com/" })).toThrow(
      refused("secret"),
    );
  });

  it("[ADR-0382] keeps the owner's signed-in sites out of reach of Himawari's own side, and wants a tab named for it", () => {
    const listing = { ...common, action: "sites", session: undefined };
    expect(validateRequest(listing)).toMatchObject({ action: "sites" });
    expect(() => validateRequest({ ...listing, own: true })).toThrow(refused("own"));
    expect(() => validateRequest({ ...opening, own: true, session: undefined })).toThrow(
      refused("own"),
    );
    expect(() => validateRequest({ ...opening, own: "yes" })).toThrow(refused("own"));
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
