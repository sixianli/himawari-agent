import type {
  ApplePushConfiguration,
  ApplePushSenderPort,
  ApplePushSendResult,
  ApplePushStorePort,
  ClockPort,
  PairedDeviceScope,
  PhoneCallActivityRegistration,
  PhoneCallsLive,
  PhoneLiveCall,
  WebPushLocale,
} from "@himawari-agent/application";

export const PHONE_CALL_ACTIVITY_ATTRIBUTES_TYPE = "PhoneCallAttributes";

const ENDED_CARD_STAYS_SECONDS = 30;

const TEXT = {
  "zh-CN": { calling: (shop: string) => `正在给${shop}打电话`, open: "点开能看到说了什么" },
  en: { calling: (shop: string) => `Calling ${shop}`, open: "Open to see what is being said" },
  ja: { calling: (shop: string) => `${shop}に電話しています`, open: "開くと会話が見られます" },
} as const satisfies Record<WebPushLocale, unknown>;

export interface PhoneCallCardState {
  readonly phase: "dialing" | "talking" | "asking" | "yours" | "over";
  readonly talkingSince: number | null;
}

type StorePort = Pick<
  ApplePushStorePort,
  "listPhoneActivities" | "removePhoneActivity" | "savePhoneActivity"
>;

export interface PhoneCallLockScreenOptions {
  readonly scope: PairedDeviceScope;
  readonly live: Pick<PhoneCallsLive, "follow">;
  readonly store: StorePort;
  readonly sender: ApplePushSenderPort;
  readonly configuration: () => ApplePushConfiguration;
  readonly longestCallSeconds: number;
  readonly clock: ClockPort;
  readonly onDelivery: (outcome: { readonly kind: string; readonly code?: string }) => void;
  readonly onFailure: (error: unknown) => void;
}

function seconds(at: string): number {
  return Math.floor(Date.parse(at) / 1000);
}

export function phoneCallCardState(call: PhoneLiveCall): PhoneCallCardState | null {
  if (call.stage === "getting_ready") return null;
  const talkingSince = call.talkingSince === null ? null : seconds(call.talkingSince);
  if (call.stage !== "talking") return { phase: "dialing", talkingSince };
  if (call.question) return { phase: "asking", talkingSince };
  return { phase: call.ownerOnLine === "yes" ? "yours" : "talking", talkingSince };
}

export class PhoneCallLockScreen {
  readonly #options: PhoneCallLockScreenOptions;
  readonly #calls = new Map<string, PhoneLiveCall>();
  readonly #shown = new Map<string, Map<string, string>>();
  #queue: Promise<void> = Promise.resolve();

  constructor(options: PhoneCallLockScreenOptions) {
    this.#options = options;
    options.live.follow((callId, call) => {
      const before = this.#calls.get(callId);
      if (call) this.#calls.set(callId, call);
      else this.#calls.delete(callId);
      const now = call && phoneCallCardState(call);
      const then = before && phoneCallCardState(before);
      if (JSON.stringify(now) !== JSON.stringify(then ?? null)) this.#show(callId);
    });
  }

  open(): void {
    this.#next(async () => {
      for (const one of await this.#activities())
        if (one.callId !== "" && !this.#calls.has(one.callId)) await this.#end(one);
    });
  }

  arrived(callId: string): void {
    this.#show(callId);
  }

  async settled(): Promise<void> {
    await this.#queue;
  }

  #next(work: () => Promise<void>): void {
    this.#queue = this.#queue.then(work).catch(this.#options.onFailure);
  }

  #show(callId: string): void {
    this.#next(async () => {
      const activities = await this.#activities();
      const running = activities.filter((one) => one.callId === callId);
      const call = this.#calls.get(callId);
      if (!call) {
        for (const one of running) await this.#end(one);
        this.#shown.delete(callId);
        return;
      }
      const state = phoneCallCardState(call);
      if (!state) return;
      const shown = this.#shown.get(callId) ?? new Map<string, string>();
      this.#shown.set(callId, shown);
      for (const one of running)
        if (shown.get(one.deviceId) !== JSON.stringify(state))
          await this.#update(one, state, shown);
      for (const one of activities)
        if (one.callId === "" && !shown.has(one.deviceId))
          await this.#start(one, call, state, shown);
    });
  }

  async #activities(): Promise<readonly PhoneCallActivityRegistration[]> {
    const { store, scope, configuration } = this.#options;
    const { topics, environments } = configuration();
    return (await store.listPhoneActivities(scope)).filter(
      ({ topic, environment }) => topics.includes(topic) && environments.includes(environment),
    );
  }

  async #start(
    one: PhoneCallActivityRegistration,
    { callId, shop }: PhoneLiveCall,
    state: PhoneCallCardState,
    shown: Map<string, string>,
  ): Promise<void> {
    const text = TEXT[one.locale];
    const { kind } = await this.#send(one, "start", state, {
      "stale-date": this.#staleAt(),
      "attributes-type": PHONE_CALL_ACTIVITY_ATTRIBUTES_TYPE,
      attributes: { callId, shop },
      alert: { title: text.calling(shop), body: text.open },
    });
    if (kind === "sent") shown.set(one.deviceId, JSON.stringify(state));
  }

  async #update(
    one: PhoneCallActivityRegistration,
    state: PhoneCallCardState,
    shown: Map<string, string>,
  ): Promise<void> {
    const { kind } = await this.#send(one, "update", state, { "stale-date": this.#staleAt() });
    if (kind === "sent") shown.set(one.deviceId, JSON.stringify(state));
  }

  async #end(one: PhoneCallActivityRegistration): Promise<void> {
    await this.#send(
      one,
      "end",
      { phase: "over", talkingSince: null },
      { "dismissal-date": seconds(this.#options.clock.now()) + ENDED_CARD_STAYS_SECONDS },
    );
    await this.#forget(one);
  }

  #staleAt(): number {
    return seconds(this.#options.clock.now()) + this.#options.longestCallSeconds;
  }

  async #forget({ deviceId, callId }: PhoneCallActivityRegistration): Promise<void> {
    await this.#options.store.removePhoneActivity({ ...this.#options.scope, deviceId, callId });
  }

  async #send(
    one: PhoneCallActivityRegistration,
    event: "start" | "update" | "end",
    state: PhoneCallCardState,
    more: Readonly<Record<string, unknown>>,
  ): Promise<ApplePushSendResult> {
    const { sender, clock, onDelivery } = this.#options;
    const timestamp = seconds(clock.now());
    const result = await sender.send({
      token: one.token,
      environment: one.environment,
      topic: one.topic,
      pushType: "liveactivity",
      priority: 10,
      expiresAtSeconds: this.#staleAt(),
      collapseId: null,
      payload: JSON.stringify({ aps: { timestamp, event, "content-state": state, ...more } }),
    });
    onDelivery({
      kind: `phone_${event}.${result.kind}`,
      ...("code" in result ? { code: result.code } : {}),
    });
    if (result.kind === "gone") await this.#forget(one);
    return result;
  }
}
