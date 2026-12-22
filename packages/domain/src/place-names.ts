export const SAME_SPOT_METERS = 150;
const EARTH_RADIUS_METERS = 6_371_000;

type Evidence = Readonly<Record<string, string | number | boolean>>;

export interface Coordinate {
  readonly latitude: number;
  readonly longitude: number;
}

export interface NamedPlace extends Coordinate {
  readonly name: string;
}

export function metersBetween(left: Coordinate, right: Coordinate): number {
  const radians = Math.PI / 180;
  const latitude = ((right.latitude - left.latitude) * radians) / 2;
  const longitude = ((right.longitude - left.longitude) * radians) / 2;
  const share =
    Math.sin(latitude) ** 2 +
    Math.cos(left.latitude * radians) *
      Math.cos(right.latitude * radians) *
      Math.sin(longitude) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(share)));
}

export function visitCoordinate(type: string, evidence: Evidence): Coordinate | null {
  if (type !== "location.visit") return null;
  const { latitude, longitude } = evidence;
  return typeof latitude === "number" && typeof longitude === "number"
    ? { latitude, longitude }
    : null;
}

export function evidenceWithOwnerPlaceName(
  type: string,
  evidence: Evidence,
  places: readonly NamedPlace[],
): Evidence {
  const at = visitCoordinate(type, evidence);
  if (at === null) return evidence;
  let nearest: { readonly name: string; readonly meters: number } | null = null;
  for (const place of places) {
    const meters = metersBetween(at, place);
    if (meters <= SAME_SPOT_METERS && (nearest === null || meters < nearest.meters))
      nearest = { name: place.name, meters };
  }
  if (nearest === null) return evidence;
  const mapName = evidence["placeName"];
  return Object.freeze({
    ...evidence,
    placeName: nearest.name,
    placeNamedByOwner: true,
    ...(mapName === undefined ? {} : { mapName }),
  });
}
