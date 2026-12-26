const MINIMUM_QUOTE_CHARACTERS = 8;

function comparable(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\s\p{P}]/gu, "")
    .toLowerCase();
}

function clauses(text: string): readonly string[] {
  return text
    .normalize("NFKC")
    .split(/[\p{P}\r\n]+/u)
    .map(comparable);
}

export function textHoldsQuote(quote: string, text: string): boolean {
  const wanted = comparable(quote);
  if (wanted.length === 0) return false;
  if ([...wanted].length >= MINIMUM_QUOTE_CHARACTERS) return comparable(text).includes(wanted);
  return wanted === comparable(text) || clauses(text).includes(wanted);
}
