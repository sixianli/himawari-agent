import { createHash, randomUUID } from "node:crypto";
import {
  type ClockPort,
  DEFAULT_WEB_PROVIDERS,
  type JudgmentPort,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PhoneCallDesk,
  PhoneCallJudge,
  type PhoneCallPace,
  PhoneCallPaperStore,
  type PhoneCallStorePort,
  PhoneCallsLive,
  type PhoneFrontPort,
  type PhoneIncomingPort,
  type PhoneLinePort,
  type PhoneMessagePace,
  PhoneMessages,
  type PhoneMonth,
  PhoneRecordings,
  type PhoneTalkModelPort,
  type ProductConfiguration,
  phoneCallOnAir,
  phoneVoiceFits,
  runPhoneCall,
  type VoiceFrontHostPort,
  zonedParts,
  zonedTime,
} from "@himawari-agent/application";
import {
  AsteriskPhoneLines,
  callerNumber,
  DialedPhoneFronts,
  ModalVoiceHost,
  phoneNumberCheck,
  phoneNumberIsIn,
  shownPhoneNumber,
  VOICE_FRONT_SOCKET_PATH,
  type VoiceFrontLines,
} from "@himawari-agent/platform-node";
import { PHONE_TALK_LIMITS } from "@himawari-agent/runtime-pi";
import { webProviderSecretBindings } from "./production-file-read-services.js";
import type { ProductionHostWeb } from "./production-host-web.js";
import type { ProductionModelComposition } from "./production-model-composition.js";
import { resolveConfiguredSecretRequirement } from "./production-model-composition.js";
import { ProductionPhoneCallResults } from "./production-phone-call-results.js";
import { ProductionPhoneCallTool } from "./production-phone-call-tool.js";
import { ProductionPhoneControl } from "./production-phone-control.js";
import {
  PhoneCallLockScreen,
  type PhoneCallLockScreenOptions,
} from "./production-phone-lock-screen.js";
import {
  PRACTICE_NUMBER_SHOWN,
  phoneIsPractice,
  withoutPracticeMark,
} from "./production-phone-practice.js";

const PACE: PhoneCallPace = {
  waitAfterShopMs: 600,
  waitAfterOverlapMs: 1_000,
  shopTakesOverMs: 600,
  firstWordsMs: 2_000,
  silenceMs: 20_000,
  asksStillThere: 2,
  ownerAnswersWithinMs: 20_000,
  lastWordsMs: 2_000,
};
const MESSAGE_PACE: Omit<PhoneMessagePace, "translatedWithinMs"> = {
  nothingSaidMs: 8_000,
  quietMs: 3_000,
  mostMs: 120_000,
  writtenWithinMs: 120_000,
};
const TRANSLATED_WITHIN_MS = 15_000;
const LINE_REQUEST_TIMEOUT_MS = 5_000;
const FRONT_LEAVES_WITHIN_MS = 10_000;
const ASK_FOR_MINUTES = 24 * 60;
const PAGE_BYTES = 200_000;
const MOST_PAGES = 5;

export interface ProductionPhoneParts {
  readonly host: VoiceFrontHostPort;
  readonly fronts: PhoneFrontPort;
  readonly lines: PhoneLinePort & PhoneIncomingPort & { hangUpLeftOver(): Promise<number> };
}

export interface ProductionPhoneOptions {
  readonly configuration: ProductConfiguration;
  readonly resolveSecret: (secretRef: string, secretVersion: string) => Promise<string>;
  readonly store: PhoneCallStorePort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly judge: JudgmentPort | undefined;
  readonly models: Pick<ProductionModelComposition, "phoneTalk" | "checkModel">;
  readonly hostWeb: ProductionHostWeb | undefined;
  readonly frontLines: VoiceFrontLines;
  readonly ownerTimeZone: () => string;
  readonly clock: ClockPort;
  readonly onFailure: (step: string, error: unknown) => void;
  readonly parts?: Partial<ProductionPhoneParts>;
}

