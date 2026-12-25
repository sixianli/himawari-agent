const QUOTE_MINIMUM = 4;
const CLAUSE_BREAK = /[\n\r。！？!?；;，,、…：:]+/u;

function clausesOf(text: string): readonly string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(CLAUSE_BREAK)
    .map((clause) => clause.replace(/\s+/gu, ""))
    .filter((clause) => clause.length > 0);
}

export function quotesWholeClauses(text: string, quote: string): boolean {
  const wanted = clausesOf(quote);
  if (Array.from(wanted.join("")).length < QUOTE_MINIMUM) return false;
  const said = clausesOf(text);
  return said.some((_, start) => wanted.every((clause, index) => said[start + index] === clause));
}
