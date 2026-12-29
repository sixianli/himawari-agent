import {
  array,
  booleanValue,
  boundedString,
  ContractValidationError,
  codePointString,
  enumeration,
  type InferSchema,
  integer,
  literal,
  nullable,
  object,
  type Schema,
} from "./validation.js";

export const DEVELOPER_SCREENS = [
  "home",
  "proactive",
  "reviews",
  "stuck",
  "errands",
  "errand",
  "jobs",
  "failed",
  "cause",
  "ttft",
  "cache",
  "miss",
  "misscall",
  "toolerror",
  "machine",
  "app",
  "appbuild",
  "crashes",
  "hangs",
  "hang",
  "server",
  "model",
  "recall",
  "suite",
  "changes",
  "version",
  "runs",
  "endings",
  "run",
  "step",
  "money",
  "unconfirmed",
  "text",
  "memory",
] as const;
export type DeveloperScreenName = (typeof DEVELOPER_SCREENS)[number];
export const RETIRED_DEVELOPER_SCREENS = [
  "context",
  "tools",
  "evals",
  "feature",
  "quality",
] as const;
export type RetiredDeveloperScreenName = (typeof RETIRED_DEVELOPER_SCREENS)[number];

export const DEVELOPER_TONES = ["ink", "sub", "red"] as const;
export const DEVELOPER_SWATCHES = [
  "model",
  "tool",
  "prep",
  "wait",
  "fail",
  "tools",
  "system",
  "summary",
  "history",
  "materials",
  "message",
  "steps",
  "first",
  "second",
  "third",
] as const;
export const DEVELOPER_ROW_ICONS = [
  "chat",
  "bolt",
  "document",
  "list",
  "done",
  "history",
  "server",
] as const;
export const DEVELOPER_VERDICTS = ["good", "bad", "unsure"] as const;
export const DEVELOPER_VALUE_FORMATS = [
  "percent",
  "seconds",
  "tokens",
  "usd",
  "count",
  "bytes",
  "bytesPerSecond",
  "permille",
] as const;
export const DEVELOPER_CONTEXT_MARKS = ["hit", "partial", "full"] as const;

const MAX_TEXT = 400;
const MAX_ITEMS = 2000;
const text = boundedString(MAX_TEXT);
const optionalText = nullable(text);
const tone = enumeration(DEVELOPER_TONES);
const swatch = enumeration(DEVELOPER_SWATCHES);
const format = enumeration(DEVELOPER_VALUE_FORMATS);
const instant = integer(0);
const amount: Schema<number> = {
  describe: () => ({ type: "number" }),
  parse(input, path = "$") {
    if (typeof input !== "number" || !Number.isFinite(input))
      throw new ContractValidationError(path, "expected a finite number");
    return input;
  },
};
const fraction: Schema<number> = {
  describe: () => ({ type: "number", minimum: 0, maximum: 1 }),
  parse(input, path = "$") {
    if (typeof input !== "number" || !Number.isFinite(input) || input < 0 || input > 1)
      throw new ContractValidationError(path, "expected a number from 0 to 1");
    return input;
  },
};

function limited<TValue>(schema: Schema<TValue>, maximum = MAX_ITEMS): Schema<readonly TValue[]> {
  const items = array(schema);
  return {
    describe: () => ({ ...items.describe?.(), maxItems: maximum }),
    parse(input, path = "$") {
      if (Array.isArray(input) && input.length > maximum)
        throw new ContractValidationError(path, `expected at most ${maximum} items`);
      return items.parse(input, path);
    },
  };
}

export const developerScreenRouteSchema = object({
  screen: enumeration(DEVELOPER_SCREENS),
  target: nullable(boundedString(200)),
});

