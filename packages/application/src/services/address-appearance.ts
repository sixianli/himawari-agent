const SCHEME = /^https?:\/\//iu;
const JOINED_BEFORE = /[A-Za-z0-9.@_-]$/u;
const ENDS_AFTER = /^[.,;:!?)\]}'"*>]*(?:$|[\s"'<>\\`|()[\]{}]|[^\p{ASCII}])/u;

function spellings(address: string): readonly string[] {
  const bare = address.trim().replace(SCHEME, "");
  let decoded = bare;
  try {
    decoded = decodeURI(bare);
  } catch {
    decoded = bare;
  }
  const withoutSlash = [bare, decoded].map((text) => text.replace(/\/$/u, ""));
  return [...new Set([bare, decoded, ...withoutSlash])].filter((text) => text.length > 0);
}

function appearsAt(text: string, spelling: string, position: number): boolean {
  const before = text.slice(Math.max(0, position - 1), position);
  const rest = text.slice(position + spelling.length);
  return !JOINED_BEFORE.test(before) && ENDS_AFTER.test(rest.replace(/^\/(?=$|[^\w%])/u, ""));
}

export function addressWrittenIn(address: string, texts: readonly string[]): boolean {
  const wanted = spellings(address);
  return texts.some((text) => wanted.some((spelling) => text.includes(spelling)));
}

export function addressAppearsIn(address: string, texts: readonly string[]): boolean {
  const wanted = spellings(address);
  return texts.some((text) =>
    wanted.some((spelling) => {
      for (
        let position = text.indexOf(spelling);
        position >= 0;
        position = text.indexOf(spelling, position + 1)
      )
        if (appearsAt(text, spelling, position)) return true;
      return false;
    }),
  );
}
