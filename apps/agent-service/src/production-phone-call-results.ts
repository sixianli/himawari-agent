import {
  ownerLocalTimestamp,
  type PhoneCallCard,
  type PhoneCallFile,
  type PhoneCallOver,
  type PhoneCommitment,
  type PhoneTry,
} from "@himawari-agent/application";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";

export const PHONE_CALL_EVENT_KIND = "phone_call";

type NotAnswered = Extract<PhoneTry["report"], { readonly answered: false }>["why"];
type Outcome = PhoneCallOver["result"]["outcome"];

const NOT_ANSWERED: Readonly<Record<NotAnswered, string>> = {
  busy: "占线",
  no_answer: "没人接",
  refused: "号码打不通或被拒接",
  failed: "线路出错，没打通",
  hung_up: "没接通就断了",
  not_ready: "语音机器没准备好，没有拨",
  called_off: "用户叫停了，没有接着打",
  interrupted: "打到一半 Himawari 的服务重启了，电话断了，不知道说到了哪里",
  phone_off: "用户停用了电话，没有拨",
  too_late: "服务停过，错过了说好的时间，没有拨",
};

const OUTCOMES: Readonly<Record<Outcome, string>> = {
  booked: "店家确认订好了",
  unconfirmed: "说好了，但没有得到店家确认",
  ask_owner: "没有定下来，跟店家说了问过用户再打",
  takes_no_ai: "店家不接 AI 的电话，已经记下，以后不再替用户打给这家",
  nothing_agreed: "没有订下什么",
};

const ENDED: Readonly<Partial<Record<PhoneCallOver["endedBy"], string>>> = {
  shop: "是店家先挂断的",
  silence: "店家一直没出声，挂断了",
  failure: "Himawari 这边出错，提前挂断了",
};

function agreedText(agreed: PhoneCommitment): string {
  const { date, time, people, yenPerPerson, otherTerms } = agreed;
  return [
    `${date} ${time}`,
    `${people} 位`,
    ...(yenPerPerson === null ? [] : [`每人 ${yenPerPerson} 日元`]),
    ...(otherTerms === null ? [] : [`条件：${otherTerms}`]),
  ].join("，");
}

export function phoneTryText({ report }: PhoneTry, card: PhoneCallCard): string {
  if (!report.answered) return `结果：${NOT_ANSWERED[report.why]}`;
  const { endedBy, result } = report.over;
  const ended = ENDED[endedBy];
  return [
    `结果：${OUTCOMES[result.outcome]}`,
    ...(result.agreed ? [`说好的内容：${agreedText(result.agreed)}`] : []),
    ...(result.outcome === "booked" ? [`用的名字：${card.bookingName}`] : []),
    ...(ended ? [`怎么结束的：${ended}`] : []),
    "通话文字（听写的，可能有错字）：",
    ...result.conversation.map(
      ({ speaker, words }) => `${speaker === "shop" ? "店家" : "Himawari"}：${words}`,
    ),
  ].join("\n");
}

export function phoneCallResultText(
  { record, papers: { plan, tries } }: PhoneCallFile,
  timeZone: string,
): string {
  const last = tries.at(-1);
  if (!last) throw new Error("PHONE_CALL_NEVER_TRIED");
  return [
    `电话 ${record.id}，打给 ${plan.card.shop}`,
    `要办的事：${plan.purpose}`,
    `最后一次：${ownerLocalTimestamp(last.at, timeZone)}，一共 ${tries.length} 次`,
    phoneTryText(last, plan.card),
  ].join("\n");
}

export class ProductionPhoneCallResults {
  readonly #timeZone: () => string;
  #inbox: Pick<ProductionInbox, "submit"> | undefined;

  constructor(timeZone: () => string) {
    this.#timeZone = timeZone;
  }

  registerSources(registry: InboxSourceRegistry): void {
    registry.register({
      kind: PHONE_CALL_EVENT_KIND,
      describe: "你替用户打给店家的电话有了结果",
      externalContent: true,
      fromOwner: false,
      priority: 2,
      verbatim: true,
    });
  }

  attach(inbox: Pick<ProductionInbox, "submit">): void {
    this.#inbox = inbox;
  }

  async tell(file: PhoneCallFile): Promise<boolean> {
    if (!this.#inbox) return false;
    const sent = await this.#inbox.submit({
      sourceKind: PHONE_CALL_EVENT_KIND,
      sourceRef: file.record.id,
      sourceVersion: "1",
      summary: phoneCallResultText(file, this.#timeZone()),
      externalContent: true,
      threadId: file.record.threadId,
    });
    if (!sent.accepted) throw new Error(`PHONE_CALL_RESULT_NOT_TOLD:${sent.reason}`);
    return true;
  }
}
