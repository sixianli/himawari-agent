import { jsonDocuments } from "./json-text.js";
import { isOwnId, namesIdentifier } from "./own-ids.js";

export const PASSWORD_ASCII_KEYWORDS = "PIN\\s?码|PIN\\s?碼|password|passwd|pwd";
export const PASSWORD_NON_ASCII_KEYWORDS =
  "密码|密碼|口令|安全码|安全碼|授权码|授權碼|パスワード|暗証番号|비밀번호|암호|비번";
export const PASSWORD_KEYWORDS = `${PASSWORD_NON_ASCII_KEYWORDS}|${PASSWORD_ASCII_KEYWORDS}`;
export const PASSWORD_WORD_KEYWORDS = `(?:(?<![A-Za-z0-9_])(?:${PASSWORD_ASCII_KEYWORDS})|(?:${PASSWORD_NON_ASCII_KEYWORDS}))`;

export const VERIFICATION_CODE_KEYWORD =
  /(?:验证码|驗證碼|校验码|認証コード|確認コード|認証番号|ワンタイム|verification code|security code|login code|one[- ]time (?:pass)?(?:code|word)|passcode|\bOTP\b)/iu;

export const NOT_A_PASSWORD_VALUE =
  /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[T.\d:+\-Z]*)|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|v?\d+(?:\.\d+)+|https?:\/\/\S*|\/\S*|\d?[<>]\S*)$/iu;

const LABEL_SEPARATOR = "(?:[:：=＝]|(?:是|为|為|は|는|은|\\bis)(?:\\s*[:：=＝])?)";
const LABEL_CLOSING = "[\"'“‘「*_`(（]*\\s*$";
const PASSWORD_KEYWORD = new RegExp(PASSWORD_KEYWORDS, "iu");
const OPEN_PASSWORD_LABEL = new RegExp(
  `(?:${PASSWORD_KEYWORDS})[*_\`"'”’」]*\\s*${LABEL_SEPARATOR}${LABEL_CLOSING}`,
  "iu",
);
const OPEN_CODE_LABEL = new RegExp(
  `${VERIFICATION_CODE_KEYWORD.source}[*_\`"'”’」]*\\s*${LABEL_SEPARATOR}${LABEL_CLOSING}`,
  "iu",
);
const PASSWORD_FIELD_NAME = new RegExp(`(?:${PASSWORD_KEYWORDS})\\s*[:：]?\\s*$`, "iu");
const PASSWORD_LABEL_ONLY = new RegExp(
  `^\\s*(?:[A-Za-z0-9 _-]{0,16}|[^\\s]{0,8}|[A-Za-z0-9_-]{1,12}\\s?[^\\s]{0,4})(?:${PASSWORD_KEYWORDS})\\s*([:：]?)\\s*$`,
  "iu",
);
const PASSWORD_WORD_ONLY = new RegExp(`^\\s*(?:${PASSWORD_KEYWORDS})\\s*[:：]?\\s*$`, "iu");

