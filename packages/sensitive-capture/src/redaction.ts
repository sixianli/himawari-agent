import { type JsonDocument, type JsonString, jsonDocuments } from "./json-text.js";
import {
  MACHINE_SECRET_RULE_IDS,
  type MachineSecretRuleId,
  redactMachineSecrets,
  redactPrivateKeyFragments,
} from "./machine-secrets.js";
import {
  answersPasswordLabel,
  endsWithOpenPasswordLabel,
  isPasswordFieldName,
  isSecretShaped,
  isShortSecretAnswer,
  mentionsPassword,
  NOT_A_PASSWORD_VALUE,
  PASSWORD_KEYWORDS,
  PASSWORD_WORD_KEYWORDS,
  passwordLabelOnly,
  passwordsOnLaterLines,
  type SplitSecret,
  secretShapedTokens,
  VERIFICATION_CODE_KEYWORD,
} from "./secret-labels.js";

export const EGRESS_REDACTION_KINDS = Object.freeze([
  "machine-secret",
  "password",
  "verification-code",
  "bank-card",
  "identity-number",
] as const);

export type EgressRedactionKind = (typeof EGRESS_REDACTION_KINDS)[number];

export interface EgressRedactionFinding {
  readonly kind: EgressRedactionKind;
  readonly count: number;
}

export interface EgressRedaction {
  readonly text: string;
  readonly findings: readonly EgressRedactionFinding[];
}

export type EgressPlaceholderKind =
  | "password"
  | "verification-code"
  | "bank-card"
  | "identity-number";

export const EGRESS_REDACTION_RULE_IDS = Object.freeze([
  ...MACHINE_SECRET_RULE_IDS,
  "password-keyword",
  "cn-identity-number",
  "iban",
  "bank-card",
  "jp-my-number",
  "verification-code-keyword",
  "named-earlier",
  "named-nearby",
] as const);

export type EgressRedactionRuleId = (typeof EGRESS_REDACTION_RULE_IDS)[number];

export interface EgressRedactionSighting {
  readonly kind: EgressRedactionKind;
  readonly ruleId: EgressRedactionRuleId;
  readonly value: string;
}

export const EGRESS_RULESET_FIRST_LOOSE_PASSWORDS = 2;
export const EGRESS_RULESET_FIRST_KEEPS_IDENTIFIERS = 3;
export const EGRESS_RULESET_CURRENT = EGRESS_RULESET_FIRST_KEEPS_IDENTIFIERS;

export interface EgressRedactionOptions {
  readonly ruleset?: number;
  readonly tag?: (kind: EgressPlaceholderKind, value: string) => string;
  readonly known?: Map<string, string>;
  readonly table?: Map<string, string>;
  readonly observe?: (sighting: EgressRedactionSighting) => void;
  readonly trusted?: readonly string[];
  readonly nearby?: readonly SplitSecret[];
}

export const EGRESS_PLACEHOLDER_PATTERN = /\[(密码|验证码|证件号|银行卡 尾号\d{4})#([a-z]{8})\]/gu;

const KNOWN_VALUE_MINIMUM_LENGTH = 6;

const MACHINE_SECRET_MARKER = "[MACHINE_SECRET_REDACTED]";
const MACHINE_SECRET_PLACEHOLDER = "[密钥]";

const PASSWORD_VALUE = "[^\\s,，;；]";

const PASSWORD_ASSIGNMENT = new RegExp(
  `((?:${PASSWORD_KEYWORDS})\\s*(?:[:：=＝]|是|为|為|は)\\s*)(?!\\[)(${PASSWORD_VALUE}+)`,
  "giu",
);

const PASSWORD_LOOSE_VALUE = "[^\\s,;\\[\\]\\u0080-\\u{10FFFF}]";
const PASSWORD_LOOSE_VALUE_START = "[^\\s,;\\[\\]\\u0080-\\u{10FFFF}\"'(]";
const PASSWORD_VALUE_OPENING = `["'(]*`;

const PASSWORD_WORDED_ASSIGNMENT = new RegExp(
  `(${PASSWORD_WORD_KEYWORDS}(?:[ \\t]*(?:改成|改为|改為|设为|設為|换成|換成|는|은)|[ \\t]+(?:is|are|was)\\b)[ \\t]*${PASSWORD_VALUE_OPENING})(?=${PASSWORD_LOOSE_VALUE}*\\d)(${PASSWORD_LOOSE_VALUE_START}${PASSWORD_LOOSE_VALUE}{3,})`,
  "giu",
);

const PASSWORD_BARE_VALUE = new RegExp(
  `(${PASSWORD_WORD_KEYWORDS}[ \\t]+${PASSWORD_VALUE_OPENING})(?=${PASSWORD_LOOSE_VALUE}*\\d)(${PASSWORD_LOOSE_VALUE_START}${PASSWORD_LOOSE_VALUE}{5,})`,
  "giu",
);

const CLOSING_TAG = /^<\/[A-Za-z][\w-]*>$/u;

const PASSWORD_TRAILING_PUNCTUATION = /[.:)'"]+$/u;

const CODE_WINDOW = 40;
const DIGIT_RUN = /(?<!\d|\\u)\d{4,8}(?!\d)/gu;
const CODE_DIGITS = /^\d{4,8}$/u;

const CARD_CANDIDATE = /(?<![\d])(?:\d[ -]?){12,18}\d(?![\d])/gu;

const CN_ID_NUMBER =
  /(?<![\d])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\dXx])/gu;
