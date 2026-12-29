import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HUMAN_VOICE_FILE } from "../../packages/platform-node/src/speech/human-voice.ts";
import { SENSE_VOICE_SOURCE } from "../../packages/platform-node/src/speech/local-speech.ts";
import {
  humanVoiceFromTheMicrophone,
  toneSpeech,
  windFromTheMicrophone,
} from "../fixtures/tone-speech.ts";

const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

async function ear(onlyHumanVoice: boolean) {
  const { speech, close } = await toneSpeech({ onlyHumanVoice });
  const listening = speech.listen();
  cleanups.push(close, () => listening.close());
  return listening;
}

describe("服务器代听：先确认是人声，再写字", () => {
  it("风声不写字，真人说的话写；不先确认的话，风声也会写出字来", async () => {
    const wind = windFromTheMicrophone(2);
    expect(await (await ear(false)).writeDown(wind)).not.toBe("");
    const listening = await ear(true);
    expect(await listening.writeDown(wind)).toBe("");
    expect(await listening.writeDown(await humanVoiceFromTheMicrophone())).not.toBe("");
  });

  it("只有零点三秒的短话也算人声", async () => {
    const short = (await humanVoiceFromTheMicrophone()).subarray(16_000, 16_000 + 9_600);
    const quiet = Buffer.alloc(9_600);
    expect(await (await ear(true)).writeDown(Buffer.concat([quiet, short, quiet]))).not.toBe("");
  });

  it("生产用的就是这里考过的那一份人声检测", async () => {
    const tested = await readFile(
      path.resolve(import.meta.dirname, "../fixtures/speech", HUMAN_VOICE_FILE),
    );
    expect(SENSE_VOICE_SOURCE.files[HUMAN_VOICE_FILE]).toMatchObject({
      sha256: createHash("sha256").update(tested).digest("hex"),
      bytes: tested.length,
    });
  });
});
