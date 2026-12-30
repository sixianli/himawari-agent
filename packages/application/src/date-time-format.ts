const KEPT_FORMATS = 256;
const formats = new Map<string, Intl.DateTimeFormat>();

export function dateTimeFormat(
  locale: string,
  options: Intl.DateTimeFormatOptions & { readonly timeZone: string },
): Intl.DateTimeFormat {
  const key = JSON.stringify([locale, options]);
  const kept = formats.get(key);
  if (kept) return kept;
  const created = new Intl.DateTimeFormat(locale, options);
  if (formats.size >= KEPT_FORMATS) formats.clear();
  formats.set(key, created);
  return created;
}
