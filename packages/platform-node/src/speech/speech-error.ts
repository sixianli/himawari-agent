export class SpeechError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "SpeechError";
    this.code = code;
  }
}

export const SPEECH_CODE = /^SPEECH_[A-Z_]{1,60}$/u;
