import { setTimeout as delay } from "node:timers/promises";
import {
  ApplicationPortError,
  type CallPicture,
  type CallView,
  type ClockPort,
  type GatewayAuthenticationContext,
  PORT_ERROR_CODES,
  type ThreadRepositoryPort,
  type VoiceBrainPort,
  VoiceCall,
  type VoiceCallEndReason,
  type VoiceCallOptions,
  type VoiceCallPace,
  type VoiceCallReport,
  type VoiceCallScope,
  type VoiceCallStorePort,
  type VoiceClock,
  VoiceCredit,
  type VoiceCreditState,
  type VoiceEarPort,
  type VoiceFrontGoneReason,
  type VoiceFrontHostPort,
  type VoiceFrontPort,
  type VoiceMachine,
  type VoicePhone,
  type VoiceSightFailureStage,
  type VoiceSightPort,
  type VoiceSpending,
  type VoiceStandIn,
  type VoiceStandIns,
  type VoiceTranscriptPort,
  type VoiceTurnJudgePort,
} from "@himawari-agent/application";
import type { VoiceUsage } from "@himawari-agent/gateway-contracts";
import type { DeviceVoiceCallLine, DeviceVoiceCallRequest } from "@himawari-agent/platform-node";
import type { ProductionVoiceThreadOptions } from "./production-voice-thread.js";

export type VoiceCallsFailureStage =
  | "ask"
  | "judge"
  | "keep"
  | "front"
  | "talk"
  | "hear"
  | "meter"
  | "record"
  | "brain"
  | VoiceSightFailureStage;

export interface VoiceCallPlace {
  readonly callId: string;
  readonly threadId: Parameters<ThreadRepositoryPort["read"]>[2];
  readonly sessionId: ProductionVoiceThreadOptions["sessionId"];
  readonly deviceId: string;
  readonly authentication: GatewayAuthenticationContext;
}

export interface ProductionVoiceCallsOptions {
  readonly scope: VoiceCallScope;
  readonly store: VoiceCallStorePort;
  readonly threads: Pick<ThreadRepositoryPort, "read">;
  readonly host: Pick<VoiceFrontHostPort, "spending" | "hourlyMicros">;
  readonly creditMicros: number;
  readonly copies: number;
  readonly creditCheckMs: number;
  readonly pace: VoiceCallPace;
  readonly words: VoiceCallOptions["words"];
  readonly clock: ClockPort;
  readonly fronts: (onMachine: (callId: string, machine: VoiceMachine) => void) => VoiceFrontPort;
  readonly standIns?: (
    machines: VoiceFrontPort | VoiceFrontGoneReason,
    onFailure: (callId: string, error: unknown) => void,
  ) => VoiceStandIns;
  readonly conversation: (place: VoiceCallPlace) => {
    readonly brain: VoiceBrainPort;
    readonly transcript: VoiceTranscriptPort;
  };
  readonly judge: VoiceTurnJudgePort;
  readonly ear?: VoiceEarPort | undefined;
  readonly onPhoneCondition?:
    | ((callId: string, condition: { readonly microphone: string; readonly words: string }) => void)
    | undefined;
  readonly onReport?: ((callId: string, report: VoiceCallReport) => void) | undefined;
  readonly sight?: (callId: string) => VoiceCallEyes;
  readonly stillAllowed: (deviceId: string) => Promise<boolean>;
  readonly onFailure: (
    stage: VoiceCallsFailureStage,
    callId: string | null,
    error: unknown,
  ) => void;
}

export interface VoiceCallEyes {
  readonly view: CallView;
  readonly sight: VoiceSightPort;
}

interface LiveCall {
  readonly place: VoiceCallPlace;
  readonly speaksItself: boolean;
  readonly creditLeft: boolean;
  standIn: VoiceStandIn | null;
  readonly eyes: VoiceCallEyes | null;
  call: VoiceCall | null;
  line: DeviceVoiceCallLine | null;
  record: Promise<void>;
}

const SPENDING_WAIT_MS = 3_000;

export const VOICE_WALL_CLOCK: VoiceClock = {
  now: () => performance.now(),
  after: (milliseconds, run) => {
    const timer = setTimeout(run, milliseconds);
    return () => clearTimeout(timer);
  },
};

const goneMicrophone = "gone-";
const phoneHearing = "ready";

function endedLine(reason: VoiceCallEndReason): DeviceVoiceCallLine {
  return {
    joined: (phone) => phone.send({ type: "ended", reason }),
    sound: () => undefined,
    received: () => undefined,
    left: () => undefined,
  };
}

export function voiceUsageOf(state: VoiceCreditState): VoiceUsage {
  return {
    spokenSeconds: state.spokenSeconds,
    leftSeconds: state.leftSeconds,
    usedMicros: state.usedMicros,
    creditMicros: state.creditMicros,
    usedUp: state.usedUp,
    resetsAt: state.nextMonthStart,
  };
}

