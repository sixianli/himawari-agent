const CODE_WORD =
  /(?:code|\bPIN\b|\bOTP\b|验证码|驗證碼|校验码|动态码|認証|確認番号|コード|ワンタイム)/iu;
const CODE_NEAR = 40;
const CODE_CANDIDATE =
  /(?<![\p{L}\p{N}_@./:#=&?%+-])(?:\d{4,8}|\d{3}[ -]\d{3}|\d{4}[ -]\d{4}|[A-Z0-9]{3,4}-[A-Z0-9]{3,4}|(?=[A-Z0-9]*\d)(?=\d*[A-Z])[A-Z0-9]{4,10}|(?=[a-z0-9]*\d)(?=\d*[a-z])[a-z0-9]{5,10})(?![\p{L}\p{N}_@/=&%+-]|[.:]\p{N}|\.\p{L})/gu;
const CODE_ALONE = /^[ \t]*([\p{Lu}\d][\p{L}\d]{3,9}|[\p{Lu}\d]{3,4}[ -][\p{Lu}\d]{3,4})[ \t]*$/gmu;
const PART_BREAK = "\n\u0000\n";
const COPYRIGHT_BEFORE = /(?:©|\(c\))\s*$/iu;
const CAPITALS_OR_DIGITS = /^[\p{Lu}\d -]+$/u;

export function hideMailCodes(parts: readonly string[]): {
  readonly parts: readonly string[];
  readonly codes: readonly string[];
} {
  if (!parts.some((part) => CODE_WORD.test(part))) return { parts, codes: [] };
  const codes: string[] = [];
  const placeholder = (code: string) => {
    if (!codes.includes(code)) codes.push(code);
    return `[验证码 ${codes.indexOf(code) + 1}]`;
  };
  const shown = parts
    .join(PART_BREAK)
    .replace(CODE_CANDIDATE, (match, offset: number, whole: string) => {
      const before = whole.slice(Math.max(0, offset - CODE_NEAR), offset);
      const after = whole.slice(offset + match.length, offset + match.length + CODE_NEAR);
      if (COPYRIGHT_BEFORE.test(before)) return match;
      return CODE_WORD.test(before) || CODE_WORD.test(after) ? placeholder(match) : match;
    })
    .replace(CODE_ALONE, (line, code: string) =>
      CAPITALS_OR_DIGITS.test(code) ? line.replace(code, () => placeholder(code)) : line,
    );
  return { parts: shown.split(PART_BREAK), codes };
}
