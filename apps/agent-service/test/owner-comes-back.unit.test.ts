import { DevicePresence } from "@himawari-agent/platform-node";
import { describe, expect, it } from "vitest";
import { WebPushPresence } from "../src/production-web-push.js";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 29) + seconds * 1_000).toISOString();

describe("用户是不是正看着、什么时候回来的", () => {
  const watched = () => {
    const macs = new DevicePresence();
    const presence = new WebPushPresence((clientId, now) =>
      macs.idle(clientId.replace("device:", ""), now, 300_000),
    );
    let came = 0;
    presence.whenOwnerComes(() => {
      came += 1;
    });
    return { macs, presence, came: () => came };
  };

  it("手机打开算回来一次，一直开着不重复算；关掉或断了联系再打开才又算一次", () => {
    const { presence, came } = watched();
    expect(presence.ownerLooking(at(0))).toBe(false);
    presence.beat("device:phone", true, at(0));
    presence.beat("device:phone", true, at(20));
    presence.beat("device:phone", true, at(40));
    expect(came()).toBe(1);
    presence.beat("device:phone", false, at(50));
    expect(presence.ownerLooking(at(50))).toBe(false);
    presence.beat("device:phone", true, at(60));
    expect(came()).toBe(2);
    expect(presence.ownerLooking(at(200))).toBe(false);
    presence.beat("device:phone", true, at(200));
    expect(came()).toBe(3);
  });

  it("反向：Mac 开着没人动不算在看，动了键盘鼠标才算回来", () => {
    const { macs, presence, came } = watched();
    macs.record("mac", Date.parse(at(0)));
    presence.beat("device:mac", true, at(400));
    presence.beat("device:mac", true, at(420));
    expect(presence.ownerLooking(at(420))).toBe(false);
    expect(came()).toBe(0);
    macs.record("mac", Date.parse(at(430)));
    presence.beat("device:mac", true, at(440));
    expect(came()).toBe(1);
    expect(presence.ownerLooking(at(440))).toBe(true);
  });
});
