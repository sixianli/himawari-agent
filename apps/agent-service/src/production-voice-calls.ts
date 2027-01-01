import {
  ApplicationPortError,
  type CallPicture,
  type CallSightTally,
  type CallView,
  type ClockPort,
  type GatewayAuthenticationContext,
  PORT_ERROR_CODES,
  type ThreadRepositoryPort,
  type VoiceBrainPort,
  VoiceCall,
  type VoiceCallEndReason,
  type VoiceCallFailureStage,
  type VoiceCallOptions,
  type VoiceCallPace,
  type VoiceCallReport,
  type VoiceCallScope,
  type VoiceCallStorePort,
  type VoiceClock,
  type VoiceEarPort,
  type VoicePhone,
  type VoiceReadingPort,
} from "@himawari-agent/application";
import type { DeviceVoiceCallLine, DeviceVoiceCallRequest } from "@himawari-agent/platform-node";
import type { ProductionVoiceThreadOptions } from "./production-voice-thread.js";

export type VoiceCallsFailureStage = VoiceCallFailureStage | "record" | "brain";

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
  readonly pace: VoiceCallPace;
  readonly words: VoiceCallOptions["words"];
  readonly clock: ClockPort;
  readonly conversation: (
    place: VoiceCallPlace,
    view: CallView | null,
  ) => {
    readonly brain: VoiceBrainPort;
    readonly reading: VoiceReadingPort;
  };
  readonly ear?: VoiceEarPort | undefined;
  readonly view?: (() => Promise<CallView | null>) | undefined;
  readonly stillAllowed: (deviceId: string) => Promise<boolean>;
  readonly checkAllowedMs: number;
  readonly onSight?: ((callId: string, tally: CallSightTally) => void) | undefined;
  readonly onPhoneCondition?:
    | ((callId: string, condition: { readonly microphone: string; readonly words: string }) => void)
    | undefined;
  readonly onReport?: ((callId: string, report: VoiceCallReport) => void) | undefined;
  readonly onFailure: (
    stage: VoiceCallsFailureStage,
    callId: string | null,
    error: unknown,
  ) => void;
}

interface LiveCall {
  readonly place: VoiceCallPlace;
  readonly view: CallView | null;
  call: VoiceCall | null;
  line: DeviceVoiceCallLine | null;
  record: Promise<void>;
}

export const VOICE_WALL_CLOCK: VoiceClock = {
  now: () => performance.now(),
  after: (milliseconds, run) => {
    const timer = setTimeout(run, milliseconds);
    return () => clearTimeout(timer);
  },
};

const goneMicrophone = "gone-";
const phoneHearing = /^ready(-|$)/u;

function endedLine(reason: VoiceCallEndReason): DeviceVoiceCallLine {
  return {
    joined: (phone) => phone.send({ type: "ended", reason }),
    sound: () => undefined,
    received: () => undefined,
    left: () => undefined,
  };
}

interface ShownFrom {
  readonly authentication: GatewayAuthenticationContext;
  readonly deviceId: string;
  readonly callId: string;
}

export class ProductionVoiceCalls {
  readonly #options: ProductionVoiceCallsOptions;
  #live: LiveCall | null = null;
  #lastOver: LiveCall | null = null;
  #opening: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(options: ProductionVoiceCallsOptions) {
    this.#options = options;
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

  read(from: ShownFrom, takenAtMs: number, words: string): void {
    this.#viewShownFrom(from)?.read(takenAtMs, words);
  }

  show(from: ShownFrom, picture: CallPicture): boolean {
    const view = this.#viewShownFrom(from);
    view?.show(picture);
    return view !== null;
  }

