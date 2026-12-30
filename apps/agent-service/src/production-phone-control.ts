import {
  ApplicationPortError,
  type ClockPort,
  changedPhoneCallDraft,
  type GatewayAuthenticationContext,
  type PhoneCallDesk,
  type PhoneCallDraftFile,
  type PhoneCallFile,
  type PhoneCallPlan,
  type PhoneCallScreen,
  type PhoneCallsLive,
  type PhoneCallWatcher,
  type PhoneMessage,
  type PhoneTry,
  type PhoneTurn,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";
import {
  type GatewayV2Command,
  type GatewayV2Query,
  type GatewayV2Snapshot,
  PHONE_CALL_LIST_LIMIT,
  PHONE_NAME_LIMIT,
  PHONE_WORDS_LIMIT,
} from "@himawari-agent/gateway-contracts";
import {
  PHONE_CALL_MOST_TRIES,
  PhoneCallInputError,
  parsePhoneCallWindow,
  phoneCallOpening,
} from "./production-phone-call-tool.js";

type CardChange = Extract<GatewayV2Command, { readonly type: "phone.card.change" }>["payload"];

export const PRODUCTION_PHONE_OPERATIONS = Object.freeze([
  "phone.read",
  "phone.calls.read",
  "phone.call.read",
  "phone.card.read",
  "phone.change",
  "phone.limit.change",
  "phone.shop.allow",
  "phone.call.stop",
  "phone.call.answer",
  "phone.card.change",
] as const);

export interface ProductionPhoneControlOptions {
  readonly scope: { readonly ownerId: string; readonly agentId: string };
  readonly desk: Pick<
    PhoneCallDesk,
    | "state"
    | "files"
    | "file"
    | "card"
    | "check"
    | "changeCard"
    | "setPaused"
    | "setMostYenAMonth"
    | "allowShop"
    | "stop"
  >;
  readonly live: Pick<PhoneCallsLive, "calls" | "watch" | "answer">;
  readonly number: string;
  readonly shownNumber: (number: string) => string;
  readonly shopTimeZone: string;
  readonly clock: ClockPort;
}

function clipped(text: string, limit: number): string {
  return [...text.replace(/\p{Cc}+/gu, " ").trim()].slice(0, limit).join("") || "-";
}

const name = (text: string) => clipped(text, PHONE_NAME_LIMIT);
const words = (text: string) => clipped(text, PHONE_WORDS_LIMIT);

function yen(hundredths: number): number {
  return Math.ceil(hundredths / 100);
}

function resultOf({ report }: PhoneTry) {
  return report.answered ? report.over.result.outcome : report.why;
}

function progressOf({ progress }: PhoneCallFile["record"]) {
  switch (progress.kind) {
    case "waiting":
      return { state: progress.kind, at: progress.callAt };
    case "calling":
      return { state: progress.kind, at: progress.since };
    case "over":
      return { state: progress.kind, at: progress.endedAt };
  }
}

function messageResult({ outcome }: PhoneMessage) {
  return outcome === "voice_used_up" ? "not_written" : outcome;
}

function whoOf(file: PhoneCallFile) {
  if ("message" in file) {
    const { shop, number, outcome } = file.message;
    return { shop, number, result: outcome && messageResult(file.message) };
  }
  const { plan, tries } = file.papers;
  const last = tries.at(-1);
  return { shop: plan.card.shop, number: plan.number, result: last ? resultOf(last) : null };
}

function summaryOf(file: PhoneCallFile, shownNumber: (number: string) => string) {
  const { record } = file;
  const { shop, number, result } = whoOf(file);
  return {
    callId: record.id,
    direction: record.direction,
    shop: shop === null ? null : name(shop),
    number: number === null ? null : shownNumber(number),
    ...progressOf(record),
    result,
    yen: yen(record.yenHundredths),
  };
}

function saidOf(said: readonly PhoneTurn[]) {
  return said.map(({ speaker, words: spoken, meaning }) => ({
    speaker,
    words: words(spoken),
    meaning: meaning === undefined ? null : words(meaning),
  }));
}

function tryOf(one: PhoneTry) {
  const result = one.report.answered ? one.report.over.result : null;
  const agreed = result?.agreed ?? null;
  return {
    at: one.at,
    talkedForSeconds: one.talkedFor,
    result: resultOf(one),
    agreed: agreed && {
      ...agreed,
      otherTerms: agreed.otherTerms === null ? null : words(agreed.otherTerms),
    },
    said: saidOf(result?.conversation ?? []),
  };
}

function askedOf({ purpose, card }: PhoneCallPlan) {
  return {
    purpose: words(purpose),
    bookingName: name(card.bookingName),
    callbackNumber: card.callbackNumber,
    alsoTell: card.mayAlsoTell.map(({ what, value }) => ({
      what: name(what),
      value: words(value),
    })),
  };
}

function messageOf(at: string, message: PhoneMessage) {
  const result = messageResult(message);
  return result === null
    ? []
    : [
        {
          at,
          talkedForSeconds: message.talkedFor,
          result,
          agreed: null,
          said: saidOf(message.said),
        },
      ];
}

export class ProductionPhoneControl {
  readonly #options: ProductionPhoneControlOptions;

  constructor(options: ProductionPhoneControlOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    const { desk, live, number, shownNumber, clock } = this.#options;
    const answer = {
      ...query,
      kind: "snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
    };
    if (query.type === "phone.read") {
      const state = await desk.state();
      return {
        ...answer,
        type: "phone.snapshot",
        payload: {
          number,
          paused: state.paused,
          spentYen: yen(state.spentHundredths),
          heldYen: yen(state.heldHundredths),
          mostYenAMonth: state.mostYenAMonth,
          onAir: live.calls().map(({ callId, shop }) => ({ callId, shop: name(shop) })),
          shopsRefusingAi: state.shopsRefusingAi.map((refusal) => ({
            number: refusal.number,
            shownNumber: shownNumber(refusal.number),
            shop: name(refusal.shop),
            refusedAt: refusal.refusedAt,
          })),
          generatedAt: clock.now(),
        },
      } as GatewayV2Snapshot;
    }
    if (query.type === "phone.calls.read") {
      const { files, more } = await desk.files(query.payload.before, PHONE_CALL_LIST_LIMIT);
      return {
        ...answer,
        type: "phone.calls.snapshot",
        payload: { calls: files.map((file) => summaryOf(file, shownNumber)), more },
      } as GatewayV2Snapshot;
    }
    if (query.type === "phone.card.read")
      return {
        ...answer,
        type: "phone.card.snapshot",
        payload: await this.#cardOf(query.payload.callId),
      } as GatewayV2Snapshot;
    if (query.type !== "phone.call.read") throw new Error("PHONE_OPERATION_NOT_INSTALLED");
    const file = await desk.file(query.payload.callId);
    if (!file) throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "PHONE_CALL_NOT_FOUND");
    return {
      ...answer,
      type: "phone.call.snapshot",
      payload: {
        ...summaryOf(file, shownNumber),
        ...("message" in file
          ? { asked: null, tries: messageOf(file.record.createdAt, file.message) }
          : { asked: askedOf(file.papers.plan), tries: file.papers.tries.map(tryOf) }),
      },
    } as GatewayV2Snapshot;
  }

  async execute(command: GatewayV2Command): Promise<{ resultRef: string; replayed: boolean }> {
    const { scope, desk, live, clock } = this.#options;
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== scope.ownerId ||
      command.scope.agentId !== scope.agentId
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "PHONE_OWNER_REQUIRED");
    const done = (what: string) => ({
      resultRef: `phone:${what}:${clock.now()}`,
      replayed: false,
    });
    switch (command.type) {
      case "phone.change":
        await desk.setPaused(command.payload.action === "pause");
        return done(command.payload.action);
      case "phone.limit.change":
        await desk.setMostYenAMonth(command.payload.mostYenAMonth);
        return done("limit");
      case "phone.shop.allow":
        await desk.allowShop(command.payload.number);
        return done("shop");
      case "phone.call.stop":
        return done((await desk.stop(command.payload.callId)) ? "stopped" : "already_over");
      case "phone.call.answer": {
        const { callId, questionId, yes } = command.payload;
        if (!live.answer(callId, questionId, yes))
          throw new ApplicationPortError(
            PORT_ERROR_CODES.INVALID_OPERATION,
            "PHONE_QUESTION_IS_OVER",
          );
        return done("answered");
      }
      case "phone.card.change":
        await this.#changeCard(command.payload);
        return done("card");
      default:
        throw new Error("PHONE_OPERATION_NOT_INSTALLED");
    }
  }

  async #openCard(callId: string): Promise<PhoneCallDraftFile> {
    const kept = await this.#options.desk.card(callId);
    if (!kept) throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "PHONE_CARD_NOT_FOUND");
    return kept;
  }

  async #cardOf(callId: string) {
    const { desk, shownNumber, shopTimeZone } = this.#options;
    const { revision, draft } = await this.#openCard(callId);
    const { plan, callAtReason } = draft;
    const { card } = plan;
    const [checked, state] = await Promise.all([desk.check(plan), desk.state()]);
    const opening = phoneCallOpening(draft);
    return {
      callId,
      revision,
      shop: name(card.shop),
      number: shownNumber(plan.number),
      numberFrom: plan.numberFrom,
      purpose: words(plan.purpose),
      agreeTo: card.mayAgreeTo && {
        times: card.mayAgreeTo.windows,
        fewestPeople: card.mayAgreeTo.fewestPeople,
        mostPeople: card.mayAgreeTo.mostPeople,
        mostYenPerPerson: card.mayAgreeTo.mostYenPerPerson,
      },
      onBehalfOf: name(card.onBehalfOf),
      bookingName: name(card.bookingName),
      callbackNumber: card.callbackNumber,
      alsoTell: card.mayAlsoTell.map(({ what, value }) => ({
        what: name(what),
        value: words(value),
      })),
      opening: { words: words(opening.words), meaning: words(opening.meaning) },
      timeZone: shopTimeZone,
      callAt: plan.callAt,
      callAtReason: callAtReason && words(callAtReason),
      tries: plan.triesAllowed,
      mostTries: PHONE_CALL_MOST_TRIES,
      retryAfterMinutes: plan.retryAfterMinutes,
      mostYen: checked.kind === "ready" ? yen(checked.mostYenHundredths) : 0,
      monthYen: yen(state.spentHundredths + state.heldHundredths),
      mostYenAMonth: state.mostYenAMonth,
      overMonth: checked.kind === "ready" && checked.overMonth,
    };
  }

  async #changeCard(change: CardChange): Promise<void> {
    const { desk, clock } = this.#options;
    const { id, draft } = await this.#openCard(change.callId);
    const { mayAlsoTell } = draft.plan.card;
    const changed =
      change.tries <= PHONE_CALL_MOST_TRIES &&
      (change.callAt === null || change.callAt === draft.plan.callAt || change.callAt > clock.now())
        ? changedPhoneCallDraft(draft, {
            windows: this.#windows(change),
            mostYenPerPerson: change.mostYenPerPerson,
            alsoTell: mayAlsoTell
              .map(({ what }) => what)
              .filter((what) => change.alsoTell.includes(name(what))),
            callAt: change.callAt,
            triesAllowed: change.tries,
          })
        : null;
    if (!changed)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "PHONE_CARD_CHANGE_INVALID",
      );
    if (!(await desk.changeCard({ id, revision: change.revision }, changed)))
      throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "PHONE_CARD_CHANGED_ELSEWHERE");
  }

  #windows({ times }: CardChange) {
    try {
      return times?.map(parsePhoneCallWindow) ?? null;
    } catch (error) {
      if (!(error instanceof PhoneCallInputError)) throw error;
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "PHONE_CARD_CHANGE_INVALID",
      );
    }
  }

  watching(request: {
    readonly authentication: GatewayAuthenticationContext;
    readonly callId: string;
  }): (watcher: PhoneCallWatcher) => PhoneCallScreen {
    if (request.authentication.ownerId !== this.#options.scope.ownerId)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "PHONE_CALL_NOT_FOUND");
    return (watcher) => this.#options.live.watch(request.callId, watcher);
  }
}