const JP_MY_NUMBER_KEYWORD = /(?:マイナンバー|個人番号|my\s*number)/iu;
const JP_MY_NUMBER = /(?<![\d])\d{12}(?![\d])/gu;
const IBAN_CANDIDATE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/gu;

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let value = digits.charCodeAt(index) - 48;
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
}

function plausibleCardNetwork(digits: string): boolean {
  const length = digits.length;
  const two = Number(digits.slice(0, 2));
  const four = Number(digits.slice(0, 4));
  const three = Number(digits.slice(0, 3));
  if (digits[0] === "4") return length === 13 || length === 16 || length === 19;
  if ((two >= 51 && two <= 55) || (four >= 2221 && four <= 2720)) return length === 16;
  if (two === 34 || two === 37) return length === 15;
  if (two === 62) return length >= 16 && length <= 19;
  if (digits.startsWith("6011") || two === 65 || (three >= 644 && three <= 649))
    return length >= 16 && length <= 19;
  if (two === 35) return length >= 16 && length <= 19;
  if (two === 36 || two === 38 || (three >= 300 && three <= 305))
    return length >= 14 && length <= 19;
  if (two === 50 || two === 56 || two === 57 || two === 58 || two === 60 || two === 63) {
    return length >= 16 && length <= 19;
  }
  return false;
}

function cnIdChecksumValid(value: string): boolean {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const checks = "10X98765432";
  let sum = 0;
  for (let index = 0; index < 17; index += 1)
    sum += (value.charCodeAt(index) - 48) * (weights[index] ?? 0);
  return checks[sum % 11] === value[17]?.toUpperCase();
}

function myNumberChecksumValid(value: string): boolean {
  let sum = 0;
  for (let n = 1; n <= 11; n += 1) {
    const digit = value.charCodeAt(11 - n) - 48;
    sum += digit * (n <= 6 ? n + 1 : n - 5);
  }
  const remainder = sum % 11;
  const check = remainder <= 1 ? 0 : 11 - remainder;
  return check === value.charCodeAt(11) - 48;
}

function ibanValid(value: string): boolean {
  const compact = value.replace(/ /gu, "");
  if (compact.length < 15 || compact.length > 34) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const character of rearranged) {
    const expanded = /[A-Z]/u.test(character) ? String(character.charCodeAt(0) - 55) : character;
    for (const digit of expanded) remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return remainder === 1;
}

function tally(counts: Map<EgressRedactionKind, number>, kind: EgressRedactionKind): void {
  counts.set(kind, (counts.get(kind) ?? 0) + 1);
}

function isFormattedNumberNeighbour(text: string, start: number, end: number): boolean {
  const before = text[start - 1];
  const after = text[end];
  const joiner = /[-/:.,]/u;
  const digit = /\d/u;
  if (before !== undefined && joiner.test(before) && digit.test(text[start - 2] ?? "")) return true;
  if (after !== undefined && joiner.test(after) && digit.test(text[end + 1] ?? "")) return true;
  return false;
}

