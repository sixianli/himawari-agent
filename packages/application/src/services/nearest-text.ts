import { redactForExternalText, sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";
import {
  assertJudgmentDataFits,
  JUDGMENT_DATA_MAXIMUM_BYTES,
  judgmentDataBytes,
} from "./judgment-data.js";

const QUOTE_BYTES = 2;
const BELOW_SHARE = 1 / 4;

const textBytes = (text: string) => judgmentDataBytes(text) - QUOTE_BYTES;

function firstBytes(characters: readonly string[], room: number): readonly string[] {
  let bytes = 0;
  const end = characters.findIndex((character) => {
    bytes += textBytes(character);
    return bytes > room;
  });
  return end < 0 ? characters : characters.slice(0, end);
}

function nearestText(above: string, below: string, room: number): string {
  const after = firstBytes(Array.from(below), room * BELOW_SHARE).join("");
  const before = firstBytes(Array.from(above).toReversed(), room - textBytes(after))
    .toReversed()
    .join("");
  return `${before}${after}`;
}

export function dataWithNearestText<Data>(
  { above, below }: { readonly above: string; readonly below: string },
  dataWith: (text: string) => Data,
): Data {
  const masking = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
  const masked = (text: string) => redactForExternalText(text, masking).text;
  const empty = dataWith("");
  assertJudgmentDataFits(empty);
  const room = JUDGMENT_DATA_MAXIMUM_BYTES - judgmentDataBytes(empty);
  return dataWith(nearestText(masked(above), masked(below), room));
}
