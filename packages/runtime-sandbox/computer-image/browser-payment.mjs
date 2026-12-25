import { isDeepStrictEqual } from "node:util";

const NUMBERED = /\[(?:f\d+)?e\d+ [a-z]+ "([^"]*)"(?: \(([^\]]*)\))?\]/gu;
const HELD = /^value "([^"]*)"/u;

const REFERENCE = /\[(?:f\d+)?e\d+ /gu;

const plain = (words) => words.normalize("NFKC").replace(/\s+/gu, " ").trim();

export function wordsOnPage(text) {
  return plain(
    text.replace(NUMBERED, (_, name, state) => ` ${name} ${HELD.exec(state ?? "")?.[1] ?? ""} `),
  );
}

export function timesQuoted(words, quote) {
  const wanted = wordsOnPage(quote);
  if (wanted === "") return 0;
  const goesOnBefore = /^\d/u.test(wanted) ? /[\d][.,]?$|[-−]$/u : /(?!)/u;
  const goesOnAfter = /\d$/u.test(wanted) ? /^[.,]?\d/u : /(?!)/u;
  let times = 0;
  for (let at = words.indexOf(wanted); at >= 0; at = words.indexOf(wanted, at + wanted.length))
    if (
      !goesOnBefore.test(words.slice(Math.max(0, at - 2), at)) &&
      !goesOnAfter.test(words.slice(at + wanted.length, at + wanted.length + 2))
    )
      times += 1;
  return times;
}

export function paymentOn({ url, text, button, target, quotes }) {
  const words = wordsOnPage(text);
  return {
    url: url.split("#")[0],
    paysTo: target.paysTo,
    button,
    quoted: quotes.map((quote) => timesQuoted(words, quote)),
  };
}

export const samePayment = (left, right) => isDeepStrictEqual(left, right);

export const wordsSeen = (text) => text.replace(REFERENCE, "[");

export function refsOfButton(text, button) {
  return [...text.matchAll(/\[((?:f\d+)?e\d+) /gu)].flatMap(({ 0: marked, 1: ref, index }) =>
    text.startsWith(`${button}]`, index + marked.length) ? [ref] : [],
  );
}
