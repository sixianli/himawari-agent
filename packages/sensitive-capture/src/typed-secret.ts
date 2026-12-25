import {
  answersPasswordLabel,
  DIGIT,
  EMAIL_ADDRESS,
  isSecretShaped,
  LETTER,
  LONGEST_SECRET,
  NOT_A_PASSWORD_VALUE,
  PASSWORD_ASCII_KEYWORDS,
  PASSWORD_KEYWORDS,
  PASSWORD_NON_ASCII_KEYWORDS,
  PASSWORD_SYMBOL,
  PRINTABLE_ASCII,
  SHORTEST_ANSWER,
  SHORTEST_SHAPED_SECRET,
} from "./secret-labels.js";

const ANY_KEYWORD = `(?:(?<![A-Za-z0-9_])(?:${PASSWORD_ASCII_KEYWORDS})|(?:${PASSWORD_NON_ASCII_KEYWORDS}))`;
const AFTER_KEYWORD = "[\"'”’」*_`]*";
const OPENING = "[“‘「]?";
const ASCII_RUN = "([\\x21-\\x7e]+)";
const PLAIN_ENDING = "\\s，；。！？、：…（）【】「」“”‘’";
const PLAIN_RUN = `([^\\x00-\\x7f${PLAIN_ENDING}][^,;${PLAIN_ENDING}]*)`;
const COLON = "[:：=＝]";
const TOLD = "(?:是|为|為|は|는|은|改成|改为|改為|设为|設為|换成|換成)";

const FULL_WIDTH_END = /[。，、；！？]+$/u;
const SENTENCE_END = /[.!?]+$/u;
const TRAILING_PUNCTUATION = /[.,;:)"'`>]+$/u;
const OPENS_WITH_LETTER = /^\p{L}/u;

export const TYPED_SECRET_PATTERNS = Object.freeze({
  named: `${ANY_KEYWORD}${AFTER_KEYWORD}\\s*(?:${TOLD}|is(?![A-Za-z]))?\\s*${COLON}\\s*${OPENING}(?:${ASCII_RUN}|${PLAIN_RUN})`,
  told: `${ANY_KEYWORD}${AFTER_KEYWORD}\\s*${TOLD}\\s*${OPENING}${ASCII_RUN}`,
  beside: `(?:${ANY_KEYWORD}${AFTER_KEYWORD}(?:\\s+(?:is|are|was))?\\s+|(?<!\\[)(?:${PASSWORD_NON_ASCII_KEYWORDS}))${OPENING}${ASCII_RUN}`,
  passwordWord: PASSWORD_KEYWORDS,
  notAPassword: NOT_A_PASSWORD_VALUE.source,
  fullWidthEnd: FULL_WIDTH_END.source,
  sentenceEnd: SENTENCE_END.source,
  trailingPunctuation: TRAILING_PUNCTUATION.source,
  opensWithLetter: OPENS_WITH_LETTER.source,
  emailAddress: EMAIL_ADDRESS.source,
  printableAscii: PRINTABLE_ASCII.source,
  letter: LETTER.source,
  digit: DIGIT.source,
  symbol: PASSWORD_SYMBOL.source,
});

export const LONGEST_TYPED_SENTENCE = 200;
export const LONGEST_PLAIN_PASSWORD = 8;

export const TYPED_SECRET_LENGTHS = Object.freeze({
  longestSentence: LONGEST_TYPED_SENTENCE,
  longestPlainPassword: LONGEST_PLAIN_PASSWORD,
  longestSecret: LONGEST_SECRET,
  shortestShaped: SHORTEST_SHAPED_SECRET,
  shortestAnswer: SHORTEST_ANSWER,
});

const NAMED = new RegExp(TYPED_SECRET_PATTERNS.named, "giu");
const TOLD_AS = new RegExp(TYPED_SECRET_PATTERNS.told, "giu");
const BESIDE = new RegExp(TYPED_SECRET_PATTERNS.beside, "giu");
const WRAPPERS: Readonly<Record<string, string>> = { '"': '"', "'": "'", "`": "`", "(": ")" };

export interface TypedSecret {
  readonly where: "whole" | "inside";
  readonly value: string;
}

export interface TypedSecretOptions {
  readonly cardWaiting?: boolean;
}

export function typedSecret(
  message: string,
  options: TypedSecretOptions = {},
): TypedSecret | undefined {
  const text = message.trim();
  if (text.length === 0 || text.length > LONGEST_TYPED_SENTENCE) return undefined;
  const named = namedSecret(text);
  if (named !== undefined) return Object.freeze({ where: "inside", value: named });
  const alone = text.replace(FULL_WIDTH_END, "");
  return isWholeSecret(alone, options.cardWaiting === true)
    ? Object.freeze({ where: "whole", value: alone })
    : undefined;
}

function isWholeSecret(text: string, cardWaiting: boolean): boolean {
  if (isSecretShaped(text) && isSecretShaped(text.replace(SENTENCE_END, ""))) return true;
  return cardWaiting && answersInAscii(text);
}

function answersInAscii(value: string): boolean {
  return PRINTABLE_ASCII.test(value) && answersPasswordLabel(value) && !EMAIL_ADDRESS.test(value);
}

function unwrapped(run: string): string {
  const bare = run.replace(TRAILING_PUNCTUATION, "");
  const closing = WRAPPERS[bare[0] ?? ""];
  return closing !== undefined && run.slice(bare.length).includes(closing) ? bare.slice(1) : bare;
}

function namedSecret(text: string): string | undefined {
  for (const found of text.matchAll(NAMED)) {
    const [, run, plain] = found;
    if (plain !== undefined && plain.length <= LONGEST_PLAIN_PASSWORD) return plain;
    const value = run === undefined ? undefined : saidAlone(text, found, run);
    if (value !== undefined) return value;
  }
  for (const found of text.matchAll(TOLD_AS)) {
    const value = saidAlone(text, found, found[1] ?? "");
    if (value !== undefined) return value;
  }
  for (const [, run] of text.matchAll(BESIDE)) {
    const value = unwrapped(run ?? "");
    if (isSecretShaped(value)) return value;
  }
  return undefined;
}

function saidAlone(text: string, found: RegExpExecArray, run: string): string | undefined {
  const value = unwrapped(run);
  if (isSecretShaped(value)) return value;
  const runsOn = OPENS_WITH_LETTER.test(text.slice(found.index + found[0].length));
  return !runsOn && answersInAscii(value) ? value : undefined;
}