export const developerRowSchema = object({
  title: text,
  titleTone: tone,
  detail: nullable(codePointString(MAX_TEXT, { allowLineBreaks: true })),
  detailTone: tone,
  value: optionalText,
  valueTone: tone,
  swatch: nullable(swatch),
  icon: nullable(enumeration(DEVELOPER_ROW_ICONS)),
  bar: nullable(object({ share: fraction, swatch })),
  open: nullable(developerScreenRouteSchema),
  reveal: nullable(object({ threadId: boundedString(256), messageId: boundedString(256) })),
});

const pointSchema = object({ t: instant, v: nullable(amount) });

const columnSegments = limited(object({ swatch, value: amount }), 4);

const blockSchemas = {
  verdict: object({
    kind: literal("verdict"),
    judgement: enumeration(DEVELOPER_VERDICTS),
    title: text,
    detail: optionalText,
  }),
  tiles: object({
    kind: literal("tiles"),
    tiles: limited(
      object({
        title: text,
        value: text,
        valueTone: tone,
        suffix: optionalText,
        caption: optionalText,
        chart: nullable(
          object({
            style: enumeration(["line", "columns"] as const),
            values: limited(nullable(amount), 400),
            earlier: integer(0, 400),
            minimum: amount,
            maximum: amount,
            target: nullable(amount),
            swatch,
            spoken: text,
          }),
        ),
        open: developerScreenRouteSchema,
      }),
      4,
    ),
  }),
  columns: object({
    kind: literal("columns"),
    title: text,
    hint: optionalText,
    maximum: amount,
    format,
    columns: limited(
      object({
        label: optionalText,
        spoken: text,
        segments: columnSegments,
        faded: booleanValue,
        selected: booleanValue,
        open: nullable(developerScreenRouteSchema),
      }),
      400,
    ),
    legend: limited(object({ swatch, label: text }), 4),
  }),
  section: object({ kind: literal("section"), title: text }),
  card: object({ kind: literal("card"), rows: limited(developerRowSchema) }),
  headline: object({
    kind: literal("headline"),
    items: limited(
      object({ value: text, valueTone: tone, label: text, sub: optionalText, subTone: tone }),
      2,
    ),
  }),
  timeline: object({
    kind: literal("timeline"),
    title: optionalText,
    header: optionalText,
    from: instant,
    to: instant,
    points: limited(pointSchema),
    dots: booleanValue,
    minimum: amount,
    maximum: amount,
    target: nullable(amount),
    redBelow: nullable(amount),
    redAbove: nullable(amount),
    format,
    deploys: limited(instant, 400),
  }),
  scatter: object({
    kind: literal("scatter"),
    from: instant,
    to: instant,
    points: limited(
      object({
        t: instant,
        ms: integer(0),
        row: developerRowSchema,
        scale: fraction,
        lead: nullable(swatch),
        parts: limited(object({ swatch, share: fraction }), 3),
      }),
    ),
    thresholdMs: integer(1),
    deploys: limited(instant, 400),
    legend: limited(object({ swatch, label: text }), 3),
  }),
  pairs: object({
    kind: literal("pairs"),
    pairs: limited(object({ key: text, value: text, valueTone: tone }), 40),
  }),
  text: object({
    kind: literal("text"),
    label: optionalText,
    body: codePointString(200_000, { allowLineBreaks: true }),
    style: enumeration(["body", "answer", "mono"] as const),
    mark: nullable(object({ start: integer(0), length: integer(1) })),
  }),
  stack: object({
    kind: literal("stack"),
    head: nullable(object({ left: text, right: optionalText })),
    bars: limited(
      object({
        label: optionalText,
        total: optionalText,
        spoken: text,
        scale: fraction,
        segments: limited(object({ swatch, share: fraction }), 20),
      }),
      10,
    ),
    legend: limited(object({ swatch, label: text }), 20),
    caption: optionalText,
  }),
  waterfall: object({
    kind: literal("waterfall"),
    ticks: limited(object({ at: fraction, label: text }), 20),
    rows: limited(
      object({
        name: text,
        sub: optionalText,
        depth: integer(0, 8),
        bars: limited(
          object({ left: fraction, width: fraction, swatch, hatched: booleanValue }),
          8,
        ),
        marks: limited(fraction, 8),
        label: optionalText,
        open: nullable(developerScreenRouteSchema),
      }),
      600,
    ),
    legend: limited(object({ swatch, label: text }), 10),
  }),
  context: object({
    kind: literal("context"),
    used: text,
    total: text,
    parts: limited(
      object({
        swatch,
        name: text,
        count: optionalText,
        tokens: text,
        share: text,
        width: fraction,
        mark: nullable(enumeration(DEVELOPER_CONTEXT_MARKS)),
        facts: limited(object({ key: text, value: text }), 4),
        detail: optionalText,
        items: limited(
          object({
            name: text,
            detail: optionalText,
            tokens: text,
            share: text,
            width: fraction,
            mark: nullable(enumeration(DEVELOPER_CONTEXT_MARKS)),
            open: nullable(developerScreenRouteSchema),
            items: limited(
              object({
                name: text,
                detail: optionalText,
                tokens: text,
                share: text,
                width: fraction,
                mark: nullable(enumeration(DEVELOPER_CONTEXT_MARKS)),
                open: nullable(developerScreenRouteSchema),
              }),
              200,
            ),
          }),
          600,
        ),
      }),
      10,
    ),
    free: object({ tokens: text, share: text }),
    lines: limited(object({ key: text, value: text }), 6),
  }),
  frames: object({
    kind: literal("frames"),
    frames: limited(object({ name: text, location: optionalText, own: booleanValue }), 512),
  }),
  picker: object({
    kind: literal("picker"),
    options: limited(
      object({ label: text, selected: booleanValue, open: developerScreenRouteSchema }),
      8,
    ),
  }),
  budget: object({
    kind: literal("budget"),
    days: integer(28, 31),
    actual: limited(object({ day: integer(0, 31), micros: integer(0) }), 32),
    forecast: limited(object({ day: integer(0, 31), micros: integer(0) }), 2),
    capMicros: integer(0),
    capRed: booleanValue,
    labels: limited(object({ day: integer(0, 31), label: text }), 3),
  }),
} as const;

