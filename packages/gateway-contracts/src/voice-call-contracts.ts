import {
  array,
  booleanValue,
  ContractValidationError,
  codePointString,
  enumeration,
  type InferSchema,
  integer,
  literal,
  machineString,
  object,
  optional,
  parseJson,
  type Schema,
} from "./validation.js";

export const VOICE_CALL_ID_PATTERN = /^[A-Za-z0-9-]{16,64}$/u;
export const VOICE_HEARD_LETTERS = 4000;

const heardText = codePointString(VOICE_HEARD_LETTERS, { allowLineBreaks: true });
const maybeHeardText: Schema<string> = {
  describe: () => ({ type: "string", maxLength: VOICE_HEARD_LETTERS, lineBreaks: true }),
  parse: (input, path) => (input === "" ? "" : heardText.parse(input, path)),
};

export const voicePhoneFrameSchemas = {
  mic: object({ type: literal("mic"), at: integer(0) }),
  heard: object({
    type: literal("heard"),
    from: integer(0),
    to: integer(0),
    text: maybeHeardText,
    final: booleanValue,
  }),
  settled: object({ type: literal("settled"), through: integer(0) }),
  stopped: object({ type: literal("stopped"), reply: integer(1), playedMs: integer(0) }),
  played: object({ type: literal("played"), reply: integer(1), playedMs: integer(0) }),
  condition: object({
    type: literal("condition"),
    microphone: machineString,
    words: machineString,
  }),
  view: object({
    type: literal("view"),
    state: enumeration(["opened", "first_time", "unchanged", "closed"]),
  }),
  called: object({
    type: literal("called"),
    heard: enumeration(["ears", "owner", "maybe_owner"]),
  }),
  end: object({ type: literal("end") }),
} as const;

export type VoicePhoneFrame = {
  [Type in keyof typeof voicePhoneFrameSchemas]: InferSchema<(typeof voicePhoneFrameSchemas)[Type]>;
}[keyof typeof voicePhoneFrameSchemas];

const frameType: Schema<keyof typeof voicePhoneFrameSchemas> = {
  describe: () => ({ enum: Object.keys(voicePhoneFrameSchemas) }),
  parse(input, path = "$") {
    const type = (input as { readonly type?: unknown } | null)?.type;
    if (typeof type !== "string" || !Object.hasOwn(voicePhoneFrameSchemas, type))
      throw new ContractValidationError(`${path}.type`, "is not a voice phone frame");
    return type as keyof typeof voicePhoneFrameSchemas;
  },
};

export function parseVoicePhoneFrame(json: string): VoicePhoneFrame {
  const type = parseJson(frameType, json);
  return parseJson<VoicePhoneFrame>(voicePhoneFrameSchemas[type], json);
}

const PICTURE_SIDE = 8192;
const COVERED_AREAS = 64;
const pictureSchema = object({
  callId: codePointString(64),
  takenAtMs: integer(0),
  width: integer(1, PICTURE_SIDE),
  height: integer(1, PICTURE_SIDE),
  orientation: enumeration(["up", "down", "left", "right"]),
  shows: enumeration(["camera", "screen"]),
});

export interface VoicePictureLabel extends InferSchema<typeof pictureSchema> {
  readonly scale: number;
  readonly covered: readonly {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }[];
}

const PICTURE_PARAMETERS = ["call", "at", "width", "height", "scale", "up", "covered", "shows"];

export function parseVoicePictureLabel(rawQuery: string): VoicePictureLabel {
  const given = new URLSearchParams(rawQuery);
  const names = [...given.keys()];
  if (
    new Set(names).size !== names.length ||
    names.some((name) => !PICTURE_PARAMETERS.includes(name))
  )
    throw new ContractValidationError("$", "has an unknown or repeated picture detail");
  const whole = (value: string | null | undefined) =>
    /^\d{1,15}$/u.test(value ?? "") ? Number(value) : null;
  const label = pictureSchema.parse({
    callId: given.get("call"),
    takenAtMs: whole(given.get("at")),
    width: whole(given.get("width")),
    height: whole(given.get("height")),
    orientation: given.get("up") ?? "up",
    shows: given.get("shows") ?? "camera",
  });
  if (!VOICE_CALL_ID_PATTERN.test(label.callId))
    throw new ContractValidationError("$.call", "is not a voice call number");
  const scale = /^(?:1|0?\.\d{1,6})$/u.test(given.get("scale") ?? "")
    ? Number(given.get("scale"))
    : 0;
  if (scale === 0) throw new ContractValidationError("$.scale", "must be above 0 and at most 1");
  const areas = (given.get("covered") ?? "").split(";").filter((area) => area !== "");
  if (areas.length > COVERED_AREAS)
    throw new ContractValidationError("$.covered", "has too many areas");
  const covered = areas.map((area) => {
    const [x, y, width, height, ...rest] = area.split(",").map(whole);
    if (x == null || y == null || !width || !height || rest.length > 0)
      throw new ContractValidationError("$.covered", "has an area that is not x,y,width,height");
    if (x + width > label.width || y + height > label.height)
      throw new ContractValidationError("$.covered", "has an area outside the picture");
    return { x, y, width, height };
  });
  return { ...label, scale, covered };
}

const PICTURE_LINES = 400;
const PICTURE_LINE_LETTERS = 2000;
const pictureWordsSchema = object({
  width: integer(1, PICTURE_SIDE),
  height: integer(1, PICTURE_SIDE),
  shownIn: optional(object({ call: machineString, at: integer(0) })),
  lines: array(
    object({
      text: codePointString(PICTURE_LINE_LETTERS, { allowLineBreaks: true }),
      x: integer(0, PICTURE_SIDE),
      y: integer(0, PICTURE_SIDE),
      width: integer(1, PICTURE_SIDE),
      height: integer(1, PICTURE_SIDE),
    }),
  ),
});
export type VoicePictureWords = InferSchema<typeof pictureWordsSchema>;

export function parseVoicePictureWords(input: unknown): VoicePictureWords {
  const words = pictureWordsSchema.parse(input);
  if (words.lines.length > PICTURE_LINES)
    throw new ContractValidationError("$.lines", "has too many lines");
  if (words.shownIn && !VOICE_CALL_ID_PATTERN.test(words.shownIn.call))
    throw new ContractValidationError("$.shownIn.call", "is not a voice call number");
  return words;
}
