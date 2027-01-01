import { expect, it } from "vitest";
import {
  harness,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";

const AT = "2027-01-02T03:04:05.000Z";

async function phone() {
  const h = await harness();
  const client = await pairAndConfirm(h);
  return {
    h,
    client,
    tells: async (body: unknown) =>
      (
        await send(
          h,
          signedRequest(h, client, {
            method: "POST",
            path: "/api/device/v1/standby/facts",
            body: JSON.stringify(body),
          }),
        )
      ).statusCode,
    kept: () => h.warnings.filter((warning) => warning.event === "device.standby"),
    close: async () => {
      await h.app.close();
      await h.repository.close();
      await removeDeviceHarnessDirectories();
    },
  };
}

it("[ADR-0444-D10] the numbers the phone keeps about standby reach the service log, one line each", async () => {
  const { client, tells, kept, close } = await phone();
  const facts = [
    {
      at: AT,
      what: "woke",
      mic: "phone",
      ears: false,
      confidence: 912,
      muffled: -18,
      chimeMs: 210,
    },
    { at: AT, what: "nearly", mic: "headset", ears: true, confidence: 430 },
    { at: AT, what: "hour", listenedSeconds: 3600, judgedSeconds: 240, batteryPermille: 17 },
    { at: AT, what: "interrupted", why: "phone_call", locked: true },
  ];
  expect(await tells({ facts })).toBe(200);
  expect(kept()).toEqual(
    facts.map((fact) => ({ ...fact, event: "device.standby", deviceId: client.deviceId })),
  );
  await close();
});

it("[ADR-0444-D2] REVERSE: words or sound cannot be sent along; only the named numbers are taken", async () => {
  const { tells, kept, close } = await phone();
  for (const body of [
    { facts: [] },
    { facts: [{ at: AT, what: "woke", words: "明天几点开会" }] },
    { facts: [{ at: AT, what: "woke", sound: "UklGRg==" }] },
    { facts: [{ at: AT, what: "interrupted", why: "他在说话" }] },
    { facts: [{ at: AT, what: "woke", confidence: 1001 }] },
    { facts: [{ at: AT, what: "hour" }], note: "x" },
    { facts: Array.from({ length: 201 }, () => ({ at: AT, what: "hour" })) },
  ])
    expect(await tells(body), JSON.stringify(body).slice(0, 80)).toBe(400);
  expect(kept()).toEqual([]);
  await close();
});
