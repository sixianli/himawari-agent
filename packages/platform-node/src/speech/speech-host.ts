import { decodedRecording } from "./aac-decoder.ts";
import { loadSenseVoiceModel } from "./sense-voice-model.ts";
import { SPEECH_CODE } from "./speech-error.ts";

export interface SpeechRequest {
  readonly directory: string;
  readonly threads: number;
  readonly file: Uint8Array;
}

export type SpeechReply =
  | { readonly ok: true; readonly text: string | null }
  | { readonly ok: false; readonly code: string };

if (!process.send) throw new Error("SPEECH_HOST_REQUIRES_PARENT");
const answer = (reply: SpeechReply) =>
  process.send?.(reply, undefined, undefined, () => process.exit(0));
process.on("disconnect", () => process.exit(0));

async function transcribed({ directory, threads, file }: SpeechRequest): Promise<string | null> {
  const recording = await decodedRecording(file);
  if (!recording) return null;
  const model = await loadSenseVoiceModel(directory, threads);
  return model.transcribe(recording.samples, recording.rate);
}

process.once("message", (request: SpeechRequest) => {
  transcribed(request).then(
    (text) => answer({ ok: true, text }),
    (error: unknown) => {
      const code = error instanceof Error ? error.message : "";
      answer({ ok: false, code: SPEECH_CODE.test(code) ? code : "SPEECH_FAILED" });
    },
  );
});