function looksLikeCalendarYear(text: string, start: number, end: number): boolean {
  return (
    end - start === 4 &&
    /^(?:19|20)\d{2}$/u.test(text.slice(start, end)) &&
    /[年/-]/u.test(text[end] ?? "")
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export const TRUSTED_TEXT_MINIMUM_CHARACTERS = 24;

const TRUSTED_FILLERS: readonly string[] = Object.freeze([
  "\uFFFF",
  "\uFFFE",
  ...Array.from({ length: 32 }, (_, index) => String.fromCharCode(0xfdd0 + index)),
]);

function trustedSpans(
  input: string,
  trusted: readonly string[],
): readonly (readonly [number, number])[] {
  if (trusted.length === 0) return [];
  const found: (readonly [number, number])[] = [];
  for (const value of trusted) {
    if (value.length === 0) continue;
    for (
      let position = input.indexOf(value);
      position >= 0;
      position = input.indexOf(value, position + 1)
    )
      found.push([position, position + value.length]);
  }
  found.sort((left, right) => left[0] - right[0] || right[1] - left[1]);
  const spans: (readonly [number, number])[] = [];
  let cursor = 0;
  for (const span of found) {
    if (span[0] < cursor) continue;
    spans.push(span);
    cursor = span[1];
  }
  return spans;
}

function identifierSpans(text: string): readonly (readonly [number, number])[] {
  const spans: [number, number][] = [];
  const keep = (pattern: RegExp, valid: (match: string, offset: number) => boolean) => {
    for (const found of text.matchAll(pattern))
      if (valid(found[0], found.index)) spans.push([found.index, found.index + found[0].length]);
  };
  keep(CN_ID_NUMBER, (match) => cnIdChecksumValid(match));
  keep(IBAN_CANDIDATE, (match) => ibanValid(match));
  keep(CARD_CANDIDATE, (match) => {
    const digits = match.replace(/[ -]/gu, "");
    return (
      digits.length >= 13 &&
      digits.length <= 19 &&
      plausibleCardNetwork(digits) &&
      luhnValid(digits)
    );
  });
  keep(
    JP_MY_NUMBER,
    (match, offset) =>
      JP_MY_NUMBER_KEYWORD.test(
        text.slice(Math.max(0, offset - CODE_WINDOW), offset + match.length + CODE_WINDOW),
      ) && myNumberChecksumValid(match),
  );
  return spans;
}

function longEnoughToTrust(value: string): boolean {
  if (value.length < TRUSTED_TEXT_MINIMUM_CHARACTERS) return false;
  if (value.length >= TRUSTED_TEXT_MINIMUM_CHARACTERS * 2) return true;
  return [...value].length >= TRUSTED_TEXT_MINIMUM_CHARACTERS;
}

export function redactForEgress(
  input: string,
  options: EgressRedactionOptions = {},
): EgressRedaction {
  const trusted = (options.trusted ?? []).filter(
    (value) => value.length <= input.length && longEnoughToTrust(value),
  );
  if (trusted.length === 0) return redactUntrusted(input, options);
  const known = [...(options.known?.keys() ?? [])];
  const filler = TRUSTED_FILLERS.find(
    (candidate) => !input.includes(candidate) && !known.some((value) => value.includes(candidate)),
  );
  const spans = filler === undefined ? [] : trustedSpans(input, trusted);
  if (filler === undefined || spans.length === 0) return redactUntrusted(input, options);
  let view = "";
  let cursor = 0;
  for (const [start, end] of spans) {
    view += input.slice(cursor, start) + filler.repeat(end - start);
    cursor = end;
  }
  view += input.slice(cursor);
  const rehearsal = redactUntrusted(view, {
    ...(options.known === undefined ? {} : { known: new Map(options.known) }),
    ...(options.tag === undefined ? {} : { tag: () => "aaaaaaaa" }),
    ...(options.ruleset === undefined ? {} : { ruleset: options.ruleset }),
    ...(options.nearby === undefined ? {} : { nearby: options.nearby }),
  }).text;
  if (restoredText(rehearsal, input, spans, filler) === undefined)
    return redactUntrusted(input, options);
  const masked = redactUntrusted(view, options);
  const text = restoredText(masked.text, input, spans, filler);
  if (text === undefined) throw new EgressRedactionError();
  return Object.freeze({ text, findings: masked.findings });
}

function restoredText(
  masked: string,
  input: string,
  spans: readonly (readonly [number, number])[],
  filler: string,
): string | undefined {
  let text = "";
  let read = 0;
  for (const [start, end] of spans) {
    const at = masked.indexOf(filler, read);
    const length = end - start;
    if (at < 0 || masked.slice(at, at + length) !== filler.repeat(length)) return undefined;
    text += masked.slice(read, at) + input.slice(start, end);
    read = at + length;
  }
  text += masked.slice(read);
  return text.includes(filler) ? undefined : text;
}

const DEEPEST_NESTING = 4;
const FIELDS_AFTER_LABEL = 6;
const LONGEST_FIELD_NAME = 64;
const LONGEST_PHRASE = 64;
const PLAIN_PHRASE = /^[\x20-\x7e]+$/u;
const DIGITS_ONLY = /^\d+$/u;
const CREDENTIAL_FIELD = /api[_-]?key|access[_-]?token|refresh[_-]?token|secret/iu;
const ESCAPED_CHARACTER = /\\u[0-9a-fA-F]{4}/u;
const NEEDS_ESCAPING = /["\\]/u;
const NAMING_FIELD = /^(?:id|ref|type|role|key|name|kind|href|url|src|path)$|(?:_id|Id|Ref)$/u;

export const BASE64_DATA_URL =
  /^data:[\w.+-]+\/[\w.+-]+(?:;[\w.+-]+=[\w.+-]+)*;base64,[A-Za-z0-9+/\r\n]*={0,2}$/u;

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function edited(input: string, edits: readonly Edit[]): string {
  let out = "";
  let last = 0;
  for (const { start, end, text } of edits) {
    out += input.slice(last, start) + text;
    last = end;
  }
  return out + input.slice(last);
}

function wholeValue(value: string): RegExp {
  const before = /^\w/u.test(value) ? "(?<![A-Za-z0-9_])" : "";
  const after = /\w$/u.test(value) ? "(?![A-Za-z0-9_])" : "";
  return new RegExp(`${before}${escapeRegExp(value)}${after}`, "gu");
}

function placeholderKind(placeholder: string): "verification-code" | "password" {
  return placeholder.startsWith("[验证码") ? "verification-code" : "password";
}

class Redactor {
  readonly #options: EgressRedactionOptions;
  readonly #counts = new Map<EgressRedactionKind, number>();
  readonly #ruleset: number;

  constructor(options: EgressRedactionOptions) {
    this.#options = options;
    this.#ruleset = options.ruleset ?? EGRESS_RULESET_CURRENT;
  }

  result(text: string): EgressRedaction {
    const findings = EGRESS_REDACTION_KINDS.flatMap((kind) => {
      const count = this.#counts.get(kind);
      return count === undefined ? [] : [Object.freeze({ kind, count })];
    });
    return Object.freeze({ text, findings: Object.freeze(findings) });
  }

  text(input: string, nearby: readonly SplitSecret[] = [], depth = 0): string {
    const documents =
      depth < DEEPEST_NESTING && this.#mayHoldFields(input) ? jsonDocuments(input) : [];
    const mark = TRUSTED_FILLERS.find((candidate) => !input.includes(candidate));
    let text = input;
    if (documents.length === 0 || mark === undefined)
      text = this.#passwords(this.#machine(text), nearby);
    else {
      const stand = (index: number) => ` [${mark}${index}${mark}] `;
      const outside = edited(
        input,
        documents.map(({ start, end }, index) => ({ start, end, text: stand(index) })),
      );
      text = this.#passwords(this.#machine(outside), nearby);
      for (const [index, document] of documents.entries()) {
        const held = this.#fields(input, document, nearby, depth, true);
        text = text.replace(stand(index), () => held);
      }
      text = this.#machine(text);
    }
    return this.#earlier(this.#codes(this.#identifiers(text)));
  }

  fields(value: unknown): unknown {
    if (typeof value === "string") return this.#field(value, [], 0);
    const written = JSON.stringify(value) as string | undefined;
    if (written === undefined) return value;
    const [document] = jsonDocuments(written);
    if (document === undefined) return value;
    const masked = this.#fields(written, document, [], 0, false);
    const whole = `${written.slice(0, document.start)}${masked}${written.slice(document.end)}`;
    return whole === written ? value : (JSON.parse(whole) as unknown);
  }

  #mayHoldFields(input: string): boolean {
    if (!input.includes('"')) return false;
    if (
      mentionsPassword(input) ||
      VERIFICATION_CODE_KEYWORD.test(input) ||
      CREDENTIAL_FIELD.test(input) ||
      ESCAPED_CHARACTER.test(input)
    )
      return true;
    for (const value of this.#options.known?.keys() ?? [])
      if (NEEDS_ESCAPING.test(value)) return true;
    return false;
  }

  #see(kind: EgressRedactionKind, ruleId: EgressRedactionRuleId, value: string): void {
    const { observe } = this.#options;
    if (observe === undefined) return;
    try {
      observe(Object.freeze({ kind, ruleId, value }));
    } catch {
      return;
    }
  }

  #mask(
    kind: EgressPlaceholderKind,
    label: string,
    original: string,
    identity: string,
    rememberValue: boolean,
  ): string {
    const { tag, table, known } = this.#options;
    if (tag === undefined) return `[${label}]`;
    const placeholder = `[${label}#${tag(kind, identity)}]`;
    if (table !== undefined && !table.has(placeholder)) table.set(placeholder, original);
    if (
      rememberValue &&
      known !== undefined &&
      original.length >= KNOWN_VALUE_MINIMUM_LENGTH &&
      !known.has(original)
    )
      known.set(original, placeholder);
    return placeholder;
  }

  #maskPassword(ruleId: EgressRedactionRuleId, value: string): string {
    tally(this.#counts, "password");
    this.#see("password", ruleId, value);
    const placeholder = this.#mask(
      "password",
      "密码",
      value,
      value,
      ruleId === "password-keyword" || !DIGITS_ONLY.test(value),
    );
    for (const bare of secretShapedTokens(value)) {
      if (bare === value) continue;
      this.#see("password", ruleId, bare);
      this.#mask("password", "密码", bare, bare, true);
    }
    return placeholder;
  }

  #maskCode(ruleId: EgressRedactionRuleId, value: string): string {
    tally(this.#counts, "verification-code");
    this.#see("verification-code", ruleId, value);
    return this.#mask("verification-code", "验证码", value, value, true);
  }

  #machine(input: string): string {
    const marked = input.split(MACHINE_SECRET_MARKER).length - 1;
    const see = (ruleId: MachineSecretRuleId, value: string) =>
      this.#see("machine-secret", ruleId, value);
    const text = redactMachineSecrets(redactPrivateKeyFragments(input, see), see);
    const parts = text.split(MACHINE_SECRET_MARKER);
    for (let index = marked; index < parts.length - 1; index += 1)
      tally(this.#counts, "machine-secret");
    return parts.join(MACHINE_SECRET_PLACEHOLDER);
  }

  #passwords(input: string, nearby: readonly SplitSecret[]): string {
    let text = input;
    for (const { kind, value } of [...nearby, ...passwordsOnLaterLines(text)])
      text = text.replace(wholeValue(value), () =>
        kind === "password"
          ? this.#maskPassword("named-nearby", value)
          : this.#maskCode("named-nearby", value),
      );
    text = text.replace(PASSWORD_ASSIGNMENT, (_match, lead: string, value: string) =>
      value === MACHINE_SECRET_PLACEHOLDER || value.startsWith("[") || CLOSING_TAG.test(value)
        ? `${lead}${value}`
        : `${lead}${this.#maskPassword("password-keyword", value)}`,
    );
    const looserForms =
      this.#ruleset >= EGRESS_RULESET_FIRST_LOOSE_PASSWORDS
        ? ([
            [PASSWORD_WORDED_ASSIGNMENT, 4],
            [PASSWORD_BARE_VALUE, 6],
          ] as const)
        : [];
    for (const [looser, minimumLength] of looserForms)
      text = text.replace(looser, (match, lead: string, raw: string) => {
        const value = raw.replace(PASSWORD_TRAILING_PUNCTUATION, "");
        if (value.length < minimumLength || !/\d/u.test(value) || NOT_A_PASSWORD_VALUE.test(value))
          return match;
        return `${lead}${this.#maskPassword("password-keyword", value)}${raw.slice(value.length)}`;
      });
    return text;
  }

  #identifiers(input: string): string {
    if (this.#ruleset >= EGRESS_RULESET_FIRST_KEEPS_IDENTIFIERS) return input;
    const identity = (ruleId: EgressRedactionRuleId, match: string, value: string) => {
      tally(this.#counts, "identity-number");
      this.#see("identity-number", ruleId, value);
      return this.#mask("identity-number", "证件号", match, value, false);
    };
    return input
      .replace(CN_ID_NUMBER, (match) =>
        cnIdChecksumValid(match)
          ? identity("cn-identity-number", match, match.toUpperCase())
          : match,
      )
      .replace(IBAN_CANDIDATE, (match) =>
        ibanValid(match) ? identity("iban", match, match.replace(/ /gu, "")) : match,
      )
      .replace(CARD_CANDIDATE, (match) => {
        const digits = match.replace(/[ -]/gu, "");
        if (digits.length < 13 || digits.length > 19) return match;
        if (!plausibleCardNetwork(digits) || !luhnValid(digits)) return match;
        tally(this.#counts, "bank-card");
        this.#see("bank-card", "bank-card", digits);
        return this.#mask("bank-card", `银行卡 尾号${digits.slice(-4)}`, match, digits, false);
      })
      .replace(JP_MY_NUMBER, (match, offset: number, whole: string) => {
        const window = whole.slice(
          Math.max(0, offset - CODE_WINDOW),
          offset + match.length + CODE_WINDOW,
        );
        if (!JP_MY_NUMBER_KEYWORD.test(window) || !myNumberChecksumValid(match)) return match;
        return identity("jp-my-number", match, match);
      });
  }

  #codes(input: string): string {
    if (!VERIFICATION_CODE_KEYWORD.test(input)) return input;
    const kept =
      this.#ruleset < EGRESS_RULESET_FIRST_KEEPS_IDENTIFIERS ? [] : identifierSpans(input);
    return input.replace(DIGIT_RUN, (match, offset: number, whole: string) =>
      isCodeAt(whole, offset, offset + match.length, kept)
        ? this.#maskCode("verification-code-keyword", match)
        : match,
    );
  }

  #earlier(input: string): string {
    let text = input;
    for (const [value, placeholder] of this.#options.known ?? []) {
      if (!text.includes(value)) continue;
      const kind = placeholderKind(placeholder);
      text = text.replace(wholeValue(value), () => {
        tally(this.#counts, kind);
        this.#see(kind, "named-earlier", value);
        return placeholder;
      });
    }
    return text;
  }

  #field(value: string, nearby: readonly SplitSecret[], depth: number): string {
    return BASE64_DATA_URL.test(value) && this.#machineFree(value)
      ? value
      : this.text(value, nearby, depth + 1);
  }

  #machineFree(value: string): boolean {
    return redactMachineSecrets(value) === value;
  }

  #fields(
    source: string,
    document: JsonDocument,
    nearby: readonly SplitSecret[],
    depth: number,
    readAround: boolean,
  ): string {
    const labels = labelledContainers(document.strings);
    const waiting = new Map<string | null, number>();
    const edits: Edit[] = [];
    for (const field of document.strings) {
      const { start, end, value, closed, key } = field;
      const left = waiting.get(key) ?? 0;
      const answers =
        left === FIELDS_AFTER_LABEL
          ? answersPasswordLabel(value.trim())
          : left > 0 && isSecretShaped(value.trim());
      if (left > 0) waiting.set(key, answers ? 0 : left - 1);
      if (endsWithOpenPasswordLabel(value)) waiting.set(key, FIELDS_AFTER_LABEL);
      const masked = this.#namedField(field)
        ? this.#maskPassword("password-keyword", value)
        : answers || answersContainerLabel(field, labels.get(field.container))
          ? this.#maskPassword("named-nearby", value.trim())
          : this.#credentialField(key, value)
            ? MACHINE_SECRET_PLACEHOLDER
            : key !== null && VERIFICATION_CODE_KEYWORD.test(key) && CODE_DIGITS.test(value)
              ? this.#maskCode("verification-code-keyword", value)
              : this.#field(value, nearby, depth);
      if (masked === value) continue;
      const literal = JSON.stringify(masked);
      edits.push({ start, end, text: closed ? literal : literal.slice(0, -1) });
    }
    for (const { start, end, key } of document.numbers) {
      const digits = source.slice(start, end);
      if (key !== null && isPasswordFieldName(key) && /^\d{4,}$/u.test(digits))
        edits.push({
          start,
          end,
          text: JSON.stringify(this.#maskPassword("password-keyword", digits)),
        });
      else if (
        CODE_DIGITS.test(digits) &&
        ((key !== null && VERIFICATION_CODE_KEYWORD.test(key)) ||
          (readAround && isCodeAt(source, start, end, [])))
      )
        edits.push({
          start,
          end,
          text: JSON.stringify(this.#maskCode("verification-code-keyword", digits)),
        });
    }
    edits.sort((one, other) => one.start - other.start);
    const inside = edits.map((edit) => ({
      ...edit,
      start: edit.start - document.start,
      end: edit.end - document.start,
    }));
    return edited(source.slice(document.start, document.end), inside);
  }

  #namedField({ key, value }: JsonString): boolean {
    if (key === null || key.length > LONGEST_FIELD_NAME || !isPasswordFieldName(key)) return false;
    if (answersPasswordLabel(value, 3)) return true;
    return (
      value.trim().length >= KNOWN_VALUE_MINIMUM_LENGTH &&
      value.length <= LONGEST_PHRASE &&
      PLAIN_PHRASE.test(value) &&
      !value.startsWith("[") &&
      !mentionsPassword(value) &&
      !NOT_A_PASSWORD_VALUE.test(value)
    );
  }

  #credentialField(key: string | null, value: string): boolean {
    if (key === null || key.length > LONGEST_FIELD_NAME || !CREDENTIAL_FIELD.test(key))
      return false;
    const assignment = `${key}: ${value}`;
    const text = this.#machineFree(value) ? redactMachineSecrets(assignment) : assignment;
    if (!text.endsWith(MACHINE_SECRET_MARKER)) return false;
    tally(this.#counts, "machine-secret");
    this.#see("machine-secret", "credential-assignment", value);
    return true;
  }
}

