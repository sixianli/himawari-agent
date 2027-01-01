import {
  decideVoiceCommand,
  isVoiceScore,
  PHONE_VOICE_PROOF_PREFIX,
  TALK_PROOF_PREFIX,
  type ThreadGatewayRequestMessage,
  VOICE_HEARD_NAME_MAXIMUM_CHARACTERS,
  VOICE_TRIGGERS,
  type VoiceEvidence,
  type VoiceTrigger,
} from "@himawari-agent/application";
import {
  CHAT_IMAGE_DATA_URL,
  THREAD_GATEWAY_SCHEMA_VERSION,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import type { AuthenticatedDeviceRequest } from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import { MACHINE_STRING, rawQuery } from "./ports.js";
import {
  ATTACHMENT_REQUEST_ID,
  DEVICE_PROOF_PREFIX,
  ISO_MILLISECONDS,
  MESSAGE_ID_PATTERN,
  MESSAGE_TEXT_MAXIMUM,
  presentDeviceAttachments,
  stableSuffix,
  UTTERANCE_ID_PATTERN,
} from "./support.js";

const VOICE_KEYS = [
  "trigger",
  "speakerScore",
  "inputRoute",
  "inEar",
  "loudnessScore",
  "heardName",
] as const;

const VOICE_INPUT_ROUTES = ["airpods", "device_microphone", "wearable_microphone"] as const;

function isHeardName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const length = [...value].length;
  return (
    length >= 1 &&
    length <= VOICE_HEARD_NAME_MAXIMUM_CHARACTERS &&
    value.trim() === value &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}

const VOICE_COMMAND_UNCONFIRMED_CODE = "VOICE_COMMAND_UNCONFIRMED" as const;

function parseVoiceEvidence(value: unknown): VoiceEvidence | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const voice = value as Record<string, unknown>;
  if (Object.keys(voice).some((key) => !(VOICE_KEYS as readonly string[]).includes(key)))
    return null;
  const { trigger, speakerScore, inputRoute, inEar, loudnessScore, heardName } = voice;
  if (!(VOICE_TRIGGERS as readonly unknown[]).includes(trigger)) return null;
  if (speakerScore !== undefined && !isVoiceScore(speakerScore)) return null;
  if (loudnessScore !== undefined && !isVoiceScore(loudnessScore)) return null;
  if (inEar !== undefined && typeof inEar !== "boolean") return null;
  if (inputRoute !== undefined && !(VOICE_INPUT_ROUTES as readonly unknown[]).includes(inputRoute))
    return null;
  if (heardName !== undefined && (trigger === "hands_on" || !isHeardName(heardName))) return null;
  return {
    trigger: trigger as VoiceTrigger,
    speakerScore: (speakerScore as number | undefined) ?? null,
    inputRoute: (inputRoute as VoiceEvidence["inputRoute"] | undefined) ?? null,
    inEar: (inEar as boolean | undefined) ?? null,
    loudnessScore: (loudnessScore as number | undefined) ?? null,
    heardName: (heardName as string | undefined) ?? null,
  };
}

