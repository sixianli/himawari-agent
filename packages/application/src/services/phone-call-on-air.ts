import type { PhoneTalkModelPort, PhoneTurn } from "../ports/phone-call.js";
import type { PhoneCallDeskOptions } from "./phone-call-desk.js";
import { PhoneCallMeanings } from "./phone-call-meanings.js";
import type { PhoneCallReport, PhoneCallRequest } from "./phone-call-run.js";
import type { PhoneCallsLive } from "./phone-calls-live.js";

export interface PhoneCallOnAirOptions {
  readonly live: Pick<PhoneCallsLive, "begin">;
  readonly translator: PhoneTalkModelPort;
  readonly translatedWithinMs: number;
  readonly run: (request: PhoneCallRequest) => Promise<PhoneCallReport>;
  readonly onFailure: (error: unknown) => void;
}

export function phoneCallOnAir({
  live,
  translator,
  translatedWithinMs,
  run,
  onFailure,
}: PhoneCallOnAirOptions): PhoneCallDeskOptions["call"] {
  return async (request) => {
    const air = live.begin(request.callId, request.card.shop);
    let said: readonly PhoneTurn[] = [];
    const meanings = new PhoneCallMeanings({
      model: translator,
      withinMs: translatedWithinMs,
      onMeaning: () => air.onSaid(meanings.of(said)),
      onFailure,
    });
    const report = await run({
      ...request,
      onStage: (stage) => {
        air.onStage(stage);
        request.onStage(stage);
      },
      onSaid: (now) => {
        said = now;
        meanings.look(now);
        air.onSaid(meanings.of(now));
      },
      onControls: air.onControls,
      onOwnerOnLine: air.onOwnerOnLine,
      sounds: air.sounds,
      owner: air.owner,
    }).finally(() => air.over());
    if (!report.answered) return report;
    const { over } = report;
    const { conversation } = over.result;
    meanings.look(conversation);
    await meanings.settled();
    return {
      answered: true,
      over: { ...over, result: { ...over.result, conversation: meanings.of(conversation) } },
    };
  };
}
