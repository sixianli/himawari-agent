import {
  type AgentThreadGatewayService,
  type ConfiguredCompletionsGenerationModelDescriptor,
  type DeviceConfiguration,
  type OwnerIdentityStatePort,
  RUN_THINKING_LEVELS,
  type RunLifecyclePort,
  type ThreadCommandService,
} from "@himawari-agent/application";
import {
  type DeviceChatModelPort,
  DevicePushService,
  PairedDeviceService,
} from "@himawari-agent/platform-node";
import type { HttpContext } from "./http-context.js";
import { devicePresenceId, PushPresence } from "./production-push-outbox.js";
import { createProductionVoice } from "./production-voice.js";

const VOICE_COMMAND_PATH = "/api/device/v1/voice";

export interface DevicesNeeds {
  readonly deviceConfiguration: DeviceConfiguration;
  readonly identityState: OwnerIdentityStatePort;
  readonly approvalRuns: RunLifecyclePort;
  readonly threadCommands: ThreadCommandService;
  readonly threadGateway: AgentThreadGatewayService;
  readonly takesPictures: (modelRef: string | undefined) => boolean;
  readonly deviceModels: DeviceChatModelPort | undefined;
  readonly chatModel: ConfiguredCompletionsGenerationModelDescriptor | undefined;
}

export function openDevices(
  http: HttpContext,
  {
    deviceConfiguration,
    identityState,
    approvalRuns,
    threadCommands,
    threadGateway,
    takesPictures,
    deviceModels,
    chatModel,
  }: DevicesNeeds,
) {
  const {
    repository,
    ownerId,
    agentId,
    now,
    options,
    configuration,
    threads,
    authority,
    payloadProtector,
    clock,
  } = http;
  const pairedDevices = new PairedDeviceService({
    store: repository.pairedDevices(),
    configuration: () => deviceConfiguration,
    ownerActive: async (scope) => {
      if (scope.ownerId !== ownerId || scope.agentId !== agentId) return false;
      return (await identityState.readByOwner(ownerId))?.status === "active";
    },
    ownerSubject: async (scope) => {
      if (scope.ownerId !== ownerId || scope.agentId !== agentId) return undefined;
      const binding = await identityState.readByOwner(ownerId);
      return binding?.status === "active" ? binding.externalSubjectRef : undefined;
    },
    now,
    ...(options.onDeviceWarning ? { onWarning: options.onDeviceWarning } : {}),
    prepareRevoke: async (deviceId) => {
      const report = (error: unknown) => options.onDevicePushFailed?.(error);
      const last = await Promise.all([
        options.pushOutbox?.applePush?.prepareWipe(deviceId).catch(report),
        options.deviceActions?.service.leaving(deviceId).catch(report),
      ]);
      return async () => {
        for (const step of last) await step?.().catch(report);
      };
    },
  });
  const voice = createProductionVoice({
    configuration,
    calls: options.liveCalls,
    ahead: options.askAhead,
    judge: options.judge,
    store: repository.voiceCalls(),
    threads,
    runs: approvalRuns,
    commands: threadCommands,
    approvals: repository.authorizationStore(),
    gateway: threadGateway,
    live: options.live,
    authority: () => ({
      deploymentId: configuration.deploymentId,
      authorityEpoch: authority.authorityEpoch,
      fencingToken: authority.fencingToken,
    }),
    modelTakesPictures: async () =>
      takesPictures(
        (await deviceModels?.ownerChoice({ ownerId, agentId }))?.modelRef ?? chatModel?.ref,
      ),
    modelSelection: async () => {
      const choice = await deviceModels?.ownerChoice({ ownerId, agentId });
      const thinkingLevel = RUN_THINKING_LEVELS.find((level) => level === choice?.thinkingLevel);
      return choice && thinkingLevel ? { modelRef: choice.modelRef, thinkingLevel } : null;
    },
    readAloud: (runId) => options.openingLine?.readAloud(runId),
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    clock: { now: clock },
    wake: () => options.onCommandAccepted?.(VOICE_COMMAND_PATH),
    stillAllowed: (deviceId) => pairedDevices.stillActive(deviceId),
    onFailure: (stage, callId, error) => options.onVoiceFailure?.(stage, callId, error),
    onReport: options.onVoiceReport,
    onPhoneCondition: options.onVoicePhoneCondition,
    onSight: options.onVoiceSight,
    ear: options.voiceEar,
  });
  const pushPresence = options.pushOutbox?.presence ?? new PushPresence();
  const applePush = options.pushOutbox?.applePush;
  const devicePush = new DevicePushService({
    store: repository.applePush(),
    configuration: () => (applePush ? configuration.runPolicy?.applePush : undefined),
    now,
    onPresence: (deviceId, visible, at) =>
      pushPresence.beat(devicePresenceId(deviceId), visible, at),
    onRegistered: (_deviceId, pushType) => {
      if (pushType === "widgets") applePush?.requestWidgetRefresh();
    },
    onPhoneActivity: (_deviceId, callId) => options.phone?.lockScreenArrived(callId),
  });
  return { pairedDevices, devicePush, applePush, voice };
}