  #viewShownFrom({ authentication, callId, deviceId }: ShownFrom): CallView | null {
    this.#mustBeOwner(authentication);
    const live = this.#live;
    if (!live?.view || !live.call) return null;
    const { place } = live;
    return place.callId === callId && place.deviceId === deviceId ? live.view : null;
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
    const { scope, store, threads, clock, view } = this.#options;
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
    if (this.#lastOver?.place.callId === callId) await this.#lastOver.record;
    const { fresh, endReason } = await store.asked({
      ...scope,
      callId,
      threadId: thread.id,
      askedAt: clock.now(),
    });
    if (!fresh)
      return endedLine(endReason === null || endReason === "restarted" ? "closing" : endReason);
    const shown = (await view?.()) ?? null;
    live?.call?.end("elsewhere");
    const next: LiveCall = {
      place: {
        callId,
        threadId: thread.id,
        sessionId: authentication.sessionId as VoiceCallPlace["sessionId"],
        deviceId,
        authentication,
      },
      view: shown,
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
        switch (frame.type) {
          case "mic":
            call.micAt(frame.at);
            break;
          case "heard":
            call.phoneHeard({
              fromMs: frame.from,
              toMs: frame.to,
              text: frame.text,
              final: frame.final,
            });
            break;
          case "condition":
            microphoneGone = frame.microphone.startsWith(goneMicrophone);
            call.phoneListens(phoneHearing.test(frame.words));
            this.#options.onPhoneCondition?.(live.place.callId, {
              microphone: frame.microphone,
              words: frame.words,
            });
            break;
          case "stopped":
            call.phoneStopped(frame.reply, frame.playedMs);
            break;
          case "played":
            call.phonePlayed(frame.reply, frame.playedMs);
            break;
          case "view":
            if (frame.state === "closed") live.view?.close();
            else if (frame.state === "unchanged") live.view?.unchanged();
            else if (live.view) {
              live.view.opened();
              if (frame.state === "first_time") call.phoneShowsForTheFirstTime();
            }
            break;
          case "end":
            call.phoneHungUp(microphoneGone ? "microphone" : "owner");
            break;
          case "called":
            call.phoneCalledByName(frame.heard === "ears" ? null : frame.heard);
            break;
          case "settled":
            break;
        }
      },
      left: () => {
        if (live.line === null && !live.call) this.#over(live, "phone_gone");
        else if (here()) live.call?.phoneGone();
      },
    };
    return line;
  }

  #call(live: LiveCall, phone: VoicePhone): void {
    const { pace, words, conversation, ear, onFailure, onReport, checkAllowedMs } = this.#options;
    const { callId } = live.place;
    const { brain, reading } = conversation(live.place, live.view);
    const call = new VoiceCall({
      id: callId,
      pace,
      words,
      phone,
      brain,
      reading,
      clock: VOICE_WALL_CLOCK,
      ear,
      sees: live.view !== null,
      onFailure: (stage, error) => onFailure(stage, callId, error),
      onReport: (report) => onReport?.(callId, report),
      onEnded: (reason) => {
        clearInterval(checking);
        if (live.view) this.#options.onSight?.(callId, live.view.tally());
        live.view?.close();
        this.#over(live, reason);
      },
    });
    live.call = call;
    const checking = setInterval(() => void this.#checkAllowed(live), checkAllowedMs);
    call.start();
  }

  async #checkAllowed(live: LiveCall): Promise<void> {
    const { stillAllowed, onFailure } = this.#options;
    const { callId, deviceId } = live.place;
    try {
      if (!(await stillAllowed(deviceId))) live.call?.end("closing");
    } catch (error) {
      onFailure("record", callId, error);
    }
  }

  #over(live: LiveCall, reason: VoiceCallEndReason): void {
    const { scope, store, clock, onFailure } = this.#options;
    const { callId } = live.place;
    const endedAt = clock.now();
    live.record = live.record
      .then(() => store.ended({ ...scope, callId, endedAt, reason }))
      .catch((error: unknown) => onFailure("record", callId, error));
    this.#lastOver = live;
    if (this.#live === live) this.#live = null;
  }
}