export function registerMessagesRoutes(api: DeviceRoutes) {
  const { options, scope, now, device, authenticate, json, only } = api;
  const submitOwnerMessage = async (input: {
    readonly authenticated: AuthenticatedDeviceRequest;
    readonly messageId: string;
    readonly threadId: string;
    readonly expectedRevision: number;
    readonly text: string;
    readonly proofPrefix: string;
  }) => {
    const { authenticated } = input;
    const { authentication } = authenticated;
    const suffix = stableSuffix(authenticated.device.id, input.messageId);
    const contentRef = await options.protectText({
      authentication,
      idempotencyKey: `device-content:${suffix}`,
      content: input.text,
    });
    const resultRef = await options.protectText({
      authentication,
      idempotencyKey: `device-result:${suffix}`,
      content: "thread-action:submit",
    });
    const idempotencyKey = `device-message:${suffix}`;
    const choice = options.chatModels
      ? await options.chatModels.ownerChoice(scope(authentication))
      : null;
    const command = threadGatewayMessageSchema.parse({
      schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
      kind: "command",
      type: choice ? "thread.message.submit_configured" : "thread.message.submit",
      messageId: `command:${suffix}`,
      correlationId: `correlation:${suffix}`,
      causationId: null,
      scope: { ownerId: authentication.ownerId, agentId: options.authority.agentId },
      authority: {
        deploymentId: options.authority.deploymentId,
        authorityEpoch: options.authority.authorityEpoch,
        fencingToken: options.authority.fencingToken,
      },
      actor: { actorType: "owner", actorId: authentication.ownerId },
      idempotencyKey,
      payload: {
        ...(choice ? { modelRef: choice.modelRef, thinkingLevel: choice.thinkingLevel } : {}),
        threadId: input.threadId,
        expectedRevision: input.expectedRevision,
        messageId: `message:${suffix}`,
        turnId: `turn:${suffix}`,
        runId: `run:${suffix}`,
        sessionId: authentication.sessionId,
        contentRef,
        sourceProofRef: `${input.proofPrefix}${authenticated.device.id}`,
        dataClassification: "private",
        occurredAt: now().toISOString(),
        resultRef,
      },
    }) as ThreadGatewayRequestMessage;
    return options.threadGateway.request(authentication, command);
  };

  device.post("/messages", async (request, reply) => {
    const authenticated = await authenticate(request);
    const { authentication } = authenticated;
    const body = json(request);
    if (
      Object.keys(body).some(
        (key) =>
          ![
            "messageId",
            "threadId",
            "expectedRevision",
            "text",
            "utteranceId",
            "voice",
            "spoken",
          ].includes(key),
      ) ||
      (body["spoken"] !== undefined && (body["spoken"] !== true || body["voice"] !== undefined)) ||
      (body["voice"] !== undefined &&
        (body["utteranceId"] === undefined || parseVoiceEvidence(body["voice"]) === null)) ||
      (body["utteranceId"] !== undefined &&
        (typeof body["utteranceId"] !== "string" ||
          !UTTERANCE_ID_PATTERN.test(body["utteranceId"]))) ||
      typeof body["messageId"] !== "string" ||
      !MESSAGE_ID_PATTERN.test(body["messageId"]) ||
      typeof body["threadId"] !== "string" ||
      !MACHINE_STRING.test(body["threadId"]) ||
      !Number.isSafeInteger(body["expectedRevision"]) ||
      (body["expectedRevision"] as number) < 1 ||
      typeof body["text"] !== "string" ||
      body["text"].trim().length === 0 ||
      body["text"].length > MESSAGE_TEXT_MAXIMUM
    )
      options.rejectBody(400);
    let heardByPhone = false;
    if (body["voice"] !== undefined) {
      const evidence = parseVoiceEvidence(body["voice"]) as VoiceEvidence;
      const verdict = decideVoiceCommand(evidence, options.voiceGates?.());
      if (!verdict.accepted)
        return options.sendJson(reply, 409, {
          error: { code: VOICE_COMMAND_UNCONFIRMED_CODE, reason: verdict.reason },
        });
      heardByPhone = evidence.trigger !== "hands_on";
    }
    if (typeof body["utteranceId"] === "string")
      options.prefetch?.settle({
        deviceId: authenticated.device.id,
        utteranceId: body["utteranceId"],
        finalText: body["text"] as string,
      });
    const accepted = await submitOwnerMessage({
      authenticated,
      messageId: body["messageId"] as string,
      threadId: body["threadId"] as string,
      expectedRevision: body["expectedRevision"] as number,
      text: body["text"] as string,
      proofPrefix: heardByPhone
        ? PHONE_VOICE_PROOF_PREFIX
        : body["spoken"] === true
          ? TALK_PROOF_PREFIX
          : DEVICE_PROOF_PREFIX,
    });
    if (typeof body["utteranceId"] === "string" && options.perception)
      await options.perception.recordCommandUtterance(scope(authentication), body["utteranceId"]);
    return options.sendJson(reply, 200, accepted);
  });

  device.post("/voice-timing", async (request, reply) => {
    const { device: paired, authentication } = await authenticate(request);
    if (!options.recordVoiceTiming) return options.rejectNotAllowed();
    const body = json(request);
    only(body, ["messageId", "saidAt", "firstTextAt", "firstSoundAt"]);
    const { messageId, saidAt, firstTextAt, firstSoundAt } = body;
    const instant = (value: unknown): value is string =>
      typeof value === "string" && ISO_MILLISECONDS.test(value) && !Number.isNaN(Date.parse(value));
    if (
      typeof messageId !== "string" ||
      !MESSAGE_ID_PATTERN.test(messageId) ||
      !instant(saidAt) ||
      !instant(firstTextAt) ||
      (firstSoundAt !== null && !instant(firstSoundAt))
    )
      return options.rejectBody(400);
    const outcome = await options.recordVoiceTiming({
      authentication,
      messageId,
      runId: `run:${stableSuffix(paired.id, messageId)}`,
      saidAt,
      firstTextAt,
      firstSoundAt,
    });
    if (outcome === "unknown_run") return options.rejectBody(404);
    return options.sendJson(reply, 200, { recorded: true });
  });

  device.get("/voice-timing", async (request, reply) => {
    await authenticate(request);
    if (!options.listVoiceTiming) return options.rejectNotAllowed();
    const query = new URLSearchParams(rawQuery(request));
    const requested = query.get("limit");
    if (requested !== null && !/^[1-9][0-9]{0,5}$/.test(requested)) return options.rejectBody(400);
    const limit = Math.min(requested === null ? 20 : Number(requested), 50);
    return options.sendJson(reply, 200, { items: await options.listVoiceTiming(limit) });
  });

  device.post("/attachments", async (request, reply) => {
    const { device: paired, authentication } = await authenticate(request);
    const chat = options.chatAttachments?.();
    if (!chat) return options.rejectNotAllowed();
    const body = json(request);
    only(body, ["requestId", "content", "as"]);
    const { requestId, content } = body;
    const kind = body["as"];
    if (
      typeof requestId !== "string" ||
      !ATTACHMENT_REQUEST_ID.test(requestId) ||
      typeof content !== "string" ||
      content.length === 0 ||
      kind !== "image"
    )
      return options.rejectBody(400);
    if (!chat.images) return options.rejectBody(415);
    const limits = presentDeviceAttachments(options.configuration(), chat);
    if (content.length > limits.imageCharacters) return options.rejectBody(413);
    if (!CHAT_IMAGE_DATA_URL.test(content)) return options.rejectBody(400);
    const ref = await options.protectText({
      authentication,
      idempotencyKey: `device-attachment:${stableSuffix(paired.id, requestId)}`,
      content,
      contentType: "text/x-himawari-image",
    });
    return options.sendJson(reply, 201, { ref });
  });
  return submitOwnerMessage;
}
