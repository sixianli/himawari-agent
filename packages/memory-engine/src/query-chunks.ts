export const MAXIMUM_QUERY_CHUNKS = 8;

const SENTENCE_END = /[。！？!?\n]/u;

export function splitQuery(text: string, chunkChars: number): readonly string[] {
  if (!Number.isInteger(chunkChars) || chunkChars < 1) throw new RangeError("QUERY_CHUNK_INVALID");
  const normalized = text.trim();
  if (Array.from(normalized).length <= chunkChars)
    return normalized.length === 0 ? [] : [normalized];
  const sentences: string[] = [];
  let current = "";
  for (const character of normalized) {
    current += character;
    if (SENTENCE_END.test(character)) {
      sentences.push(current);
      current = "";
    }
  }
  if (current.length > 0) sentences.push(current);
  const chunks: string[] = [];
  let open = "";
  let openLength = 0;
  const close = () => {
    const trimmed = open.trim();
    if (trimmed.length > 0) chunks.push(trimmed);
    open = "";
    openLength = 0;
  };
  for (const sentence of sentences) {
    const characters = Array.from(sentence);
    if (characters.length > chunkChars) {
      close();
      for (let index = 0; index < characters.length; index += chunkChars)
        chunks.push(
          characters
            .slice(index, index + chunkChars)
            .join("")
            .trim(),
        );
      continue;
    }
    if (openLength + characters.length > chunkChars) close();
    open += sentence;
    openLength += characters.length;
  }
  close();
  return chunks.filter((chunk) => chunk.length > 0);
}

export function queryParts(text: string, chunkChars: number | undefined): readonly string[] {
  if (chunkChars === undefined) return [text];
  const chunks = sampleChunks(splitQuery(text, chunkChars), MAXIMUM_QUERY_CHUNKS);
  return chunks.length <= 1 ? [text] : chunks;
}

export function sampleChunks(chunks: readonly string[], maximum: number): readonly string[] {
  if (chunks.length <= maximum) return chunks;
  return Array.from(
    { length: maximum },
    (_, index) => chunks[Math.floor((index * (chunks.length - 1)) / (maximum - 1))] as string,
  );
}
