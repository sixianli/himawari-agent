import { findSensitiveValues } from "./redaction.js";
import { PASSWORD_WORD_KEYWORDS, VERIFICATION_CODE_KEYWORD } from "./secret-labels.js";

export interface PictureArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PictureWords extends PictureArea {
  readonly text: string;
}

export interface PictureSize {
  readonly width: number;
  readonly height: number;
}

export const PICTURE_AREAS_AT_MOST = 64;

const PICTURE_LABEL =
  /暗証|暗号化キー|ネットワークキー|セキュリティコード|(?<![A-Za-z])(?:PIN|PW|PASS|passcode|passphrase|CVV2?|CVC2?|KEY|WPA2?|WEP)(?![A-Za-z])/iu;
const PASSWORD_LABEL = new RegExp(PASSWORD_WORD_KEYWORDS, "iu");
const SECRET_IN_A_CODE = /^(?:WIFI:.*(?:^|[:;])P:[^;]|otpauth(?:-migration)?:)/isu;
const CARD_IN_GROUPS =
  /(?<!\d)(?:[3-6]\d{3}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}|3[47]\d{2}[ -]?\d{6}[ -]?\d{5})(?!\d)/u;
const GAP_BETWEEN_LETTERS = /(?<=[^\x20-\x7e])\s+(?=[^\x20-\x7e])/gu;
const EVERY_IDENTIFIER = 2;
const NEXT_LINE_WITHIN = 3;
const EMPTY_LINE_BELOW = 1.5;
const SAME_ROW = 0.5;
const MARGIN = 0.25;

const right = ({ x, width }: PictureArea) => x + width;
const bottom = ({ y, height }: PictureArea) => y + height;

function sideways({ text, width, height }: PictureWords): boolean {
  return [...text.trim()].length > 2 && height > width * 1.5;
}

function inRow(one: PictureArea, other: PictureArea): boolean {
  const shared = Math.min(bottom(one), bottom(other)) - Math.max(one.y, other.y);
  return shared > Math.min(one.height, other.height) * SAME_ROW;
}

function overlapsAcross(one: PictureArea, other: PictureArea): boolean {
  return one.x < right(other) && other.x < right(one);
}

function namesSecret(text: string): boolean {
  return (
    PASSWORD_LABEL.test(text) || VERIFICATION_CODE_KEYWORD.test(text) || PICTURE_LABEL.test(text)
  );
}

function holdsSecret(text: string): boolean {
  return (
    SECRET_IN_A_CODE.test(text) ||
    CARD_IN_GROUPS.test(text) ||
    findSensitiveValues(text, EVERY_IDENTIFIER).length > 0
  );
}

function around(area: PictureArea, picture: PictureSize, margin: number): PictureArea | null {
  const x = Math.max(0, Math.floor(area.x - margin));
  const y = Math.max(0, Math.floor(area.y - margin));
  const width = Math.min(picture.width, Math.ceil(right(area) + margin)) - x;
  const height = Math.min(picture.height, Math.ceil(bottom(area) + margin)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function rowsOf(words: readonly PictureWords[]): PictureWords[][] {
  const rows: PictureWords[][] = [];
  for (const line of [...words].sort((one, other) => one.y - other.y || one.x - other.x)) {
    const row = rows.find(([first]) => first !== undefined && inRow(first, line));
    if (row) row.push(line);
    else rows.push([line]);
  }
  for (const row of rows) row.sort((one, other) => one.x - other.x);
  return rows;
}

function besideAndBelow(
  label: PictureWords,
  words: readonly PictureWords[],
  picture: PictureSize,
): readonly PictureArea[] {
  if (sideways(label)) {
    const reach = label.width * NEXT_LINE_WITHIN;
    return [{ x: label.x - reach, y: 0, width: label.width + reach * 2, height: picture.height }];
  }
  const toEdge = (y: number, height: number) => ({
    x: label.x,
    y,
    width: picture.width - label.x,
    height,
  });
  const row = words.filter((other) => inRow(label, other) && right(other) > label.x);
  const rowTop = Math.min(label.y, ...row.map(({ y }) => y));
  const rowBottom = Math.max(bottom(label), ...row.map(bottom));
  const below = words
    .filter(
      (other) =>
        !inRow(label, other) &&
        other.y + other.height / 2 > bottom(label) &&
        other.y - rowBottom < label.height * NEXT_LINE_WITHIN &&
        right(other) > label.x,
    )
    .sort((one, other) => one.y - other.y);
  const [next] = below;
  const nextRow = next ? below.filter((other) => inRow(next, other)) : [];
  return [
    toEdge(rowTop, rowBottom - rowTop),
    toEdge(rowBottom, label.height * EMPTY_LINE_BELOW),
    ...nextRow,
  ];
}

export function secretsInPicture(
  given: readonly PictureWords[],
  picture: PictureSize,
): readonly PictureArea[] {
  const words = given.map((line) => ({
    ...line,
    text: line.text.replace(GAP_BETWEEN_LETTERS, ""),
  }));
  const covered: PictureArea[] = [];
  const cover = (area: PictureArea, margin = area.height * MARGIN) => {
    const inside = around(area, picture, margin);
    if (inside) covered.push(inside);
  };
  const rows = rowsOf(words);
  const textOf = (lines: readonly PictureWords[]) => lines.map(({ text }) => text).join(" ");
  for (const line of words) {
    if (holdsSecret(line.text)) cover(line);
    if (namesSecret(line.text))
      for (const area of besideAndBelow(line, words, picture)) cover(area, line.height * MARGIN);
  }
  for (const [index, row] of rows.entries()) {
    const nextRow = rows[index + 1] ?? [];
    if (
      row.length > 1 &&
      (holdsSecret(textOf(row)) || namesSecret(row.map(({ text }) => text).join("")))
    )
      for (const line of row) cover(line);
    const both = textOf([...row, ...nextRow]);
    if (CARD_IN_GROUPS.test(both) && [row, nextRow].every((part) => /\d/u.test(textOf(part))))
      for (const line of [...row, ...nextRow])
        if (/\d{4}/u.test(line.text) && nextRow.some((other) => overlapsAcross(line, other)))
          cover(line);
  }
  if (covered.length > PICTURE_AREAS_AT_MOST) return [{ x: 0, y: 0, ...sizeOnly(picture) }];
  return covered;
}

export function wordsLeftToRead(
  words: readonly PictureWords[],
  covered: readonly PictureArea[],
): string {
  const left = words.filter(
    (line) =>
      !covered.some(
        (area) => overlapsAcross(line, area) && line.y < bottom(area) && area.y < bottom(line),
      ),
  );
  return rowsOf(left)
    .map((row) => row.map(({ text }) => text.replace(/\s+/gu, " ").trim()).join(" "))
    .join("\n");
}

function sizeOnly({ width, height }: PictureSize): PictureSize {
  return { width, height };
}
