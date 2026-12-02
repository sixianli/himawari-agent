import { describe, expect, it } from "vitest";
import {
  legacySharedPlace,
  presentLegacySharedPlaces,
  sharedPlaceTag,
} from "../src/legacy-shared-places.js";

const sent = "Chiyoda, Tokyo, Japan\nlat 35.68123, lon 139.76712 (±12 m)\n2026-11-29T08:15:02Z";

describe("legacy shared places", () => {
  it("reads back the location text the old app uploaded as a file", () => {
    expect(legacySharedPlace(sent)).toEqual({
      latitude: 35.68123,
      longitude: 139.76712,
      accuracy: 12,
      address: "Chiyoda, Tokyo, Japan",
    });
    expect(legacySharedPlace("lat -33.86882, lon 151.20929 (±-1 m)\n2026-11-29T08:15:02Z")).toEqual(
      {
        latitude: -33.86882,
        longitude: 151.20929,
        accuracy: null,
        address: null,
      },
    );
  });

  it("leaves any other text alone, including a note that only mentions coordinates", () => {
    for (const text of [
      "我现在的位置",
      "明天去这里\nlat 35.68123, lon 139.76712 (±12 m)\n2026-11-29T08:15:02Z\n记得带伞",
      "lat 95.00000, lon 139.76712 (±12 m)\n2026-11-29T08:15:02Z",
      "Tokyo\nlat 35.68123, lon 139.76712 (±12 m)\nyesterday",
      "lat 35.68, lon 139.76 (±12 m)\n2026-11-29T08:15:02Z",
    ])
      expect(legacySharedPlace(text)).toBeNull();
  });

  it("writes the same place tag the app writes", () => {
    expect(
      sharedPlaceTag({ latitude: 35.68123, longitude: 139.76712, accuracy: 12, address: "Tokyo" }),
    ).toBe('<place lat="35.68123" lon="139.76712" accuracy="12" address="Tokyo"/>');
  });

  it("turns only the location file tag of a message into a place tag", async () => {
    const message = [
      "我在这",
      '<file name="我现在的位置" ref="r-place" bytes="88" kind="text"/>',
      '<file name="我现在的位置" ref="r-note" bytes="12" kind="text"/>',
      '<file name="photo.jpg" ref="r-photo" bytes="2000" kind="image"/>',
    ].join("\n\n");
    const contents: Record<string, string> = { "r-place": sent, "r-note": "我现在的位置是公司" };
    const shown = await presentLegacySharedPlaces(message, async (ref) => contents[ref] ?? null);
    expect(shown.split("\n\n")).toEqual([
      "我在这",
      '<place lat="35.68123" lon="139.76712" accuracy="12" address="Chiyoda, Tokyo, Japan"/>',
      '<file name="我现在的位置" ref="r-note" bytes="12" kind="text"/>',
      '<file name="photo.jpg" ref="r-photo" bytes="2000" kind="image"/>',
    ]);
  });

  it("keeps the file tag when its content cannot be read", async () => {
    const message = '<file name="我现在的位置" ref="r-gone" bytes="88" kind="text"/>';
    await expect(
      presentLegacySharedPlaces(message, async () => {
        throw new Error("PAYLOAD_MISSING");
      }),
    ).resolves.toBe(message);
  });
});