export class ProductionVoiceCalls {
  readonly #options: ProductionVoiceCallsOptions;
  readonly #credit: VoiceCredit;
  readonly #fronts: VoiceFrontPort;
  #live: LiveCall | null = null;
  #opening: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(options: ProductionVoiceCallsOptions) {
    this.#options = options;
    this.#credit = new VoiceCredit({
      scope: options.scope,
      store: options.store,
      host: options.host,
      creditMicros: options.creditMicros,
      copies: options.copies,
      clock: options.clock,
      onMeterFailed: (error) => options.onFailure("meter", this.#live?.place.callId ?? null, error),
    });
    this.#fronts = options.fronts((callId, machine) => this.#machineIsReady(callId, machine));
  }

  async start(): Promise<void> {
    const { store, scope, clock } = this.#options;
    await store.endLeftOver({ ...scope, endedAt: clock.now() });
  }

  open(request: DeviceVoiceCallRequest): Promise<DeviceVoiceCallLine> {
    const opened = this.#opening.then(() => this.#open(request));
    this.#opening = opened.catch(() => undefined);
    return opened;
  }

  async usage(authentication: GatewayAuthenticationContext): Promise<VoiceUsage> {
    this.#mustBeOwner(authentication);
    return this.month();
  }

  async month(): Promise<VoiceUsage> {
    return voiceUsageOf(await this.#credit.state(await this.#spendingSoon()));
  }

  #spendingSoon(): Promise<VoiceSpending | null> {
    return Promise.race([this.#credit.spending(), delay(SPENDING_WAIT_MS, null)]);
  }

  show(
    from: {
      readonly authentication: GatewayAuthenticationContext;
      readonly deviceId: string;
      readonly callId: string;
    },
    picture: CallPicture,
  ): boolean {
    this.#mustBeOwner(from.authentication);
    const live = this.#live;
    if (
      !live?.eyes ||
      !live.call ||
      live.place.callId !== from.callId ||
      live.place.deviceId !== from.deviceId
    )
      return false;
    live.eyes.view.show(picture);
    return true;
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#opening;
    const live = this.#live;
    live?.call?.end("closing");
    await live?.call?.finished;
    await live?.record;
  }

  async #open(request: DeviceVoiceCallRequest): Promise<DeviceVoiceCallLine> {
    const { scope, store, threads, clock } = this.#options;
    const { authentication, callId, deviceId } = request;
    this.#mustBeOwner(authentication);
    if (this.#closed) return endedLine("closing");
    const live = this.#live;
    if (live?.place.callId === callId && live.place.deviceId === deviceId)
      return this.#lineFor(live);
    const thread = await threads.read(
      scope.ownerId,
      scope.agentId,
      request.threadId as VoiceCallPlace["threadId"],
    );
    if (thread?.status !== "active")
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "VOICE_CALL_THREAD_NOT_FOUND");
    const speaksItself = request.speaksItself && this.#options.standIns !== undefined;
    const creditLeft = !(await this.#credit.state(null)).usedUp;
    if (!creditLeft && !speaksItself) return endedLine("credit");
    const { fresh, endReason } = await store.asked({
      ...scope,
      callId,
      threadId: thread.id,
      askedAt: clock.now(),
    });
    if (!fresh)
      return endedLine(endReason === null || endReason === "restarted" ? "closing" : endReason);
    live?.call?.end("elsewhere");
    const next: LiveCall = {
      place: {
        callId,
        threadId: thread.id,
        sessionId: authentication.sessionId as VoiceCallPlace["sessionId"],
        deviceId,
        authentication,
      },
      speaksItself,
      creditLeft,
      standIn: null,
      eyes: this.#options.sight?.(callId) ?? null,
      call: null,
      line: null,
      record: Promise.resolve(),
    };
    this.#live = next;
    return this.#lineFor(next);
  }

  #mustBeOwner(authentication: GatewayAuthenticationContext): void {
    if (authentication.ownerId !== this.#options.scope.ownerId || !authentication.sessionId)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "VOICE_CALL_SCOPE_MISMATCH",
      );
  }

  #lineFor(live: LiveCall): DeviceVoiceCallLine {
    let microphoneGone = false;
    const here = () => live.line === line;
    const line: DeviceVoiceCallLine = {
      joined: (phone) => {
        live.line = line;
        if (live.call) live.call.phoneBack(phone);
        else this.#call(live, phone);
      },
      sound: (sound) => {
        if (here()) live.call?.micSound(sound);
      },
      received: (frame) => {
        const { call } = live;
        if (!here() || !call) return;
        if (frame.type === "mic") call.micAt(frame.at);
        else if (frame.type === "heard")
          call.phoneHeard({
            fromMs: frame.from,
            toMs: frame.to,
            text: frame.text,
            final: frame.final,
          });
        else if (frame.type === "condition") {
          microphoneGone = frame.microphone.startsWith(goneMicrophone);
          call.phoneListens(frame.words === phoneHearing);
          this.#options.onPhoneCondition?.(live.place.callId, {
            microphone: frame.microphone,
            words: frame.words,
          });
        } else if (frame.type === "settled") call.phoneSettled(frame.through);
        else if (frame.type === "stopped") call.phoneStopped(frame.reply, frame.playedMs);
        else if (frame.type === "played") call.phonePlayed(frame.reply, frame.playedMs);
        else if (frame.type === "view") {
          if (frame.state === "closed") live.eyes?.view.close();
          else live.eyes?.view.unchanged();
        } else call.end(microphoneGone ? "microphone" : "owner");
      },
      left: () => {
        if (live.line === null && !live.call) this.#over(live, "phone_gone");
        else if (here()) live.call?.phoneGone();
      },
    };
    return line;
  }

  #call(live: LiveCall, phone: VoicePhone): void {
    const { pace, words, judge, conversation, ear, onFailure, onReport } = this.#options;
    const { callId } = live.place;
    const { brain, transcript } = conversation(live.place);
    const call = new VoiceCall({
      id: callId,
      pace,
      words,
      phone,
      front: live.speaksItself ? this.#standInFor(live) : this.#machines(),
      brain,
      judge,
      transcript,
      ...(live.eyes ? { sight: live.eyes.sight } : {}),
      clock: VOICE_WALL_CLOCK,
      ear,
      onFailure: (stage, error) => onFailure(stage, callId, error),
      onReport: (report) => onReport?.(callId, report),
      onEnded: (reason) => {
        clearInterval(checking);
        this.#over(live, reason);
      },
    });
    live.call = call;
    const check = () => void this.#checkCredit(live);
    const checking = setInterval(check, this.#options.creditCheckMs);
    call.start();
    check();
  }

  #machines(): VoiceFrontPort {
    const { onFailure } = this.#options;
    return {
      open: (callId, handlers) =>
        this.#fronts.open(callId, {
          ...handlers,
          onGone: (reason) =>
            void this.#spendingSoon()
              .then((spending) => this.#credit.state(spending))
              .then(({ usedUp }) => handlers.onGone(usedUp ? "credit" : reason))
              .catch((error: unknown) => {
                onFailure("record", callId, error);
                handlers.onGone(reason);
              }),
        }),
    };
  }

  #standInFor(live: LiveCall): VoiceFrontPort {
    const { standIns, onFailure } = this.#options;
    if (!standIns) return this.#machines();
    const port = standIns(live.creditLeft ? this.#machines() : "credit", (callId, error) =>
      onFailure("talk", callId, error),
    );
    return {
      open: (callId, handlers) => {
        const standIn = port.open(callId, handlers);
        live.standIn = standIn;
        return standIn;
      },
    };
  }

  async #checkCredit(live: LiveCall): Promise<void> {
    const { scope, store, onFailure } = this.#options;
    const { callId, deviceId } = live.place;
    try {
      if (!(await this.#options.stillAllowed(deviceId))) {
        live.call?.end("closing");
        return;
      }
      const spending = await this.#credit.spending();
      if (spending)
        this.#record(live, () =>
          store.metered({ ...scope, callId, meteredMicros: spending.meteredMicros }),
        );
      const { usedUp }: VoiceCreditState = await this.#credit.state(spending);
      if (usedUp && live.standIn) live.standIn.machineGone("credit");
      else if (usedUp) live.call?.end("credit");
    } catch (error) {
      onFailure("record", callId, error);
    }
  }

  #machineIsReady(callId: string, machine: VoiceMachine): void {
    const live = this.#live;
    if (live?.place.callId !== callId) return;
    const { scope, store, host, clock, onFailure } = this.#options;
    const readyAt = clock.now();
    this.#record(live, async () => {
      const hourlyMicros = await host.hourlyMicros(machine).catch((error: unknown) => {
        onFailure("meter", callId, error);
        return null;
      });
      await store.ready({
        ...scope,
        callId,
        readyAt,
        hourlyMicros,
        idleSeconds: machine.idleSeconds,
      });
    });
  }

  #over(live: LiveCall, reason: VoiceCallEndReason): void {
    const { scope, store, clock } = this.#options;
    const { callId } = live.place;
    const endedAt = clock.now();
    this.#record(live, () => store.ended({ ...scope, callId, endedAt, reason }));
    if (this.#live === live) this.#live = null;
  }

  #record(live: LiveCall, write: () => Promise<void>): void {
    live.record = live.record
      .then(write)
      .catch((error: unknown) => this.#options.onFailure("record", live.place.callId, error));
  }
}
