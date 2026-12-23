export interface SearchableMail {
  readonly from: string;
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly files: readonly string[];
  readonly receivedAt: string;
  readonly sent: boolean;
}

const TERM = /-?(?:[a-z_]+:)?(?:"[^"]*"|[^\s(){}"]+)|[{}]/giu;
const OPERATOR = /^([a-z_]+):(.*)$/iu;
const SPAN = /^(\d{1,5})([hdmy])$/u;
const SPAN_MS: Readonly<Record<string, number>> = {
  h: 3_600_000,
  d: 86_400_000,
  m: 30 * 86_400_000,
  y: 365 * 86_400_000,
};

function spanMs(value: string): number {
  const [, count, unit] = SPAN.exec(value) ?? [];
  return count && unit ? Number(count) * (SPAN_MS[unit] ?? Number.NaN) : Number.NaN;
}

function includes(text: string, wanted: string): boolean {
  return text.toLowerCase().includes(wanted);
}

function matchesTerm(term: string, mail: SearchableMail, now: string): boolean {
  if (term.startsWith("-") && term.length > 1) return !matchesTerm(term.slice(1), mail, now);
  const [, name, rawValue] = OPERATOR.exec(term) ?? [];
  const value = (rawValue ?? term).replaceAll('"', "").toLowerCase();
  const received = Date.parse(mail.receivedAt);
  switch (name?.toLowerCase()) {
    case "from":
      return includes(mail.from, value);
    case "to":
      return mail.to.some((address) => includes(address, value));
    case "subject":
      return includes(mail.subject, value);
    case "filename":
      return mail.files.some((file) => includes(file, value));
    case "has":
      return value === "attachment" && mail.files.length > 0;
    case "in":
      return value === "anywhere" || value === (mail.sent ? "sent" : "inbox");
    case "after":
      return received >= Number(value) * 1000;
    case "before":
      return received < Number(value) * 1000;
    case "newer_than":
      return received >= Date.parse(now) - spanMs(value);
    case "older_than":
      return received < Date.parse(now) - spanMs(value);
    case "is":
    case "label":
    case "category":
      return false;
    default:
      return [mail.from, mail.to.join(" "), mail.subject, mail.text].some((text) =>
        includes(text, term.replaceAll('"', "").toLowerCase()),
      );
  }
}

export function matchesMailQuery(query: string, mail: SearchableMail, now: string): boolean {
  const groups: string[][] = [];
  let braces: string[] | undefined;
  let joins = false;
  for (const term of query.match(TERM) ?? []) {
    if (term === "{") {
      braces = [];
      groups.push(braces);
    } else if (term === "}") braces = undefined;
    else if (term === "OR") joins = groups.length > 0;
    else if (braces) braces.push(term);
    else if (joins) {
      groups.at(-1)?.push(term);
      joins = false;
    } else groups.push([term]);
  }
  return groups.every((terms) => terms.some((term) => matchesTerm(term, mail, now)));
}
