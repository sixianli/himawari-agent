import { Readable } from "node:stream";
import {
  parseStandbyFacts,
  parseVoicePictureLabel,
  parseVoicePictureWords,
  type StandbyFact,
  type VoicePictureLabel,
  type VoicePictureWords,
} from "@himawari-agent/gateway-contracts";
import { secretsInPicture, wordsLeftToRead } from "@himawari-agent/sensitive-capture";
import { deviceReadProblem } from "../paired-device-service.js";
import {
  SPEECH_ERROR_CODES,
  SpeechSynthesisError,
  type SpeechSynthesisPort,
} from "../speech-synthesis.js";
import type { DeviceRoutes } from "./context.js";
import { type DeviceApiRouteOptions, header, rawQuery } from "./ports.js";
import { isWholeJpeg } from "./support.js";

export function registerPicturesAndSpeechRoutes(api: DeviceRoutes) {
  const { device, authenticate, json, scope, only, perception } = api;
  const options: DeviceApiRouteOptions = api.options;
  device.post("/voice/pictures", async (request, reply) => {
    const authenticated = await authenticate(request);
    const { showInVoiceCall } = options;
    if (!showInVoiceCall) return options.sendJson(reply, 503, { code: "VOICE_SIGHT_UNAVAILABLE" });
    let label: VoicePictureLabel;
    try {
      label = parseVoicePictureLabel(rawQuery(request));
    } catch {
      return options.rejectBody(400);
    }
    const bytes = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    if (header(request, "content-type") !== "image/jpeg" || !isWholeJpeg(bytes))
      return options.rejectBody(415);
    const { callId, ...picture } = label;
    const shown = showInVoiceCall(
      {
        authentication: authenticated.authentication,
        deviceId: authenticated.device.id,
        callId,
      },
      { ...picture, mimeType: "image/jpeg", bytes: new Uint8Array(bytes) },
    );
    if (!shown) return options.sendJson(reply, 409, { code: "VOICE_CALL_NOT_LIVE" });
    return reply.code(204).send();
  });

  device.post("/voice/pictures/words", async (request, reply) => {
    const { authentication, device: shownBy } = await authenticate(request);
    let words: VoicePictureWords;
    try {
      words = parseVoicePictureWords(json(request));
    } catch {
      return options.rejectBody(400);
    }
    const { lines, shownIn } = words;
    const covered = secretsInPicture(lines, words);
    if (shownIn)
      options.readInVoiceCall?.(
        { authentication, deviceId: shownBy.id, callId: shownIn.call },
        shownIn.at,
        wordsLeftToRead(lines, covered),
      );
    return options.sendJson(reply, 200, { covered });
  });

  device.get("/speech", async (request, reply) => {
    await authenticate(request);
    if (!options.speech)
      return options.sendJson(reply, 200, { ready: false, reason: "not_connected" });
    const answer = await options.speech.forOneMoreCall();
    return options.sendJson(
      reply,
      200,
      answer.kind === "enough"
        ? { ready: true }
        : { ready: false, reason: "month_used_up", again: answer.again },
    );
  });

  device.post("/speech", async (request, reply) => {
    await authenticate(request);
    const body = json(request);
    only(body, ["text"]);
    const text = body["text"];
    if (typeof text !== "string") return options.rejectBody(400);
    if (!options.speech) return options.sendJson(reply, 503, { code: "SPEECH_UNAVAILABLE" });
    const abort = new AbortController();
    request.raw.once("close", () => abort.abort());
    let audio: Awaited<ReturnType<SpeechSynthesisPort["synthesize"]>>;
    try {
      audio = await options.speech.synthesize({ text, signal: abort.signal });
    } catch (error) {
      const code =
        error instanceof SpeechSynthesisError ? error.code : SPEECH_ERROR_CODES.UPSTREAM_FAILED;
      request.log.warn(
        {
          event: "speech.failed",
          code,
          ...(error instanceof SpeechSynthesisError && error.upstreamStatus !== undefined
            ? { upstreamStatus: error.upstreamStatus }
            : {}),
        },
        "speech synthesis failed",
      );
      const status =
        code === SPEECH_ERROR_CODES.INPUT_INVALID || code === SPEECH_ERROR_CODES.SENSITIVE_TEXT
          ? 422
          : code === SPEECH_ERROR_CODES.MONTH_USED_UP
            ? 429
            : code === SPEECH_ERROR_CODES.FIRST_AUDIO_TIMEOUT
              ? 504
              : 502;
      return options.sendJson(reply, status, { code });
    }
    const started = performance.now();
    let bytes = 0;
    const log = request.log;
    const counted = Readable.from(
      (async function* () {
        let completed = false;
        try {
          for await (const chunk of audio.chunks) {
            bytes += chunk.byteLength;
            yield Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          }
          completed = true;
        } finally {
          log.info(
            {
              event: "speech.synthesized",
              completed,
              characters: audio.characters,
              firstAudioMs: audio.firstAudioMs,
              streamMs: Math.round(performance.now() - started),
              bytes,
            },
            "speech synthesized",
          );
        }
      })(),
    );
    return reply
      .code(200)
      .header("cache-control", "no-store")
      .header("x-himawari-speech-first-audio-ms", String(audio.firstAudioMs))
      .header("x-himawari-speech-sample-rate", String(audio.sampleRate))
      .type(audio.mediaType)
      .send(counted);
  });

  device.post("/usage/report", async (request, reply) => {
    const authenticated = await authenticate(request);
    await perception().reportDeviceUsage({
      scope: scope(authenticated.authentication),
      deviceId: authenticated.device.id,
      body: json(request),
    });
    return options.sendJson(reply, 200, { accepted: true });
  });

  device.post("/read-problems", async (request, reply) => {
    const authenticated = await authenticate(request);
    const problem = deviceReadProblem(authenticated.device.id, json(request));
    if (!problem) options.rejectBody(400);
    options.devices.reportReadProblem(problem, Date.now());
    return options.sendJson(reply, 200, { accepted: true });
  });
  device.post("/standby/facts", async (request, reply) => {
    const authenticated = await authenticate(request);
    let facts: readonly StandbyFact[];
    try {
      facts = parseStandbyFacts(json(request));
    } catch {
      return options.rejectBody(400);
    }
    options.devices.reportStandby(authenticated.device.id, facts);
    return options.sendJson(reply, 200, { accepted: true });
  });
}
