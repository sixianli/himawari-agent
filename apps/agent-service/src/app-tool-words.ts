import type {
  ApprovalCard,
  ApprovalCardRow,
  AppToolEffect,
  JsonObject,
} from "@himawari-agent/application";
import {
  APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
  approvalBodyPreview,
  CARD_LOCALES,
  type CardLocale,
  type CardWords,
  cardWordsProblem,
  rawCardProblem,
} from "@himawari-agent/application";
import {
  APPROVAL_CARD_LABEL_MAX_CHARACTERS,
  APPROVAL_PAGE_URL_MAX_CHARACTERS,
} from "@himawari-agent/gateway-contracts";
import type { AppTool } from "@himawari-agent/platform-node";
import { APP_TOOL_WORDS } from "@himawari-agent/prompt-catalog";

export const APP_TOOL_WORDS_OUTPUT_TOKENS = 900;
const SHOWN_LIMIT = 6;
const WORDS_LIMIT = 48;
const VALUES_LIMIT = 5;
const VALUE_LIMIT = 300;
const PATH_LIMIT = 200;

export interface AppToolWords {
  readonly action: CardWords;
  readonly object: { readonly path: string; readonly kind: CardWords } | null;
  readonly shown: readonly { readonly path: string; readonly label: CardWords }[];
}

export interface AppThing {
  readonly name: string;
}

export interface AppCardText {
  readonly title: string;
  readonly line: string;
  readonly body: string;
  readonly after: string;
  readonly card: ApprovalCard;
  readonly locale: CardLocale;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function wordsIn(value: unknown): CardWords | undefined {
  if (!isRecord(value)) return undefined;
  const said = CARD_LOCALES.map((locale) => {
    const text = value[locale];
    return typeof text === "string" ? text.replace(/\s+/gu, " ").trim() : "";
  });
  if (said.some((text) => text === "" || text.length > WORDS_LIMIT || cardWordsProblem(text)))
    return undefined;
  return Object.fromEntries(CARD_LOCALES.map((locale, index) => [locale, said[index]])) as Record<
    CardLocale,
    string
  >;
}

const pathIn = (value: unknown) =>
  typeof value === "string" && value !== "" && value.length <= PATH_LIMIT ? value : undefined;

export function appToolWordsPrompt(app: string, tool: AppTool): string {
  const { name, description, inputSchema } = tool;
  return `${APP_TOOL_WORDS.text}\n${JSON.stringify({ app, name, description, inputSchema })}`;
}

export function parseAppToolWords(output: string): AppToolWords {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.slice(Math.max(0, start), end + 1));
  } catch {
    throw new Error("APP_TOOL_WORDS_RESPONSE_INVALID");
  }
  const action = isRecord(parsed) ? wordsIn(parsed["action"]) : undefined;
  if (!isRecord(parsed) || !action) throw new Error("APP_TOOL_WORDS_RESPONSE_INVALID");
  const object = isRecord(parsed["object"]) ? parsed["object"] : {};
  const objectPath = pathIn(object["path"]);
  const kind = wordsIn(object["kind"]);
  const shown = Array.isArray(parsed["shown"]) ? parsed["shown"] : [];
  return {
    action,
    object: objectPath && kind ? { path: objectPath, kind } : null,
    shown: shown
      .flatMap((entry) => {
        const path = isRecord(entry) ? pathIn(entry["path"]) : undefined;
        const label = isRecord(entry) ? wordsIn(entry["label"]) : undefined;
        return path && label ? [{ path, label }] : [];
      })
      .slice(0, SHOWN_LIMIT),
  };
}

export function valuesAt(values: unknown, path: string): readonly unknown[] {
  let found: unknown[] = [values];
  for (const part of path.split(".")) {
    const name = part.replace(/(?:\[\])+$/u, "");
    if (name !== "")
      found = found.flatMap((value) =>
        isRecord(value) && Object.hasOwn(value, name) ? [value[name]] : [],
      );
    found = found.flat();
  }
  return found.filter((value) => value !== undefined && value !== null);
}

const isProse = (text: string) => /\s|[^\p{ASCII}]/u.test(text);

function textInside(written: string): string {
  try {
    return sentencesIn(JSON.parse(written)).join(" ");
  } catch {
    return written;
  }
}

