const DIGITS = "零一二三四五六七八九";
const PLACES = ["", "十", "百", "千"];

function underTenThousand(number) {
  const digits = [...String(number)].map(Number);
  let read = "";
  let gap = false;
  for (const [index, digit] of digits.entries()) {
    if (digit === 0) {
      gap = read !== "";
      continue;
    }
    read += `${gap ? "零" : ""}${DIGITS[digit]}${PLACES[digits.length - 1 - index]}`;
    gap = false;
  }
  return read.replace(/^一十/u, "十") || "零";
}

function readAsNumber(digits) {
  const number = Number(digits);
  if (number < 10_000) return underTenThousand(number);
  if (number >= 100_000_000) return readOneByOne(digits);
  const rest = number % 10_000;
  const low = rest === 0 ? "" : `${rest < 1000 ? "零" : ""}${underTenThousand(rest)}`;
  return `${underTenThousand(Math.floor(number / 10_000))}万${low}`;
}

function readOneByOne(digits) {
  return [...digits].map((digit) => DIGITS[Number(digit)]).join("");
}

const letters = (text) => [...text.toLowerCase()].filter((letter) => /[\p{L}\p{N}]/u.test(letter));

function distance(said, got) {
  let row = Array.from({ length: got.length + 1 }, (_, index) => index);
  for (const [index, letter] of said.entries()) {
    const next = [index + 1];
    for (const [column, other] of got.entries())
      next.push(
        Math.min(row[column + 1] + 1, next[column] + 1, row[column] + (letter === other ? 0 : 1)),
      );
    row = next;
  }
  return row[got.length];
}

function writings(text) {
  const clock = text.replace(/(\d+):00/gu, "$1点").replace(/(\d+):30/gu, "$1点半");
  return [readAsNumber, readOneByOne]
    .map((read) => clock.replace(/\d+/gu, read))
    .flatMap((written) => [written, written.replaceAll("两", "二")])
    .map(letters);
}

export function wrongLetters(said, heard) {
  const wrong = Math.min(
    ...writings(said).flatMap((one) => writings(heard).map((other) => distance(one, other))),
  );
  return { wrong, of: letters(said).length };
}

export function share(results) {
  const of = results.reduce((sum, one) => sum + one.of, 0);
  return of === 0 ? null : results.reduce((sum, one) => sum + one.wrong, 0) / of;
}

export function middle(values, part = 0.5) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * part) - 1)] ?? null;
}
