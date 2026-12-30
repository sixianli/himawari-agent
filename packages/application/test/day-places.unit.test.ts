import {
  type PerceptionRecord,
  placesDuring,
  routeThrough,
  visitsOf,
} from "@himawari-agent/application";
import { evidenceWithOwnerPlaceName, metersBetween } from "@himawari-agent/domain";
import { describe, expect, it } from "vitest";

const MINUTE = 60_000;
const DAY = { startMs: 0, endMs: 1_440 * MINUTE, ongoing: false };

function visit(
  id: string,
  name: string | null,
  arrived: number | null,
  departed: number | null = null,
  evidence: PerceptionRecord["evidence"] = {},
): PerceptionRecord {
  return {
    id,
    type: "location.visit",
    occurredAtMs: (arrived ?? departed ?? 0) * MINUTE,
    evidence: {
      latitude: 35,
      longitude: 139,
      ...(name === null ? {} : { placeName: name }),
      ...(arrived === null ? {} : { arrivedAtMs: arrived * MINUTE }),
      ...(departed === null ? {} : { departedAtMs: departed * MINUTE }),
      ...evidence,
    },
  } as Partial<PerceptionRecord> as PerceptionRecord;
}

const shown = (records: readonly PerceptionRecord[], bounds = DAY) =>
  placesDuring(visitsOf(records), bounds);

describe("the places of a day", () => {
  it("joins the arrival and the departure of one visit and keeps both records", () => {
    const places = shown([visit("b", "Office", 10, 40), visit("a", "Office", 10)]);
    expect(places).toHaveLength(1);
    expect(places[0]).toMatchObject({
      recordIds: ["a", "b"],
      arrivedAtMs: 10 * MINUTE,
      departedAtMs: 40 * MINUTE,
    });
  });

  it("joins visits in a row to one place, and starts a new row after another place", () => {
    const places = shown([
      visit("one", "Town", 10, 20),
      visit("two", "Town", 30, 50, { latitude: 35.004 }),
      visit("three", "Cafe", 60, 70, { latitude: 35.1 }),
      visit("four", "Town", 80, 90),
    ]);
    expect(places.map(({ name }) => name)).toEqual(["Town", "Cafe", "Town"]);
    expect(places[0]).toMatchObject({ recordIds: ["one", "two"], departedAtMs: 50 * MINUTE });
  });

  it("keeps two shops of one name apart when they are far from each other", () => {
    expect(
      shown([visit("one", "Cafe", 10, 20), visit("two", "Cafe", 60, 70, { latitude: 35.05 })]),
    ).toHaveLength(2);
  });

  it("counts a stay on every day it covers and on no day it only touches from outside", () => {
    const records = [
      visit("home", "Home", -600, 1_500),
      visit("late", "Shop", 1_600, 1_700, { latitude: 35.1 }),
    ];
    expect(shown(records).map(({ name }) => name)).toEqual(["Home"]);
    const next = { startMs: 1_440 * MINUTE, endMs: 2_880 * MINUTE, ongoing: false };
    expect(shown(records, next).map(({ name }) => name)).toEqual(["Home", "Shop"]);
    const before = { startMs: -2_880 * MINUTE, endMs: -1_440 * MINUTE, ongoing: false };
    expect(shown(records, before)).toEqual([]);
  });

  it("carries a stay without a departure into today only while it is the last visit", () => {
    const records = [visit("home", "Home", -600)];
    expect(shown(records)).toEqual([]);
    expect(shown(records, { ...DAY, ongoing: true })).toHaveLength(1);
    const moved = [...records, visit("cafe", "Cafe", 30, 40, { latitude: 35.1 })];
    expect(shown(moved, { ...DAY, ongoing: true }).map(({ name }) => name)).toEqual(["Cafe"]);
  });

  it("keeps a visit whose arrival was never recorded", () => {
    expect(shown([visit("night", "Home", null, 5)])[0]).toMatchObject({
      arrivedAtMs: null,
      departedAtMs: 5 * MINUTE,
    });
  });
});

describe("a place name set by the Owner", () => {
  const office = { latitude: 35, longitude: 139, name: "公司" };

  it("replaces the map name of a visit at that spot and keeps the map name beside it", () => {
    expect(
      evidenceWithOwnerPlaceName("location.visit", visit("a", "Block 2", 1).evidence, [office]),
    ).toMatchObject({ placeName: "公司", placeNamedByOwner: true, mapName: "Block 2" });
  });

  it("leaves visits elsewhere and records that are not visits unchanged", () => {
    const far = visit("a", "Block 2", 1, 2, { latitude: 35.01 }).evidence;
    expect(evidenceWithOwnerPlaceName("location.visit", far, [office])).toBe(far);
    const photo = visit("a", null, 1).evidence;
    expect(evidenceWithOwnerPlaceName("speech.utterance", photo, [office])).toBe(photo);
  });

  it("takes the nearest name when two are close", () => {
    const next = { latitude: 35.001, longitude: 139, name: "楼下" };
    expect(
      evidenceWithOwnerPlaceName("location.visit", visit("a", null, 1).evidence, [next, office])[
        "placeName"
      ],
    ).toBe("公司");
  });
});

describe("the route of a day", () => {
  const point = (minute: number, latitude: number, longitude = 139, accuracyMeters = 50) => ({
    atMs: minute * MINUTE,
    latitude,
    longitude,
    accuracyMeters,
  });

  it("runs through the places and the points between them in time order", () => {
    const places = shown([visit("a", "A", 10, 20), visit("b", "B", 60, 70, { latitude: 35.1 })]);
    const route = routeThrough(places, [point(40, 35.05, 139.02)], DAY);
    expect(route).toEqual([
      { latitude: 35, longitude: 139 },
      { latitude: 35.05, longitude: 139.02 },
      { latitude: 35.1, longitude: 139 },
    ]);
  });

  it("leaves out points on the straight line, too vague points and points of another day", () => {
    const places = shown([visit("a", "A", 10, 20), visit("b", "B", 60, 70, { latitude: 35.1 })]);
    const route = routeThrough(
      places,
      [point(40, 35.05), point(45, 36, 140, 3_000), point(2_000, 40)],
      DAY,
    );
    expect(route).toHaveLength(2);
  });

  it("draws nothing for a day spent in one place", () => {
    expect(routeThrough(shown([visit("a", "A", 10, 20)]), [], DAY)).toEqual([]);
  });

  it("measures one degree of latitude as 111 km", () => {
    const apart = metersBetween({ latitude: 35, longitude: 139 }, { latitude: 36, longitude: 139 });
    expect(Math.round(apart / 1_000)).toBe(111);
  });
});