type ContainerLabel = "word" | "phrase" | "open";

function labelledContainers(
  strings: readonly JsonString[],
): ReadonlyMap<number, { readonly label: ContainerLabel; readonly start: number }> {
  const labels = new Map<number, { readonly label: ContainerLabel; readonly start: number }>();
  for (const { container, value, start } of strings) {
    const label = passwordLabelOnly(value);
    if (label !== undefined && !labels.has(container)) labels.set(container, { label, start });
  }
  return labels;
}

function answersContainerLabel(
  { start, value, key, inArray }: JsonString,
  labelled: { readonly label: ContainerLabel; readonly start: number } | undefined,
): boolean {
  if (labelled === undefined || labelled.start === start) return false;
  const answer = value.trim();
  if (inArray) return labelled.label === "word" && start > labelled.start && isSecretShaped(answer);
  if (key !== null && NAMING_FIELD.test(key)) return false;
  return labelled.label === "open" ? answersPasswordLabel(answer) : isSecretShaped(answer);
}

function isCodeAt(
  whole: string,
  start: number,
  end: number,
  kept: readonly (readonly [number, number])[],
): boolean {
  if (kept.some(([from, stop]) => start >= from && end <= stop)) return false;
  const window = whole.slice(Math.max(0, start - CODE_WINDOW), end + CODE_WINDOW);
  return (
    VERIFICATION_CODE_KEYWORD.test(window) &&
    whole.slice(Math.max(0, start - 2), start) !== "尾号" &&
    !isFormattedNumberNeighbour(whole, start, end) &&
    !looksLikeCalendarYear(whole, start, end)
  );
}

