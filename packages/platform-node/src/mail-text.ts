import { convert } from "html-to-text";

const HTML_OPTIONS = {
  wordwrap: false as const,
  selectors: [
    { selector: "img", format: "skip" },
    { selector: "script", format: "skip" },
    { selector: "style", format: "skip" },
    { selector: "head", format: "skip" },
    { selector: "title", format: "skip" },
    { selector: "[hidden]", format: "skip" },
    { selector: '[aria-hidden="true"]', format: "skip" },
    { selector: '[style*="display:none"]', format: "skip" },
    { selector: '[style*="display: none"]', format: "skip" },
    { selector: '[style*="visibility:hidden"]', format: "skip" },
    { selector: '[style*="visibility: hidden"]', format: "skip" },
  ],
};

function isHiddenCodePoint(code: number): boolean {
  return (
    (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
    code === 0x7f ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x2064) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff ||
    (code >= 0xe0000 && code <= 0xe007f)
  );
}

export function withoutHiddenCharacters(value: string): string {
  let out = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (!isHiddenCodePoint(code)) out += character;
  }
  return out;
}

export function tidyMailText(text: string): string {
  return withoutHiddenCharacters(text)
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t ]+$/u, ""))
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function mailHtmlText(html: string, options: { readonly keepLinks: boolean }): string {
  const link = options.keepLinks
    ? { linkBrackets: ["<", ">"] as [string, string], hideLinkHrefIfSameAsText: true }
    : { ignoreHref: true };
  return tidyMailText(
    convert(withoutHiddenCharacters(html), {
      ...HTML_OPTIONS,
      selectors: [{ selector: "a", options: link }, ...HTML_OPTIONS.selectors],
    }),
  );
}
