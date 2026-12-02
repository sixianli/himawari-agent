export interface SharedPlace {
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracy: number | null;
  readonly address: string | null;
}

export const LEGACY_PLACE_MAXIMUM_BYTES = 1024;

const LEGACY_POINT = /^lat (-?\d{1,2}\.\d{5}), lon (-?\d{1,3}\.\d{5}) \(±(-?\d+) m\)$/u;
const LEGACY_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
const TEXT_FILE_TAG =
  /^<file name="[^"<>\n]*" ref="([^"<>\s]+)" bytes="(\d+)" kind="text"(?: truncated="1")?\/>$/u;

export function legacySharedPlace(content: string): SharedPlace | null {
  const lines = content.split("\n");
  if (lines.length !== 2 && lines.length !== 3) return null;
  const time = lines.at(-1) ?? "";
  const point = LEGACY_POINT.exec(lines.at(-2) ?? "");
  if (!point || !LEGACY_TIME.test(time) || Number.isNaN(Date.parse(time))) return null;
  const latitude = Number(point[1]);
  const longitude = Number(point[2]);
  const accuracy = Number(point[3]);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const address = lines.length === 3 ? cleanAttribute(lines[0] ?? "") : "";
  if (lines.length === 3 && address === "") return null;
  return {
    latitude,
    longitude,
    accuracy: accuracy >= 0 ? accuracy : null,
    address: address === "" ? null : address,
  };
}

export function sharedPlaceTag(place: SharedPlace): string {
  const parts = [`lat="${place.latitude.toFixed(5)}"`, `lon="${place.longitude.toFixed(5)}"`];
  if (place.accuracy !== null) parts.push(`accuracy="${place.accuracy.toFixed(0)}"`);
  if (place.address !== null) parts.push(`address="${place.address}"`);
  return `<place ${parts.join(" ")}/>`;
}

export async function presentLegacySharedPlaces(
  text: string,
  readAttachment: (ref: string) => Promise<string | null>,
): Promise<string> {
  if (!text.includes('kind="text"')) return text;
  const parts = text.split("\n\n");
  let changed = false;
  for (const [index, part] of parts.entries()) {
    const tag = TEXT_FILE_TAG.exec(part.trim());
    if (!tag || Number(tag[2]) > LEGACY_PLACE_MAXIMUM_BYTES) continue;
    const content = await readAttachment(tag[1] ?? "").catch(() => null);
    const place = content === null ? null : legacySharedPlace(content);
    if (!place) continue;
    parts[index] = sharedPlaceTag(place);
    changed = true;
  }
  return changed ? parts.join("\n\n") : text;
}

function cleanAttribute(value: string): string {
  return value.replace(/["<>]/gu, "").replace(/\s+/gu, " ").trim();
}
