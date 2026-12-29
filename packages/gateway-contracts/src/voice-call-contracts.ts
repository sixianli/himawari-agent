import {
  booleanValue,
  ContractValidationError,
  codePointString,
  type InferSchema,
  integer,
  literal,
  machineString,
  nullable,
  object,
  parseJson,
  type Schema,
  timestamp,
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

export const voiceUsageSchema = object({
  spokenSeconds: integer(0),
  leftSeconds: nullable(integer(0)),
  usedMicros: integer(0),
  creditMicros: integer(1),
  usedUp: booleanValue,
  resetsAt: timestamp,
});
export type VoiceUsage = InferSchema<typeof voiceUsageSchema>;