export type DeveloperBlock = {
  [TKind in keyof typeof blockSchemas]: InferSchema<(typeof blockSchemas)[TKind]>;
}[keyof typeof blockSchemas];

const blockSchema: Schema<DeveloperBlock> = {
  describe: () => ({ anyOf: Object.values(blockSchemas).map((schema) => schema.describe?.()) }),
  parse(input, path = "$") {
    const kind =
      input !== null && typeof input === "object" && !Array.isArray(input)
        ? (input as { kind?: unknown }).kind
        : undefined;
    if (typeof kind !== "string" || !Object.hasOwn(blockSchemas, kind))
      throw new ContractValidationError(`${path}.kind`, "expected a known block kind");
    return blockSchemas[kind as keyof typeof blockSchemas].parse(input, path) as DeveloperBlock;
  },
};

export const developerScreenQueryPayloadSchema = object({
  screen: enumeration([...DEVELOPER_SCREENS, ...RETIRED_DEVELOPER_SCREENS]),
  target: nullable(boundedString(200)),
  from: nullable(instant),
  to: nullable(instant),
});

export const developerScreenSnapshotPayloadSchema = object({
  screen: enumeration(DEVELOPER_SCREENS),
  target: nullable(boundedString(200)),
  title: text,
  range: nullable(object({ from: instant, to: instant })),
  blocks: limited(blockSchema, 200),
});

export type DeveloperRow = InferSchema<typeof developerRowSchema>;
export type DeveloperScreenRoute = InferSchema<typeof developerScreenRouteSchema>;
export type DeveloperScreen = InferSchema<typeof developerScreenSnapshotPayloadSchema>;
export type DeveloperScreenQuery = InferSchema<typeof developerScreenQueryPayloadSchema>;
