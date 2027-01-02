import { readFileSync } from "node:fs";
import path from "node:path";
import {
  PHONE_ERRAND_ENDS,
  PHONE_ERRAND_READY,
  PHONE_ERRAND_STUCK,
  phoneErrandTold,
} from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { TOOL_RESULT_OFFER_OPTIONS_REJECTED } from "../../packages/prompt-catalog/src/inbox.ts";
import {
  TOOL_RESULT_PHONE_ERRAND_LEFT as LEFT,
  PHONE_ERRAND_EYE,
  TOOL_RESULT_PHONE_ERRAND_SAY as SAY,
  TOOL_RESULT_DEVICE_ACTION_USAGE_PHONE_APPS_LOOK_UP as USAGE,
} from "../../packages/prompt-catalog/src/phone-apps.ts";

const PHONE = path.resolve(
  import.meta.dirname,
  "../../clients/apple/Sources/HimawariCore/PhoneApps",
);

function casesOf(file: string, name: string): readonly string[] {
  const code = readFileSync(path.join(PHONE, file), "utf8");
  const body = code.split(`enum ${name}:`)[1]?.split("\n}")[0] ?? "";
  const cases = [...body.matchAll(/^ {4}case (\w+)$/gmu)].map((found) => found[1] as string);
  expect(cases.length).toBeGreaterThan(5);
  return cases;
}

const told = (done: Record<string, unknown>) =>
  phoneErrandTold({ done })["done"] as Record<string, string>;

