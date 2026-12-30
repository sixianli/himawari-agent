import { randomUUID } from "node:crypto";
import type {
  AgentThreadGatewayPort,
  AuthorizationStorePort,
  ClockPort,
  GovernedApprovalRequest,
  JudgmentPort,
  PayloadProtectorPort,
  PayloadStorePort,
  PhoneTalkModelPort,
  ProductConfiguration,
  RunModelSelection,
  ThreadCommandService,
  ThreadRepositoryPort,
  VoiceCallPace,
  VoiceCallStorePort,
  VoiceCallViewConfiguration,
  VoiceEarPort,
  VoiceFrontHostPort,
  VoiceSaid,
  VoiceSightWords,
  VoiceStandInPace,
  VoiceStandInWords,
} from "@himawari-agent/application";
import {
  CallView,
  VoiceSight,
  VoiceSightJudgment,
  VoiceStandIns,
  VoiceTurnJudgment,
  voiceSoul,
} from "@himawari-agent/application";
import {
  type ThreadExecutionEventsSubscription,
  type ThreadGatewayCommand,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import {
  type AmphionVoiceFrontPace,
  type AmphionVoiceFrontWords,
  DialedVoiceFronts,
  ModalVoiceHost,
  VOICE_FRONT_SOCKET_PATH,
  VoiceFrontLines,
} from "@himawari-agent/platform-node";
import {
  renderPrompt,
  VOICE_FRONT_BEFORE,
  VOICE_FRONT_CANNOT_SEE,
  VOICE_FRONT_HANDS_OVER,
  VOICE_FRONT_NAME,
  VOICE_FRONT_NEVER_CLAIMS,
} from "@himawari-agent/prompt-catalog";
import { redactForExternalText, sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";
import { resolveConfiguredSecretRequirement } from "./production-model-composition.js";
import { ProductionVoiceBrain } from "./production-voice-brain.js";
import {
  ProductionVoiceCalls,
  type ProductionVoiceCallsOptions,
  VOICE_WALL_CLOCK,
  type VoiceCallEyes,
} from "./production-voice-calls.js";
import type { VoicePictureModels } from "./production-voice-pictures.js";
import { ProductionVoiceThread } from "./production-voice-thread.js";

const CALL_PACE: Omit<VoiceCallPace, "quietMs"> = {
  beatMs: 80,
  micSlackMs: 240,
  settleMs: 1_500,
  noReplyMs: 3_000,
  pauseBeforeFrontMs: 1_500,
  stopReportMs: 1_000,
  phoneGoneMs: 30_000,
  millisecondsPerLetter: 210,
  paceLetters: 12,
  lastWordsLetters: 4,
  rememberedExchanges: 4,
  rememberedLetters: 300,
  meaningMs: 1_000,
  own: {
    blockMs: 20,
    speechMs: 160,
    pauseMs: 500,
    againMs: 700,
    waitForPhoneMs: 1_500,
    phoneMissesMs: 3_000,
    longestMs: 15_000,
    leadMs: 300,
    quietestSpeech: 0.003,
    aboveNoise: 3,
  },
};
const FRONT_PACE: AmphionVoiceFrontPace = {
  progressGapMs: 15_000,
  progressSettleMs: 2_000,
  ownerPauseMs: 1_200,
};
const SPOKEN_WORDS = {
  restIsWritten: "……剩下的写在聊天里了。",
  failed: "这件事没办成，我把情况写在聊天里了。",
};
const STAND_IN_PACE: VoiceStandInPace = {
  pauseMs: 900,
  speakingWithoutWordsMs: 2_000,
  quietBeforeSwapMs: 600,
  longestPerLetterMs: 400,
  playedReportMs: 5_000,
  checkMs: 800,
  moreMs: 1_500,
};
const STAND_IN_WORDS: VoiceStandInWords = {
  ...SPOKEN_WORDS,
  asksOwner: (title) => `在等你同意：${title}。你说同意，或者在手机上点同意都行。`,
};
const FRONT_WORDS: AmphionVoiceFrontWords = {
  ...SPOKEN_WORDS,
  said: (before) => renderPrompt(VOICE_FRONT_BEFORE, { lines: before.map(spokenLine).join("\n") }),
  asksOwner: (title) => `在等用户同意：${title}。用户说同意，或者在手机上点同意都行。`,
};
const SIGHT_WORDS: VoiceSightWords = {
  needsThought: "这个光看画面我还答不准，不敢乱说。你拍张照片发到聊天里，我再仔细看。",
  lookFailed: "刚才那一眼没看成，你再举一下，再问我一次。",
};
const CREDIT_CHECK_MS = 60_000;

function spokenLine({ role, text }: VoiceSaid): string {
  return `${role === "owner" ? "用户" : "你"}：${text}`;
}

export interface ProductionVoiceOptions {
  readonly configuration: ProductConfiguration;
  readonly judge?: JudgmentPort | undefined;
  readonly voiceTalk?: ((modelRef: string) => PhoneTalkModelPort) | undefined;
  readonly resolveSecret: (secretRef: string, secretVersion: string) => Promise<string>;
  readonly store: VoiceCallStorePort;
  readonly threads: ThreadRepositoryPort;
  readonly commands: ThreadCommandService;
  readonly approvals: Pick<AuthorizationStorePort, "listApprovals">;
  readonly gateway: Pick<AgentThreadGatewayPort, "watchExecution">;
  readonly authority: () => ThreadGatewayCommand["authority"];
  readonly modelSelection: () => Promise<RunModelSelection | null>;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly wake: () => void;
  readonly readAloud?: (runId: string) => void;
  readonly ear?: VoiceEarPort | undefined;
  readonly stillAllowed: ProductionVoiceCallsOptions["stillAllowed"];
  readonly onFailure: ProductionVoiceCallsOptions["onFailure"];
  readonly onReport?: ProductionVoiceCallsOptions["onReport"];
  readonly onPhoneCondition?: ProductionVoiceCallsOptions["onPhoneCondition"];
  readonly soul?: () => Promise<string | undefined>;
  readonly voicePictures?: ((view: VoiceCallViewConfiguration) => VoicePictureModels) | undefined;
  readonly host?: VoiceFrontHostPort;
  readonly frontLines?: VoiceFrontLines;
}

export interface ProductionVoice {
  readonly calls: ProductionVoiceCalls;
  readonly fronts: VoiceFrontLines;
}

function approvalTitle(approval: GovernedApprovalRequest): string {
  return approval.display?.displayTitle ?? approval.intentSnapshot.capabilityRef;
}

function eyesFor(
  { configuration, voicePictures, onFailure }: ProductionVoiceOptions,
  asking: JudgmentPort,
): ((callId: string) => VoiceCallEyes) | null {
  const settings = configuration.voiceCall?.view;
  if (!settings) return null;
  const pictures = voicePictures?.(settings);
  if (!pictures) throw new Error("VOICE_CALL_EYE_REQUIRED");
  const { minConfidence } = asking.settings("voiceSight") ?? {};
  if (minConfidence === undefined) throw new Error("VOICE_SIGHT_JUDGE_REQUIRED");
  const judge = new VoiceSightJudgment(asking, minConfidence);
  return (callId) => {
    const view = new CallView({
      keepMs: settings.keepSeconds * 1000,
      keepPictures: settings.keepPictures,
      now: () => performance.now(),
    });
    return {
      view,
      sight: new VoiceSight({
        view,
        judge,
        ...pictures,
        glancePictures: settings.glancePictures,
        words: SIGHT_WORDS,
        onFailure: (stage, error) => onFailure(stage, callId, error),
      }),
    };
  };
}

export function createProductionVoice(options: ProductionVoiceOptions): ProductionVoice | null {
  const { configuration, threads, payloads, protector, clock, onFailure } = options;
  const voice = configuration.voiceCall;
  if (!voice) return null;
  if (!options.judge) throw new Error("VOICE_CALL_JUDGE_REQUIRED");
  const { ownerId, agentId } = configuration;
  const secret = (secretRef: string) => {
    const required = resolveConfiguredSecretRequirement(configuration, secretRef);
    if (!required) throw new Error("VOICE_CALL_SECRET_REQUIRED");
    return () => options.resolveSecret(required.secretRef, required.secretVersion);
  };
  const host =
    options.host ??
    new ModalVoiceHost({
      app: voice.host.app,
      method: voice.host.method,
      credential: secret(voice.host.secretRef),
    });
  const judge = new VoiceTurnJudgment(options.judge);
  const { talkModelRef } = voice;
  const talk = talkModelRef === undefined ? undefined : options.voiceTalk?.(talkModelRef);
  if (talkModelRef !== undefined && !talk) throw new Error("VOICE_CALL_TALK_REQUIRED");
  const sight = eyesFor(options, options.judge);
  const lines = options.frontLines ?? new VoiceFrontLines();
  const front = [
    VOICE_FRONT_NAME,
    VOICE_FRONT_HANDS_OVER,
    VOICE_FRONT_NEVER_CLAIMS,
    ...(sight ? [VOICE_FRONT_CANNOT_SEE] : []),
  ].map(({ text }) => text);
  let soul: string | undefined;
  const carrySoul = async () => {
    try {
      soul = (await options.soul?.()) ?? soul;
    } catch (error) {
      onFailure("front", "soul", error);
    }
  };
  void carrySoul();
  const readText = async (contentRef: string) => {
    const payload = await payloads.get(contentRef);
    if (!payload) throw new Error("VOICE_CALL_ANSWER_MISSING");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await protector.unprotect({ ownerId, agentId, payload }),
    );
  };
  const calls = new ProductionVoiceCalls({
    scope: { ownerId, agentId },
    store: options.store,
    threads,
    host,
    creditMicros: voice.monthlyCreditMicros,
    copies: voice.host.classNames.length,
    creditCheckMs: CREDIT_CHECK_MS,
    pace: { ...CALL_PACE, quietMs: voice.quietSeconds * 1000 },
    words: SPOKEN_WORDS,
    clock,
    judge,
    ear: options.ear,
    onReport: options.onReport,
    onPhoneCondition: options.onPhoneCondition,
    ...(sight ? { sight } : {}),
    stillAllowed: options.stillAllowed,
    onFailure,
    fronts: (onMachine) =>
      new DialedVoiceFronts({
        host,
        lines,
        url: `wss://${new URL(configuration.publicOrigin).host}${VOICE_FRONT_SOCKET_PATH}`,
        waitMs: voice.frontWaitSeconds * 1000,
        classNames: voice.host.classNames,
        preferFirstMs: voice.host.preferFirstSeconds * 1000,
        startupMs: voice.host.startupSeconds * 1000,
        session: {
          ...voice.session,
          get guidelines() {
            return soul === undefined ? front : [...front, voiceSoul(soul)];
          },
        },
        words: FRONT_WORDS,
        pace: FRONT_PACE,
        redaction: () => {
          const known = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
          return (text) => redactForExternalText(text, known).text;
        },
        onMachine,
        onFailure: (callId, error) => onFailure("front", callId, error),
      }),
    ...(talk
      ? {
          standIns: (machines, whenFailed) =>
            new VoiceStandIns({
              talk,
              soul: () => soul,
              check: judge,
              machines,
              pace: STAND_IN_PACE,
              words: STAND_IN_WORDS,
              clock: VOICE_WALL_CLOCK,
              onFailure: whenFailed,
            }),
        }
      : {}),
    conversation: ({ callId, threadId, sessionId, deviceId, authentication }) => {
      void carrySoul();
      const thread = new ProductionVoiceThread({
        ownerId,
        agentId,
        threadId,
        sessionId,
        deviceId,
        callId,
        threads,
        commands: options.commands,
        modelSelection: options.modelSelection,
        payloads,
        protector,
        clock,
      });
      const brain = new ProductionVoiceBrain({
        ownerId,
        agentId,
        threadId,
        thread,
        threads,
        wake: options.wake,
        ...(options.readAloud ? { readAloud: options.readAloud } : {}),
        readText,
        waitingApprovals: async () => {
          const now = clock.now();
          const pending = (await options.approvals.listApprovals(ownerId, agentId, {
            status: "pending",
          })) as readonly GovernedApprovalRequest[];
          return pending
            .filter(
              (approval) =>
                approval.expiresAt > now && approval.intentSnapshot?.threadId === threadId,
            )
            .map((approval) => ({ approvalId: approval.id, title: approvalTitle(approval) }));
        },
        watch: (signal) => {
          const watch = options.gateway.watchExecution?.bind(options.gateway);
          if (!watch) throw new Error("THREAD_EXECUTION_EVENTS_NOT_INSTALLED");
          const id = `voice-call:${randomUUID()}`;
          return watch(
            authentication,
            threadGatewayMessageSchema.parse({
              schemaVersion: "gateway.thread.v3",
              kind: "subscription",
              type: "thread.execution_events",
              messageId: id,
              correlationId: id,
              causationId: null,
              scope: { ownerId, agentId },
              authority: options.authority(),
              actor: { actorType: "owner", actorId: ownerId },
              payload: { threadId },
            }) as ThreadExecutionEventsSubscription,
            signal,
          );
        },
        onFailure: (error) => onFailure("brain", callId, error),
      });
      return { brain, transcript: thread };
    },
  });
  return { calls, fronts: lines };
}