export type PhoneLockScreenPush = Pick<
  PhoneCallLockScreenOptions,
  "store" | "sender" | "configuration" | "onDelivery"
>;

export interface ProductionPhone {
  readonly tool: ProductionPhoneCallTool;
  readonly control: ProductionPhoneControl;
  readonly results: ProductionPhoneCallResults;
  showOnLockScreens(push: PhoneLockScreenPush): void;
  lockScreenArrived(callId: string): void;
  open(): Promise<void>;
  close(): Promise<void>;
}

export function phoneMonth(at: string, timeZone: string): PhoneMonth {
  const { year, month } = zonedParts(at, timeZone);
  const first = (offset: number) => zonedTime({ year, month: month + offset, day: 1 }, 0, timeZone);
  return { from: first(0), to: first(1) };
}

export function phonePageText(
  hostWeb: ProductionHostWeb | undefined,
  configuration: Pick<ProductConfiguration, "runPolicy" | "secretReferences">,
): (url: string, signal: AbortSignal) => Promise<string | null> {
  const route = configuration.runPolicy?.publicFetch;
  return async (url, signal) => {
    if (!hostWeb || !route) return null;
    let text = "";
    let offset = 0;
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const read = await hostWeb.execute({
        tool: "web_fetch",
        arguments: { url, offset },
        providers: route.providers ?? DEFAULT_WEB_PROVIDERS,
        secrets: webProviderSecretBindings(configuration, route.providerSecrets ?? {}),
        maximumBytes: PAGE_BYTES,
        signal,
      });
      if (!read.ok) return text === "" ? null : text;
      const { markdown, nextOffset } = JSON.parse(read.output) as {
        readonly markdown?: string;
        readonly nextOffset?: number;
      };
      text += markdown ?? "";
      if (nextOffset === undefined || nextOffset <= offset) break;
      offset = nextOffset;
    }
    return text === "" ? null : text;
  };
}

