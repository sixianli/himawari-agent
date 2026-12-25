import {
  type Coordinate,
  metersBetween,
  SAME_SPOT_METERS,
  visitCoordinate,
} from "@himawari-agent/domain";
import type { PerceptionRecord } from "../ports/perception.js";

const SAME_NAME_METERS = 1_000;
const ROUTE_ACCURACY_METERS = 500;
const ROUTE_TOLERANCE_METERS = 20;

export interface TrackedPoint extends Coordinate {
  readonly atMs: number;
  readonly accuracyMeters: number | null;
}

export interface DayPlace extends Coordinate {
  readonly recordIds: readonly string[];
  readonly name: string | null;
  readonly renamed: boolean;
  readonly accuracyMeters: number | null;
  readonly arrivedAtMs: number | null;
  readonly departedAtMs: number | null;
  readonly timeZone: string | null;
}

function number(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function visitOf(record: PerceptionRecord): DayPlace | null {
  const at = visitCoordinate(record.type, record.evidence);
  if (at === null) return null;
  return {
    ...at,
    recordIds: [record.id],
    name: text(record.evidence["placeName"]),
    renamed: record.evidence["placeNamedByOwner"] === true,
    accuracyMeters: number(record.evidence["accuracyMeters"]),
    arrivedAtMs: number(record.evidence["arrivedAtMs"]),
    departedAtMs: number(record.evidence["departedAtMs"]),
    timeZone: text(record.evidence["timeZone"]),
  };
}

function moment(place: DayPlace): number {
  return place.arrivedAtMs ?? place.departedAtMs ?? 0;
}

function sameArrival(left: DayPlace, right: DayPlace): boolean {
  return left.arrivedAtMs !== null && left.arrivedAtMs === right.arrivedAtMs;
}

function samePlace(left: DayPlace, right: DayPlace): boolean {
  const apart = metersBetween(left, right);
  return (
    apart <= SAME_SPOT_METERS ||
    (left.name !== null && left.name === right.name && apart <= SAME_NAME_METERS)
  );
}

function join(first: DayPlace, next: DayPlace, departedAtMs: number | null): DayPlace {
  return {
    ...first,
    recordIds: [...first.recordIds, ...next.recordIds],
    name: first.name ?? next.name,
    renamed: first.renamed || next.renamed,
    departedAtMs,
    timeZone: first.timeZone ?? next.timeZone,
  };
}

export function visitsOf(records: readonly PerceptionRecord[]): readonly DayPlace[] {
  const visits = records
    .flatMap((record) => visitOf(record) ?? [])
    .sort(
      (left, right) =>
        moment(left) - moment(right) ||
        ((left.recordIds[0] ?? "") < (right.recordIds[0] ?? "") ? -1 : 1),
    );
  const joined: DayPlace[] = [];
  for (const visit of visits) {
    const last = joined.at(-1);
    if (last && sameArrival(last, visit))
      joined[joined.length - 1] = join(last, visit, visit.departedAtMs ?? last.departedAtMs);
    else joined.push(visit);
  }
  return joined;
}

export function placesDuring(
  visits: readonly DayPlace[],
  bounds: { readonly startMs: number; readonly endMs: number; readonly ongoing: boolean },
): readonly DayPlace[] {
  const places: DayPlace[] = [];
  visits.forEach((visit, index) => {
    const startMs = moment(visit);
    const stillThere = bounds.ongoing && index === visits.length - 1;
    const endMs = visit.departedAtMs ?? (stillThere ? Math.max(startMs, bounds.startMs) : startMs);
    if (startMs >= bounds.endMs || endMs < bounds.startMs) return;
    const last = places.at(-1);
    if (last && samePlace(last, visit))
      places[places.length - 1] = join(last, visit, visit.departedAtMs);
    else places.push(visit);
  });
  return places;
}

function metersFromLine(point: Coordinate, from: Coordinate, to: Coordinate): number {
  const scale = Math.cos((from.latitude * Math.PI) / 180);
  const x = (to.longitude - from.longitude) * scale;
  const y = to.latitude - from.latitude;
  const px = (point.longitude - from.longitude) * scale;
  const py = point.latitude - from.latitude;
  const length = x * x + y * y;
  const along = length === 0 ? 0 : Math.max(0, Math.min(1, (px * x + py * y) / length));
  return metersBetween(point, {
    latitude: from.latitude + along * y,
    longitude: from.longitude + (scale === 0 ? 0 : (along * x) / scale),
  });
}

function thinned(points: readonly Coordinate[]): readonly Coordinate[] {
  const kept = new Set([0, points.length - 1]);
  const open: [number, number][] = [[0, points.length - 1]];
  for (let span = open.pop(); span; span = open.pop()) {
    const [first, last] = span;
    let farthest = { index: -1, meters: ROUTE_TOLERANCE_METERS };
    for (let index = first + 1; index < last; index += 1) {
      const meters = metersFromLine(
        points[index] as Coordinate,
        points[first] as Coordinate,
        points[last] as Coordinate,
      );
      if (meters > farthest.meters) farthest = { index, meters };
    }
    if (farthest.index < 0) continue;
    kept.add(farthest.index);
    open.push([first, farthest.index], [farthest.index, last]);
  }
  return points.filter((_, index) => kept.has(index));
}

export function routeThrough(
  places: readonly DayPlace[],
  track: readonly TrackedPoint[],
  bounds: { readonly startMs: number; readonly endMs: number },
): readonly Coordinate[] {
  const stops = places.map((place) => ({
    atMs: Math.max(moment(place), bounds.startMs),
    latitude: place.latitude,
    longitude: place.longitude,
  }));
  const between = track.filter(
    (point) =>
      point.atMs >= bounds.startMs &&
      point.atMs < bounds.endMs &&
      (point.accuracyMeters ?? 0) <= ROUTE_ACCURACY_METERS,
  );
  const line = [...stops, ...between]
    .sort((left, right) => left.atMs - right.atMs)
    .map(({ latitude, longitude }) => ({ latitude, longitude }));
  return line.length < 2 ? [] : thinned(line);
}
