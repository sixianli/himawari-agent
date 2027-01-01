import { randomUUID } from "node:crypto";
import type {
  AgentThreadGatewayPort,
  AuthorizationStorePort,
  ClockPort,
  GovernedApprovalRequest,
  PayloadProtectorPort,
  PayloadStorePort,
  ProductConfiguration,
  RunModelSelection,
  ThreadCommandService,
  ThreadRepositoryPort,
  VoiceCallPace,
  VoiceCallStorePort,
  VoiceCallWords,
  VoiceEarPort,
} from "@himawari-agent/application";
import { CallView } from "@himawari-agent/application";
import {
  type ThreadExecutionEventsSubscription,
  type ThreadGatewayCommand,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import type { LiveCalls } from "./live-calls.js";
import { ProductionSentAway, type ProductionSentAwayOptions } from "./production-sent-away.js";
import {
  type AskAheadPort,
  ProductionVoiceBrain,
  type ProductionVoiceBrainOptions,
} from "./production-voice-brain.js";
import {
  ProductionVoiceCalls,
  type ProductionVoiceCallsOptions,
} from "./production-voice-calls.js";
import { ProductionVoiceThread } from "./production-voice-thread.js";

const CALL_PACE: Omit<VoiceCallPace, "quietMs"> = {
  askAheadMs: 400,
  pauseMs: 900,
  speakingWithoutWordsMs: 2_000,
  lastWordsMs: 1_500,
  moreMs: 1_500,
  stopReportMs: 1_000,
  longestPerLetterMs: 400,
  playedReportMs: 5_000,
  resultComingMs: 4_500,
  phoneGoneMs: 30_000,
  called: { quietMs: 15_000, nothingSaidMs: 8_000 },
  millisecondsPerLetter: 210,
  paceLetters: 12,
  lastWordsLetters: 4,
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
export const CALL_WORDS: VoiceCallWords = {
  restIsWritten: "……剩下的写在聊天里了。",
  tryingAgain: "刚才没连上，我再试一次。",
  failed: "这次没答上来。你那句话留在聊天里，点一下就能再试。",
  notKept: "刚才那句没存下来，你再说一遍。",
  firstLook: "旁边要是有写着密码的纸，先挪开。",
  asksOwner: (title) => `在等你同意：${title}。你说同意，或者在手机上点同意都行。`,
  asksOwnerAloud: "有一件事等你同意，在手机上看一眼再点。",
  answerIsWritten: "发到聊天里了。",
};
const CHECK_ALLOWED_MS = 60_000;

export interface ProductionVoiceOptions {
  readonly configuration: ProductConfiguration;
  readonly calls?: LiveCalls | undefined;
  readonly ahead?: AskAheadPort | undefined;
  readonly judge: ProductionSentAwayOptions["judge"];
  readonly store: VoiceCallStorePort;
  readonly threads: ThreadRepositoryPort;
  readonly runs: ProductionVoiceBrainOptions["runs"];
  readonly commands: ThreadCommandService;
  readonly approvals: Pick<AuthorizationStorePort, "listApprovals">;
  readonly gateway: Pick<AgentThreadGatewayPort, "watchExecution">;
  readonly live: ProductionVoiceBrainOptions["live"] | undefined;
  readonly authority: () => ThreadGatewayCommand["authority"];
  readonly modelTakesPictures: () => Promise<boolean>;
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
  readonly onSight?: ProductionVoiceCallsOptions["onSight"];
}

export interface ProductionVoice {
  readonly calls: ProductionVoiceCalls;
}

function approvalTitle(approval: GovernedApprovalRequest): string {
  return approval.display?.displayTitle ?? approval.intentSnapshot.capabilityRef;
}

export function createProductionVoice(options: ProductionVoiceOptions): ProductionVoice | null {
  const { configuration, threads, payloads, protector, clock, onFailure } = options;
  const voice = configuration.voiceCall;
  if (!voice) return null;
  const { calls: liveCalls, live } = options;
  if (!liveCalls) throw new Error("VOICE_CALL_REGISTER_REQUIRED");
  if (!live) throw new Error("VOICE_CALL_LIVE_WORDS_REQUIRED");
  const { ownerId, agentId } = configuration;
  const { view } = voice;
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
    pace: { ...CALL_PACE, quietMs: voice.quietSeconds * 1000 },
    words: CALL_WORDS,
    clock,
    ear: options.ear,
    ...(view
      ? {
          view: async () =>
            (await options.modelTakesPictures())
              ? new CallView({
                  keepMs: view.keepSeconds * 1000,
                  keepPictures: view.keepPictures,
                  now: () => performance.now(),
                })
              : null,
        }
      : {}),
    stillAllowed: options.stillAllowed,
    checkAllowedMs: CHECK_ALLOWED_MS,
    onReport: options.onReport,
    onPhoneCondition: options.onPhoneCondition,
    onSight: options.onSight,
    onFailure,
    conversation: ({ callId, threadId, sessionId, deviceId, authentication }, shown) => {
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
        callId,
        ownerId,
        agentId,
        threadId,
        thread,
        threads,
        runs: options.runs,
        calls: liveCalls,
        view: shown,
        ahead: options.ahead ?? null,
        sentAway: new ProductionSentAway({
          ownerId,
          agentId,
          threads,
          payloads,
          protector,
          judge: options.judge,
          onFailure: (error) => onFailure("brain", callId, error),
        }),
        clock,
        wake: options.wake,
        live,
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
            .map((approval) => ({
              approvalId: approval.id,
              runId: approval.intentSnapshot.runId,
              title: approvalTitle(approval),
            }));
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
      return { brain, reading: thread };
    },
  });
  return { calls };
}
