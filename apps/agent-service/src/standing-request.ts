const SENTENCE_END = /[\n\r。！？!?]+|\.(?=\s|$)/u;

function sentencesOf(text: string): readonly string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(SENTENCE_END)
    .map((sentence) => sentence.replace(/[\s\p{Pi}\p{Pf}"']+/gu, ""))
    .filter((sentence) => sentence.length > 0);
}

export function quotesWholeSentences(message: string, quote: string): boolean {
  const said = sentencesOf(message);
  const quoted = sentencesOf(quote);
  if (quoted.length === 0) return false;
  return said.some((_, start) =>
    quoted.every((sentence, index) => said[start + index] === sentence),
  );
}

export function quotesPartOfSentence(message: string, quote: string): boolean {
  const quoted = sentencesOf(quote).join("");
  return quoted.length > 0 && sentencesOf(message).join("").includes(quoted);
}