function readable(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const written = String(value).trim();
  const text = written.startsWith("{") || written.startsWith("[") ? textInside(written) : written;
  if (text === "" || (!isProse(text) && rawCardProblem(text))) return undefined;
  return text.length > VALUE_LIMIT ? `${text.slice(0, VALUE_LIMIT)}…` : text;
}

const isAddress = (value: unknown) =>
  typeof value === "string" && /^[a-z][a-z0-9+.-]*:/iu.test(value);

function sentencesIn(value: unknown): readonly string[] {
  if (Array.isArray(value)) return value.flatMap(sentencesIn);
  if (isRecord(value)) return Object.values(value).flatMap(sentencesIn);
  const text = readable(value);
  return text !== undefined && !isAddress(text) && (isProse(text) || !cardWordsProblem(text))
    ? [text]
    : [];
}

const SAID = Object.freeze({
  zh: {
    title: (app: string, action: string) => `在 ${app} 里${action}`,
    unread: (app: string, effect: AppToolEffect) =>
      effect === "look" ? `在 ${app} 里看一下` : `在 ${app} 里做一个改动`,
    row: (label: string, value: string) => `${label}：${value}`,
    someThing: (kind: string) => `一个${kind}`,
    joined: "、",
    between: "，",
    several: (count: number) => `要做 ${count} 件事`,
    openIn: (app: string) => `在 ${app} 里打开`,
    onAgree: "点了会怎样",
    content: "内容",
    confirm: "同意",
    decline: "不用",
    own: "点了马上做。",
    look: "只是看，不改东西。同意后，以后这样看不再问你。",
    outside: (seconds: number) =>
      seconds > 0 ? `点了 ${seconds} 秒后才做，这段时间能撤回。` : "点了马上做，做了收不回来。",
  },
  ja: {
    title: (app: string, action: string) => `${app}：${action}`,
    unread: (app: string, effect: AppToolEffect) =>
      effect === "look" ? `${app} の内容を見る` : `${app} で変更を 1 件行う`,
    row: (label: string, value: string) => `${label}：${value}`,
    someThing: (kind: string) => `ある${kind}`,
    joined: "、",
    between: "、",
    several: (count: number) => `${count} 件のことをします`,
    openIn: (app: string) => `${app} で開く`,
    onAgree: "押すとどうなる",
    content: "内容",
    confirm: "承認",
    decline: "やめる",
    own: "押すとすぐに行います。",
    look: "見るだけで、何も変えません。許可すると、次からは聞きません。",
    outside: (seconds: number) =>
      seconds > 0
        ? `押してから ${seconds} 秒後に行います。それまでは取り消せます。`
        : "押すとすぐに行い、取り消せません。",
  },
  en: {
    title: (app: string, action: string) => `${app}: ${action}`,
    unread: (app: string, effect: AppToolEffect) =>
      effect === "look" ? `Look at something in ${app}` : `Make a change in ${app}`,
    row: (label: string, value: string) => `${label}: ${value}`,
    someThing: (kind: string) => `Something: ${kind}`,
    joined: ", ",
    between: ", ",
    several: (count: number) => `${count} things to do`,
    openIn: (app: string) => `Open in ${app}`,
    onAgree: "What happens",
    content: "Content",
    confirm: "OK",
    decline: "No",
    own: "Done as soon as you agree.",
    look: "Only looks, changes nothing. Once you agree, looking this way won't ask again.",
    outside: (seconds: number) =>
      seconds > 0
        ? `Done ${seconds} seconds after you agree. You can take it back until then.`
        : "Done as soon as you agree, and can't be taken back.",
  },
});

interface CardRow {
  readonly label: string | null;
  readonly value: string;
}

const cardLabel = (text: string) =>
  text.length > APPROVAL_CARD_LABEL_MAX_CHARACTERS
    ? `${text.slice(0, APPROVAL_CARD_LABEL_MAX_CHARACTERS - 1)}…`
    : text;

export interface AppCallSaid {
  readonly app: string;
  readonly effect: AppToolEffect;
  readonly arguments: JsonObject;
  readonly words: AppToolWords | undefined;
  readonly locale: CardLocale;
  readonly nameOf: (value: string) => AppThing | undefined;
}

export function appCallTitle({
  app,
  effect,
  words,
  locale,
}: Omit<AppCallSaid, "arguments" | "nameOf">) {
  const said = SAID[locale];
  return words ? said.title(app, words.action[locale]) : said.unread(app, effect);
}

