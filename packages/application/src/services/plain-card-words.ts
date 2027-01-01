export const CARD_LOCALES = Object.freeze(["zh", "ja", "en"] as const);
export type CardLocale = (typeof CARD_LOCALES)[number];

export const cardLocaleOf = (locale: string | null | undefined): CardLocale =>
  locale === "ja" || locale === "en" ? locale : "zh";

export type CardWords = Readonly<Record<CardLocale, string>>;

const RAW_ARGUMENTS = /[{[]\s*(?:"[^"\n]{1,200}"\s*[:,\]}]|\})/u;
const LONG_NUMBER =
  /(?<![\p{L}\p{N}_-])(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?=[a-f]*\d)[0-9a-f]{20,}|(?=[\p{L}_-]*\d)[A-Za-z0-9_-]{28,})(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])/iu;
const PROGRAM_NAME = /(?<![\p{L}\p{N}@/.:-])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?![\p{L}\p{N}@/.])/u;

export type CardWordsProblem = "raw_arguments" | "number" | "program_name";

export function rawCardProblem(text: string): CardWordsProblem | undefined {
  if (RAW_ARGUMENTS.test(text)) return "raw_arguments";
  return LONG_NUMBER.test(text) ? "number" : undefined;
}

export function cardWordsProblem(text: string): CardWordsProblem | undefined {
  return rawCardProblem(text) ?? (PROGRAM_NAME.test(text) ? "program_name" : undefined);
}

export const UNNAMED_CARD: CardWords = Object.freeze({
  zh: "做一件要你同意的事",
  ja: "許可が必要なことを行う",
  en: "Do something that needs your OK",
});

export interface CardInWords {
  readonly title: string;
  readonly locale: CardLocale;
}

const nameShape = /^[A-Za-z]+[_.:-]/u;
const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

export interface CheckedCard {
  readonly title: string;
  readonly body: string | null;
  readonly problem: CardWordsProblem | "untitled" | undefined;
}

export function checkedCard(
  card: {
    readonly title: string | null;
    readonly body: string | null;
    readonly bodyQuotes?: boolean;
  },
  programNames: readonly string[],
  instead: CardInWords,
): CheckedCard {
  const names = programNames
    .filter((name) => nameShape.test(name))
    .map((name) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(name)}(?![\\p{L}\\p{N}])`, "iu"));
  const named = (text: string) => names.some((name) => name.test(text));
  const problemIn = (text: string): CardWordsProblem | undefined =>
    rawCardProblem(text) ?? (named(text) ? "program_name" : undefined);
  const title = card.title?.trim() ? card.title : null;
  const inBody = card.body === null || card.bodyQuotes ? undefined : problemIn(card.body);
  const problem = (title === null ? "untitled" : problemIn(title)) ?? inBody;
  if (problem === undefined) return { title: title ?? "", body: card.body, problem };
  const kept =
    inBody === undefined
      ? card.body
      : (card.body ?? "")
          .split("\n")
          .filter((line) => problemIn(line) === undefined)
          .join("\n")
          .trim();
  return {
    title: problemIn(instead.title) ? UNNAMED_CARD[instead.locale] : instead.title,
    body: kept && (card.bodyQuotes || problemIn(kept) === undefined) ? kept : null,
    problem,
  };
}
