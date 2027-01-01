import { type HumanVoice, loadHumanVoice } from "./human-voice.ts";
import { loadSenseVoiceModel, type SpeechModel } from "./sense-voice-model.ts";
import { SPEECH_CODE } from "./speech-error.ts";
import { SPEECH_SAMPLE_RATE } from "./speech-features.ts";

export interface SpeechEarRequest {
  readonly directory: string;
  readonly threads: number;
  readonly humanVoice: string | null;
}

export interface SpeechEarSound {
  readonly id: number;
  readonly sound: Uint8Array;
}

export interface SpeechEarReady {
  readonly ready: true;
}

export type SpeechEarReply =
  | { readonly id: number; readonly ok: true; readonly text: string }
  | { readonly id: number; readonly ok: false; readonly code: string };

const FULL_SCALE = 32_768;

if (!process.send) throw new Error("SPEECH_HOST_REQUIRES_PARENT");
process.on("disconnect", () => process.exit(0));

function samplesOf(sound: Uint8Array): Float32Array {
  const view = new DataView(sound.buffer, sound.byteOffset, sound.byteLength);
  return Float32Array.from(
    { length: sound.byteLength >> 1 },
    (_, index) => view.getInt16(index * 2, true) / FULL_SCALE,
  );
}

let model: Promise<SpeechModel> | undefined;
let humanVoice: Promise<HumanVoice | null> = Promise.resolve(null);
let line: Promise<void> = Promise.resolve();

async function answer({ id, sound }: SpeechEarSound): Promise<SpeechEarReply> {
  try {
    if (!model) throw new Error("SPEECH_EAR_NOT_STARTED");
    const samples = samplesOf(sound);
    const voice = await humanVoice;
    if (voice && !(await voice.heardIn(samples))) return { id, ok: true, text: "" };
    const text = await (await model).transcribe(samples, SPEECH_SAMPLE_RATE);
    return { id, ok: true, text };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    return { id, ok: false, code: SPEECH_CODE.test(code) ? code : "SPEECH_FAILED" };
  }
}

process.on("message", (message: SpeechEarRequest | SpeechEarSound) => {
  if ("directory" in message) {
    model = loadSenseVoiceModel(message.directory, message.threads);
    model.catch(() => undefined);
    if (message.humanVoice !== null) humanVoice = loadHumanVoice(message.humanVoice);
    humanVoice.catch(() => undefined);
    void Promise.allSettled([model, humanVoice]).then(() => {
      process.send?.({ ready: true } satisfies SpeechEarReady);
    });
    return;
  }
  line = line.then(async () => {
    process.send?.(await answer(message));
  });
});