export const PRINTABLE_ASCII = /^[\x21-\x7e]+$/u;
const PRINTABLE_ASCII_RUN = /[\x21-\x7e]+/gu;
export const EMAIL_ADDRESS = /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/u;
export const LETTER = /[A-Za-z]/u;
export const DIGIT = /\d/u;
export const PASSWORD_SYMBOL = /[!@#$%^&*~+=?]/u;
const SENTENCE_MARK = /[，。？！、；：…]/u;
const LEADING_WRAPPER = /^["'`(<]+/u;
const TRAILING_WRAPPER = /[.,;:)"'`>]+$/u;
const TOKEN_BREAK = /["'`()<>[\]{},;\\]+/u;
const PLACEHOLDER_START = "[";
const PLACEHOLDER_TAG = /^#[a-z]{8}$/u;
export const LONGEST_SECRET = 128;
export const SHORTEST_SHAPED_SECRET = 6;
export const SHORTEST_ANSWER = 4;

export type SplitSecretKind = "password" | "verification-code";

export interface SplitSecret {
  readonly kind: SplitSecretKind;
  readonly value: string;
}

export function mentionsPassword(text: string): boolean {
  return PASSWORD_KEYWORD.test(text);
}

export function endsWithOpenPasswordLabel(text: string): boolean {
  return OPEN_PASSWORD_LABEL.test(text);
}

export function isPasswordFieldName(name: string): boolean {
  return PASSWORD_FIELD_NAME.test(name);
}

export function passwordLabelOnly(text: string): "word" | "phrase" | "open" | undefined {
  if (text.length > 64) return undefined;
  const separator = PASSWORD_LABEL_ONLY.exec(text)?.[1];
  if (separator === undefined) return undefined;
  if (separator.length > 0) return "open";
  return PASSWORD_WORD_ONLY.test(text) ? "word" : "phrase";
}

export function isSecretShaped(token: string, shortest = SHORTEST_SHAPED_SECRET): boolean {
  if (token.length < shortest || token.length > LONGEST_SECRET) return false;
  if (!PRINTABLE_ASCII.test(token) || token.startsWith(PLACEHOLDER_START)) return false;
  if (NOT_A_PASSWORD_VALUE.test(token) || EMAIL_ADDRESS.test(token) || isOwnId(token)) return false;
  if (!LETTER.test(token) && !DIGIT.test(token)) return false;
  return (LETTER.test(token) && DIGIT.test(token)) || PASSWORD_SYMBOL.test(token);
}

export function answersPasswordLabel(value: string, shortest = SHORTEST_ANSWER): boolean {
  if (/\s/u.test(value) || value.length < shortest || value.length > LONGEST_SECRET) return false;
  if (value.startsWith(PLACEHOLDER_START) || /^\*+$/u.test(value)) return false;
  if (NOT_A_PASSWORD_VALUE.test(value) || PASSWORD_KEYWORD.test(value)) return false;
  return PRINTABLE_ASCII.test(value) || (DIGIT.test(value) && !SENTENCE_MARK.test(value));
}

export function isShortSecretAnswer(text: string): boolean {
  const answer = text.trim();
  if ([...answer].length > SHORT_ANSWER) return false;
  return answersPasswordLabel(answer) || secretShapedTokens(answer).size > 0;
}

function unwrapped(run: string): string {
  return run.replace(LEADING_WRAPPER, "").replace(TRAILING_WRAPPER, "");
}

function shapedRuns(text: string, shortest: number): readonly string[] {
  return [...text.matchAll(PRINTABLE_ASCII_RUN)]
    .map(([run]) => unwrapped(run))
    .filter((run) => isSecretShaped(run, shortest));
}

export function secretShapedTokens(text: string): ReadonlySet<string> {
  const tokens = new Set<string>();
  const offer = (token: string) => {
    if (isSecretShaped(token) && !PLACEHOLDER_TAG.test(token)) tokens.add(token);
  };
  for (const [run] of text.matchAll(PRINTABLE_ASCII_RUN)) {
    if (run.length < SHORTEST_SHAPED_SECRET || run.includes("://")) continue;
    for (const piece of run.split(TOKEN_BREAK)) {
      offer(piece);
      const bare = piece.replace(/[.:!?]+$/u, "");
      offer(bare);
      if (/[:=]/u.test(bare)) for (const part of bare.split(/[:=]+/u)) offer(part);
    }
  }
  return tokens;
}

const LINE_OPENING =
  /^\s*(?:[-*>•]\s+)?(?:（[^）\n]{1,24}）|\[[^\]\n]{1,40}\]\s*)?(?:[^\s：:]{1,20}[：:]\s*)?/u;
const LINES_AFTER_LABEL = 6;

export function passwordsOnLaterLines(text: string): readonly SplitSecret[] {
  if (!text.includes("\n") || !PASSWORD_KEYWORD.test(text)) return [];
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  const found: SplitSecret[] = [];
  for (const [index, line] of lines.entries()) {
    if (!OPEN_PASSWORD_LABEL.test(line)) continue;
    for (const later of lines.slice(index + 1, index + 1 + LINES_AFTER_LABEL)) {
      const bare = [later.trim(), later.replace(LINE_OPENING, "").trim()].find((candidate) =>
        isSecretShaped(candidate),
      );
      if (bare === undefined) continue;
      found.push(Object.freeze({ kind: "password", value: bare }));
      break;
    }
  }
  return found;
}

export type SecretSpeaker = "owner" | "assistant" | "tool_call" | "tool_result";

const NEAR_UTTERANCES = 2;
const FAR_UTTERANCES = 6;
const LABEL_REACH = 80;
const SHORT_ANSWER = 80;
const SHORT_RESULT = 200;
const WORDS_AROUND_CODE = 6;

interface Utterance {
  readonly speaker: SecretSpeaker;
  readonly text: string;
}

function codeIn(answer: string): string | undefined {
  const runs = [...answer.matchAll(/\d+/gu)];
  const [run] = runs;
  if (run === undefined || runs.length !== 1 || run[0].length < 4 || run[0].length > 8)
    return undefined;
  if ([...answer].length - run[0].length > WORDS_AROUND_CODE) return undefined;
  const after = answer.slice(run.index + run[0].length);
  return /^[\p{L}%/-]/u.test(after) ? undefined : run[0];
}

function printedLines(text: string): readonly string[] {
  const documents = jsonDocuments(text);
  const outside = [0, ...documents.map(({ end }) => end)].map((from, index) =>
    text.slice(from, documents[index]?.start),
  );
  const inside = documents.flatMap(({ strings }) =>
    strings.filter(({ key }) => !namesIdentifier(key)).map(({ value }) => value),
  );
  return [...outside, ...inside].flatMap((part) => part.split("\n"));
}

export class SecretConversation {
  #heard: Utterance[] = [];
  #lastSpeaker: SecretSpeaker | undefined;
  #toolNamesPassword = false;

  hear(speaker: SecretSpeaker, text: string): readonly SplitSecret[] {
    const previous = this.#lastSpeaker;
    this.#lastSpeaker = speaker;
    if (speaker === "tool_call") {
      const named = mentionsPassword(text);
      this.#toolNamesPassword = previous === "tool_call" ? this.#toolNamesPassword || named : named;
      return [];
    }
    if (speaker === "tool_result") return this.#printed(text);
    const found = speaker === "owner" ? this.#answered(text.trim()) : [];
    const last = this.#heard.at(-1);
    if (speaker === "assistant" && last?.speaker === "assistant")
      this.#heard[this.#heard.length - 1] = { speaker, text: `${last.text}\n${text}` };
    else if (text.trim().length > 0) this.#heard.push({ speaker, text });
    if (this.#heard.length > FAR_UTTERANCES) this.#heard.shift();
    return found;
  }

  #printed(text: string): readonly SplitSecret[] {
    if (!this.#toolNamesPassword || text.length > SHORT_RESULT) return [];
    return printedLines(text)
      .map((line) => line.trim())
      .filter((line) => isSecretShaped(line))
      .map((value) => Object.freeze({ kind: "password" as const, value }));
  }

  #answered(answer: string): readonly SplitSecret[] {
    if (answer.length === 0 || this.#heard.length === 0) return [];
    const near = this.#heard.slice(-NEAR_UTTERANCES).map(({ text }) => text.trimEnd());
    const tails = near.map((text) => text.slice(-LABEL_REACH));
    const password = (values: readonly string[]) =>
      [...new Set(values)].map((value) => Object.freeze({ kind: "password" as const, value }));
    const short = [...answer].length <= SHORT_ANSWER;
    if (short && tails.some((tail) => VERIFICATION_CODE_KEYWORD.test(tail))) {
      const code = codeIn(answer) ?? (isSecretShaped(answer) ? answer : undefined);
      if (code !== undefined && !this.#alreadySaid(code))
        return [Object.freeze({ kind: "verification-code", value: code })];
    }
    if (near.some((text) => OPEN_CODE_LABEL.test(text)) && /^\d{4,8}$/u.test(answer))
      return [Object.freeze({ kind: "verification-code", value: answer })];
    if (near.some(endsWithOpenPasswordLabel)) {
      const line = unwrappedSentence(answer.split("\n")[0] ?? "");
      if (answersPasswordLabel(line) && !shapedInsideWords(line)) return password([line]);
      const values = shapedRuns(answer, SHORTEST_ANSWER);
      if (values.length > 0) return password(values);
    }
    if (short && tails.some(mentionsPassword)) {
      if (/^\d{4,12}$/u.test(answer)) return password([answer]);
      const values = shapedRuns(answer, SHORTEST_SHAPED_SECRET);
      const unsaid = values.filter((value) => !this.#alreadySaid(value));
      if (unsaid.length > 0) return password(unsaid);
    }
    const bare = unwrappedSentence(answer);
    if (
      isSecretShaped(bare) &&
      !this.#alreadySaid(bare) &&
      this.#heard.some(({ text }) => mentionsPassword(text))
    )
      return password([bare]);
    return [];
  }

  #alreadySaid(value: string): boolean {
    return this.#heard.some(({ text }) => text.includes(value));
  }
}

function unwrappedSentence(text: string): string {
  return text.trim().replace(/[。，、；]+$/u, "");
}

function shapedInsideWords(line: string): boolean {
  return !PRINTABLE_ASCII.test(line) && shapedRuns(line, SHORTEST_SHAPED_SECRET).length > 0;
}