export function createProductionPhone(options: ProductionPhoneOptions): ProductionPhone | null {
  const { configuration, clock, onFailure, judge: judgment, models } = options;
  const phone = configuration.runPolicy?.phone;
  if (!phone) return null;
  if (!judgment || !models.phoneTalk) throw new Error("PHONE_PARTS_REQUIRED");
  const practice = phoneIsPractice(phone.line.endpoint);
  const secret = (secretRef: string) => {
    const required = resolveConfiguredSecretRequirement(configuration, secretRef);
    if (!required) throw new Error("PHONE_SECRET_REQUIRED");
    return async () =>
      (await options.resolveSecret(required.secretRef, required.secretVersion)).trim();
  };
  const talkingTo = (modelRef: string): PhoneTalkModelPort =>
    models.phoneTalk?.({ ...PHONE_TALK_LIMITS, modelRef }) as PhoneTalkModelPort;
  const scope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
  const newId = () => randomUUID();
  const failed = (step: string) => (error: unknown) => onFailure(step, error);
  const host =
    options.parts?.host ??
    new ModalVoiceHost({
      app: phone.front.app,
      method: phone.front.method,
      credential: secret(phone.front.secretRef),
    });
  const fronts =
    options.parts?.fronts ??
    new DialedPhoneFronts({
      host,
      lines: options.frontLines,
      url: `wss://${new URL(configuration.publicOrigin).host}${VOICE_FRONT_SOCKET_PATH}`,
      className: phone.front.className,
      waitMs: phone.front.waitSeconds * 1000,
      leavesWithinMs: FRONT_LEAVES_WITHIN_MS,
      mayStart: async () => {
        await models.checkModel(phone.talkModelRef);
        await phoneVoiceFits({
          host,
          machines: phone.front.machines,
          creditMicros: phone.front.monthlyCreditMicros,
          mostSecondsACall: phone.front.waitSeconds + phone.mostMinutesACall * 60,
          clock,
        });
      },
      onFailure: failed("front"),
    });
  const lines =
    options.parts?.lines ??
    new AsteriskPhoneLines({
      url: phone.line.url,
      user: phone.line.user,
      password: secret(phone.line.secretRef),
      endpoint: (number) => phone.line.endpoint.replace("{number}", number),
      ringSeconds: phone.line.ringSeconds,
      incomingApp: phone.line.incomingApp,
      requestTimeoutMs: LINE_REQUEST_TIMEOUT_MS,
      onFailure: failed("line"),
    });
  const live = new PhoneCallsLive({ clock, newId, onFailure: failed("live") });
  const results = new ProductionPhoneCallResults(options.ownerTimeZone);
  const model = talkingTo(phone.talkModelRef);
  const judge = new PhoneCallJudge(judgment);
  const translator = talkingTo(phone.translateModelRef);
  const kept = { scope, payloads: options.payloads, protector: options.protector };
  const papers = new PhoneCallPaperStore({ ...kept, newId });
  const recordings = new PhoneRecordings({
    ...kept,
    digest: (words) => createHash("sha256").update(words).digest("hex"),
    clock,
  });
  const desk = new PhoneCallDesk({
    scope,
    store: options.store,
    papers,
    clock,
    newId,
    checkNumber: phoneNumberCheck({ country: phone.country, rates: phone.rates }),
    month: (at) => phoneMonth(at, phone.timeZone),
    limits: {
      mostYenAMonth: phone.mostYenAMonth,
      mostMinutesACall: phone.mostMinutesACall,
      lateByMostMinutes: phone.lateByMostMinutes,
    },
    call: phoneCallOnAir({
      live,
      translator,
      translatedWithinMs: TRANSLATED_WITHIN_MS,
      run: (request) =>
        runPhoneCall(
          { fronts, lines, model, judge, pace: PACE, recordings, onFailure: failed("call") },
          { ...request, card: withoutPracticeMark(request.card) },
        ),
      onFailure: failed("translate"),
    }),
    remembersRefusals: !practice,
    tell: (file) => results.tell(file),
    onFailure: failed("desk"),
  });
  const messages = new PhoneMessages({
    scope,
    store: options.store,
    papers,
    recordings,
    lines,
    fronts,
    translator,
    numberOf: callerNumber(phone.country),
    pace: { ...MESSAGE_PACE, translatedWithinMs: TRANSLATED_WITHIN_MS },
    clock,
    newId,
    tellAll: () => desk.tellAll(),
    onFailure: failed("messages"),
  });
  let lockScreen: PhoneCallLockScreen | null = null;
  return {
    showOnLockScreens: (push) => {
      lockScreen = new PhoneCallLockScreen({
        ...push,
        scope,
        live,
        longestCallSeconds: phone.line.ringSeconds + phone.mostMinutesACall * 60,
        clock,
        onFailure: failed("lock-screen"),
      });
    },
    lockScreenArrived: (callId) => lockScreen?.arrived(callId),
    tool: new ProductionPhoneCallTool({
      desk,
      pageText: phonePageText(options.hostWeb, configuration),
      numberIsIn: phoneNumberIsIn,
      shownNumber: shownPhoneNumber,
      callbackNumber: shownPhoneNumber(phone.number),
      shopTimeZone: phone.timeZone,
      askForMinutes: ASK_FOR_MINUTES,
      practice,
      now: () => clock.now(),
    }),
    control: new ProductionPhoneControl({
      scope,
      desk,
      live,
      number: practice ? PRACTICE_NUMBER_SHOWN : shownPhoneNumber(phone.number),
      shownNumber: shownPhoneNumber,
      shopTimeZone: phone.timeZone,
      clock,
    }),
    results,
    open: async () => {
      lockScreen?.open();
      await lines.hangUpLeftOver().catch(failed("line"));
      await desk.open();
      await messages.open();
    },
    close: async () => {
      await Promise.all([messages.close(), desk.close()]);
    },
  };
}