function redactUntrusted(input: string, options: EgressRedactionOptions): EgressRedaction {
  const redactor = new Redactor(options);
  return redactor.result(redactor.text(input, options.nearby));
}

export function redactFields<Data>(
  value: Data,
  options: EgressRedactionOptions = {},
): { readonly value: Data; readonly findings: readonly EgressRedactionFinding[] } {
  const redactor = new Redactor(options);
  const masked = redactor.fields(value) as Data;
  return Object.freeze({ value: masked, findings: redactor.result("").findings });
}

export function findSensitiveValues(
  input: string,
  ruleset: number = EGRESS_RULESET_CURRENT,
): readonly EgressRedactionSighting[] {
  const found: EgressRedactionSighting[] = [];
  redactForEgress(input, { ruleset, observe: (sighting) => found.push(sighting) });
  return Object.freeze(found);
}

export function namesRememberedValue(input: string): boolean {
  const known = new Map<string, string>();
  redactForEgress(input, { tag: () => "aaaaaaaa", known });
  return known.size > 0;
}

export interface MaskedValueSpan {
  readonly start: number;
  readonly end: number;
  readonly sighting: EgressRedactionSighting;
}

const LOCATED_PLACEHOLDER = /\[(?:密码|验证码|证件号|银行卡 尾号\d{4})#([a-z]{8})\]|\[密钥\]/gu;

function spanTag(index: number): string {
  let out = "";
  let rest = index;
  for (let digit = 0; digit < 8; digit += 1) {
    out = String.fromCharCode(97 + (rest % 26)) + out;
    rest = Math.floor(rest / 26);
  }
  return out;
}

function machinePositions(
  input: string,
  sightings: readonly EgressRedactionSighting[],
): readonly EgressRedactionSighting[] | null {
  const placed: { position: number; sighting: EgressRedactionSighting }[] = [];
  const next = new Map<string, number>();
  const sighted = new Map<string, number>();
  for (const sighting of sightings) {
    if (sighting.value.length === 0) return null;
    const position = input.indexOf(sighting.value, next.get(sighting.value) ?? 0);
    if (position < 0) return null;
    next.set(sighting.value, position + sighting.value.length);
    sighted.set(sighting.value, (sighted.get(sighting.value) ?? 0) + 1);
    placed.push({ position, sighting });
  }
  for (const [value, count] of sighted) if (occurrences(input, value) !== count) return null;
  placed.sort((left, right) => left.position - right.position);
  for (let index = 1; index < placed.length; index += 1) {
    const previous = placed[index - 1];
    const current = placed[index];
    if (
      previous !== undefined &&
      current !== undefined &&
      previous.position + previous.sighting.value.length > current.position
    )
      return null;
  }
  return placed.map(({ sighting }) => sighting);
}

function occurrences(input: string, value: string): number {
  let count = 0;
  for (
    let position = input.indexOf(value);
    position >= 0;
    position = input.indexOf(value, position + value.length)
  )
    count += 1;
  return count;
}

export function locateMaskedValues(
  input: string,
): { readonly text: string; readonly spans: readonly MaskedValueSpan[] } | null {
  const machine: EgressRedactionSighting[] = [];
  const tagged = new Map<string, EgressRedactionSighting>();
  let pending: EgressRedactionSighting | undefined;
  let counter = 0;
  const marked = redactForEgress(input, {
    observe: (sighting) => {
      if (sighting.kind === "machine-secret") machine.push(sighting);
      else pending = sighting;
    },
    tag: () => {
      const id = spanTag(counter);
      counter += 1;
      if (pending !== undefined) tagged.set(id, pending);
      pending = undefined;
      return id;
    },
  }).text;
  const ordered = machinePositions(input, machine);
  if (ordered === null) return null;
  const spans: MaskedValueSpan[] = [];
  let text = "";
  let last = 0;
  let machineIndex = 0;
  for (const match of marked.matchAll(LOCATED_PLACEHOLDER)) {
    const index = match.index ?? 0;
    text += marked.slice(last, index);
    const id = match[1];
    const bare = id === undefined ? match[0] : match[0].replace(`#${id}`, "");
    const start = text.length;
    text += bare;
    last = index + match[0].length;
    const sighting = id === undefined ? ordered[machineIndex++] : tagged.get(id);
    if (sighting === undefined) return null;
    spans.push(Object.freeze({ start, end: text.length, sighting }));
  }
  text += marked.slice(last);
  if (machineIndex !== ordered.length || text !== redactForEgress(input).text) return null;
  return Object.freeze({ text, spans: Object.freeze(spans) });
}

export function maskSensitiveText(input: string): string {
  return redactForEgress(input).text;
}

export function mayAnswerPasswordLabel(input: string): boolean {
  return isShortSecretAnswer(maskSensitiveText(input));
}

function sequenceTag(index: number): string {
  return [...index.toString(26).padStart(8, "0")]
    .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 26)))
    .join("");
}

export function maskSensitiveTexts(inputs: readonly string[]): string[] {
  const tags = new Map<string, string>();
  const options: EgressRedactionOptions = {
    known: new Map<string, string>(),
    tag: (kind, identity) => {
      const key = `${kind}\u0000${identity}`;
      const existing = tags.get(key);
      if (existing !== undefined) return existing;
      const created = sequenceTag(tags.size);
      tags.set(key, created);
      return created;
    },
  };
  for (const input of inputs) redactForEgress(input, options);
  return inputs.map((input) =>
    redactForEgress(input, options).text.replace(EGRESS_PLACEHOLDER_PATTERN, "[$1]"),
  );
}

export class EgressRedactionError extends Error {
  readonly code = "EGRESS_REDACTION_INCOMPLETE" as const;
  constructor() {
    super("Outbound text still contained sensitive material after redaction");
    this.name = "EgressRedactionError";
  }
}