describe("[ADR-0432] 手机说没办成时，聊天的模型看到的是平常的话", () => {
  it("App 会报的每一种停法、板子的每一种毛病，都换成了话，内部名一个不剩", () => {
    const ends = casesOf("PhoneErrand.swift", "PhoneErrandEnd");
    expect(ends.filter((end) => !(PHONE_ERRAND_ENDS as readonly string[]).includes(end))).toEqual(
      [],
    );
    const stops = [
      ...new Set([...PHONE_ERRAND_ENDS, ...PHONE_ERRAND_STUCK, "busy", "paused"]),
    ].filter((end) => end !== "finished" && end !== PHONE_ERRAND_READY);
    for (const stopped of stops) {
      const said = told({ stopped, steps: ["打开 App"] });
      expect(said["stopped"], stopped).toMatch(/\p{Script=Han}{3}/u);
      expect(said["stopped"], stopped).not.toContain("没有记下来");
      expect(JSON.stringify(said)).not.toContain(stopped);
      expect(said["steps"]).toEqual(["打开 App"]);
    }
    for (const why of casesOf("PhoneHandTrouble.swift", "PhoneHandProblem")) {
      const said = told({ stopped: "boardGone", why, steps: [] });
      expect(said["because"], why).toMatch(/\p{Script=Han}{3}/u);
      expect(said["because"], why).not.toContain("还不清楚");
      expect(JSON.stringify(said)).not.toContain(why);
    }
  });

  it("[I-270102-1z21] 一步都没做时说清什么都没动；画面断了说再说一遍就重来，不叫用户改设置、也不推回去让他自己点", () => {
    const said = told({ stopped: "noPictures", steps: [] });
    expect(said["steps"]).toContain("没有下单也没有付款");
    expect(said["stopped"]).toContain("再说一遍");
    expect(said["stopped"]).toContain("不用改任何设置");
    expect(USAGE.text).toContain("不把事情推回去叫用户自己到 App 里点");
  });

  it("[ADR-0453] 模型知道这一步会等到手机办完，不说结果晚点送来，也不替手机报进度", () => {
    expect(USAGE.text).toContain("一直等到手机办完才给结果");
    expect(USAGE.text).toContain("不用你报");
    expect(USAGE.text).toContain("用户说停，手机就停");
    expect(USAGE.text).not.toContain("晚一点送回来");
  });

  it("[ADR-0453] 共享一次就留着用，模型不再每次都叫用户去点共享", () => {
    expect(USAGE.text).toContain("一般只在头一次");
    expect(USAGE.text).not.toContain("用户要在手机上点一次系统的 Share Entire Screen");
  });

  it("[ADR-0453][I-270102-wtfv] 动手前答应的正好是这条路做得到的：一路办到付款页，付款和提交一样不答应", () => {
    expect(USAGE.text).toContain("加购物车、进结算页一路办到只差付款的那一页");
    expect(USAGE.text).toContain("付款、提交订单、充值");
    expect(USAGE.text).toContain("不要先答应这些");
    expect(USAGE.text).toContain("不要拆成先查再买两次");
    expect(PHONE_ERRAND_EYE.text).toContain("一路办到只差用户自己点付款的那一页");
  });

  it("[ADR-0453] 停在付款页时，聊天的模型看到的是办到哪、等用户付款，不是没办成", () => {
    const ready = {
      stopped: "ready_to_pay",
      words: "乙店冰美式 4.3 元，到店自取",
      steps: ["进结算页"],
    };
    expect(told(ready)).toEqual({
      ready: ready.words,
      steps: ready.steps,
      note: `${LEFT.text}${SAY.text}`,
    });
    expect(USAGE.text).toContain("别说已经买好");
  });

  it("[I-270102-wtfv] 只差最后一下时，结果里就写着这一下只能用户自己点、可能直接扣款，不答应替他点，也不叫他回话", () => {
    for (const stopped of [PHONE_ERRAND_READY, "might_commit"]) {
      const note = told({ stopped, words: "乙店冰美式 4.3 元" })["note"];
      expect(note, stopped).toContain("只能用户自己在手机上点");
      expect(note, stopped).toContain("可能直接扣款");
      expect(note, stopped).toContain("别叫他回话");
    }
    expect(PHONE_ERRAND_EYE.text).toContain("别写“点了就进付款页”");
    expect(TOOL_RESULT_OFFER_OPTIONS_REJECTED.text).toContain("别改成叫用户打字");
  });

  it("[I-270102-wtfv] 轮到用户的几种停法带着记号，别的停法和查到了的都不带", () => {
    const waits = [PHONE_ERRAND_READY, ...PHONE_ERRAND_STUCK, ...PHONE_ERRAND_ENDS].filter(
      (stopped) => phoneErrandTold({ done: { stopped } })["waits_for_user"] === true,
    );
    expect(new Set(waits)).toEqual(
      new Set([
        PHONE_ERRAND_READY,
        "might_commit",
        "needs_owner",
        "would_change",
        "ownerStopped",
        "ownerTouched",
      ]),
    );
    expect(phoneErrandTold({ done: { answer: "42 GB" } })).not.toHaveProperty("waits_for_user");
    expect(told({ stopped: "boardGone" })["note"]).toBe(SAY.text);
  });

  it("[I-270102-wtfv] 没看完的查找被退回来时，告诉模型自己接着做，别再换个说法做成按钮", () => {
    expect(TOOL_RESULT_OFFER_OPTIONS_REJECTED.text).toContain("用手机里的 App 查或买");
    expect(TOOL_RESULT_OFFER_OPTIONS_REJECTED.text).toContain("自己接着做");
  });

  it("只有真的量到手机没收到手指，才请用户看 Zoom", () => {
    const blamesZoom = PHONE_ERRAND_ENDS.filter((stopped) =>
      told({ stopped })["stopped"]?.includes("Zoom"),
    );
    expect(blamesZoom).toEqual(["touchNotFelt", "handOffAim"]);
    expect(told({ stopped: "homeIgnored" })["stopped"]).toContain("不用改任何设置");
  });

  it("只有板子听不懂才说要换程序；给模型的用法里一个内部名都没有", () => {
    const reasons = casesOf("PhoneHandTrouble.swift", "PhoneHandProblem");
    expect(
      reasons.filter((why) => told({ stopped: "boardGone", why })["because"]?.includes("换程序")),
    ).toEqual(["oldProgram"]);
    const names = [...reasons, ...casesOf("PhoneErrand.swift", "PhoneErrandEnd"), "handNotFelt"];
    expect(names.filter((name) => USAGE.text.includes(name))).toEqual([]);
  });

  it("[reverse] 没见过的名字不照抄，说没记下来；查到了的结果只多一句怎么说", () => {
    expect(told({ stopped: "brandNewEnd", why: "toString" })).toEqual({
      stopped: "停下了，原因没有记下来，不要猜",
      note: SAY.text,
    });
    expect(told({ stopped: "boardGone" })["because"]).toBe("为什么没连上还不清楚，不要猜");
    expect(told({ stopped: "paused", why: "homeIgnored" })["because"]).toContain("回主屏幕");
    const found = { done: { answer: "照片，42 GB", steps: [] }, other: 1 };
    expect(phoneErrandTold(found)).toEqual({
      done: { ...found.done, note: SAY.text },
      other: 1,
    });
    expect(phoneErrandTold({ error: "x" })).toEqual({ error: "x" });
  });

  it("[I-270103-8jcs] 灵动岛缩成小圆时用的是写字的那个，不是只有标志", () => {
    const widget = readFileSync(
      path.resolve(PHONE, "../../HimawariListenUI/PhoneErrandActivityWidget.swift"),
      "utf8",
    );
    expect(widget.split("minimal:")[1]?.split("}")[0]).toContain(
      "PhoneErrandTinyIsland(state: shown(context))",
    );
  });
});