function appCallRows(call: AppCallSaid): readonly CardRow[] {
  const { words, locale, nameOf } = call;
  const said = SAID[locale];
  if (!words)
    return sentencesIn(call.arguments)
      .slice(0, VALUES_LIMIT)
      .map((value) => ({ label: null, value }));
  const rows: CardRow[] = [];
  if (words.object) {
    const { path, kind } = words.object;
    const things = valuesAt(call.arguments, path).slice(0, VALUES_LIMIT);
    const names = [
      ...new Set(
        things.map(
          (thing) =>
            (typeof thing === "string" ? nameOf(thing)?.name : undefined) ??
            (isAddress(thing) ? undefined : readable(thing)) ??
            said.someThing(kind[locale]),
        ),
      ),
    ];
    if (names.length > 0) rows.push({ label: kind[locale], value: names.join(said.joined) });
  }
  for (const { path, label } of words.shown) {
    const values = valuesAt(call.arguments, path)
      .slice(0, VALUES_LIMIT)
      .flatMap((value) => {
        const text =
          (typeof value === "string" ? nameOf(value)?.name : undefined) ?? readable(value);
        return text === undefined ? [] : [text];
      });
    if (values.length > 0) rows.push({ label: label[locale], value: values.join(said.joined) });
  }
  return rows;
}

const shownValue = (value: string) =>
  approvalBodyPreview(value, APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS);

function cardOf(locale: CardLocale, rows: readonly ApprovalCardRow[]): ApprovalCard {
  const { confirm, decline } = SAID[locale];
  return {
    rows: rows.flatMap(({ label, value }) => {
      const shown = shownValue(value);
      return shown === null ? [] : [{ label: cardLabel(label), value: shown }];
    }),
    warnings: [],
    fields: [],
    confirm,
    decline,
  };
}

function unnamedPage({ words, arguments: values, nameOf }: AppCallSaid): string | undefined {
  if (!words?.object) return undefined;
  return valuesAt(values, words.object.path).find(
    (thing): thing is string =>
      typeof thing === "string" &&
      thing.startsWith("https://") &&
      URL.canParse(thing) &&
      thing.length <= APPROVAL_PAGE_URL_MAX_CHARACTERS &&
      nameOf(thing) === undefined &&
      shownValue(thing) === thing,
  );
}

export function afterAgreeing(
  effect: AppToolEffect,
  locale: CardLocale,
  holdSeconds: number,
): string {
  const said = SAID[locale];
  return effect === "outside" ? said.outside(holdSeconds) : said[effect];
}

export function appCallCard(call: AppCallSaid, holdSeconds: number): AppCardText {
  const title = appCallTitle(call);
  const rows = appCallRows(call);
  const said = SAID[call.locale];
  const lines = rows.map(({ label, value }) => (label === null ? value : said.row(label, value)));
  const page = unnamedPage(call);
  const after = afterAgreeing(call.effect, call.locale, holdSeconds);
  return {
    title,
    line: [title, ...lines.slice(0, 1)].join(said.between),
    body: [...lines, after].join("\n"),
    after,
    locale: call.locale,
    card: cardOf(call.locale, [
      ...rows.map(({ label, value }) => ({ label: label ?? said.content, value })),
      ...(page === undefined ? [] : [{ label: said.openIn(call.app), value: page }]),
      { label: said.onAgree, value: after },
    ]),
  };
}

export function appBatchCard(
  calls: readonly {
    readonly title: string;
    readonly effect: AppToolEffect;
    readonly card: AppCardText | null;
  }[],
): Pick<AppCardText, "title" | "body" | "card"> {
  const [only] = calls;
  if (calls.length === 1 && only?.card) return only.card;
  const heaviest =
    calls.find(({ effect }) => effect === "outside") ??
    calls.find(({ effect }) => effect === "own") ??
    calls[0];
  const locale = heaviest?.card?.locale ?? "zh";
  const said = SAID[locale];
  const lines = calls.map(({ title, card }) => card?.line ?? title);
  const after = heaviest?.card?.after;
  return {
    title: said.several(calls.length),
    body: [
      ...lines.map((line, index) => `${index + 1}. ${line}`),
      ...(after === undefined ? [] : [after]),
    ].join("\n"),
    card: cardOf(locale, [
      ...lines.map((value, index) => ({ label: String(index + 1), value })),
      ...(after === undefined ? [] : [{ label: said.onAgree, value: after }]),
    ]),
  };
}
