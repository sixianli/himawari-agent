import type { AgentId, OwnerId, ThreadId } from "@himawari-agent/domain";
import type { VoiceCallEndReason } from "./voice-call.js";

export interface VoiceCallScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface VoiceCallRecord {
  readonly callId: string;
  readonly askedAt: string;
  readonly meteredMicros: number | null;
  readonly readyAt: string | null;
  readonly hourlyMicros: number | null;
  readonly idleSeconds: number | null;
  readonly endedAt: string | null;
  readonly endReason: VoiceCallEndReason | "restarted" | null;
}

export interface VoiceCallStorePort {
  asked(
    input: VoiceCallScope & {
      readonly callId: string;
      readonly threadId: ThreadId;
      readonly askedAt: string;
    },
  ): Promise<{ readonly fresh: boolean; readonly endReason: VoiceCallRecord["endReason"] }>;
  metered(
    input: VoiceCallScope & { readonly callId: string; readonly meteredMicros: number },
  ): Promise<void>;
  ready(
    input: VoiceCallScope & {
      readonly callId: string;
      readonly readyAt: string;
      readonly hourlyMicros: number | null;
      readonly idleSeconds: number;
    },
  ): Promise<void>;
  ended(
    input: VoiceCallScope & {
      readonly callId: string;
      readonly endedAt: string;
      readonly reason: VoiceCallEndReason;
    },
  ): Promise<void>;
  endLeftOver(input: VoiceCallScope & { readonly endedAt: string }): Promise<number>;
  since(input: VoiceCallScope & { readonly at: string }): Promise<readonly VoiceCallRecord[]>;
}

export interface VoiceMachine {
  readonly gpu: string;
  readonly cpu: number;
  readonly memoryMiB: number;
  readonly regionMultiplier: number;
  readonly idleSeconds: number;
}

export interface VoiceSpending {
  readonly meteredMicros: number;
  readonly billedMicros: number;
}

export interface VoiceFrontStarted {
  readonly over: Promise<void>;
  stop(): Promise<void>;
}

export interface VoiceFrontHostPort {
  start(input: {
    readonly className: string;
    readonly url: string;
    readonly ticket: string;
  }): Promise<VoiceFrontStarted>;
  spending(since: string): Promise<VoiceSpending>;
  hourlyMicros(machine: VoiceMachine): Promise<number>;
}
