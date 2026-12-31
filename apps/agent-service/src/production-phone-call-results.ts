import {
  ownerLocalTimestamp,
  type PhoneCallCard,
  type PhoneCallFile,
  type PhoneCallOver,
  type PhoneCommitment,
  type PhoneMessageFile,
  type PhoneMessageOutcome,
  type PhonePlacedFile,
  type PhoneTry,
  type PhoneTurn,
} from "@himawari-agent/application";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";
import { isMarkedPractice, PRACTICE_NOTE } from "./production-phone-practice.ts";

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
  voice_used_up: "这个月送的语音额度用完了，没有拨，下个月恢复",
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
  owner_took_over: "用户中途自己接过来和店家说了，说定了什么 Himawari 没听到，要问用户",
};

const MESSAGES: Readonly<Record<PhoneMessageOutcome, string>> = {
  left_message: "对方留了话",
  no_message: "对方没有留话就挂了",
  not_written: "对方说了话，但语音机器两次都没准备好，没能写成文字，声音不留底",
  voice_used_up: "对方说了话，但这个月送的语音额度用完了，没能写成文字，声音不留底",
  interrupted: "接到一半 Himawari 的服务重启了，电话断了，不知道对方说了什么",
};

const SPEAKERS: Readonly<Record<PhoneTurn["speaker"], string>> = {
  shop: "店家",
  himawari: "Himawari",
  owner_note: "用户在屏幕上打的字",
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
    ...result.conversation.map(({ speaker, words }) => `${SPEAKERS[speaker]}：${words}`),
  ].join("\n");
}

export function phoneMessageText({ message }: Pick<PhoneMessageFile, "message">): string {
  const { outcome, said } = message;
  if (outcome === null) throw new Error("PHONE_MESSAGE_NOT_OVER");
  const caller = message.shop ?? "对方";
  return [
    `结果：${MESSAGES[outcome]}`,
    ...(outcome === "left_message"
      ? [
          "通话文字（听写的，可能有错字）：",
          ...said.map(({ speaker, words }) =>
            speaker === "shop" ? `${caller}：${words}` : `Himawari 放的录音：${words}`,
          ),
        ]
      : []),
  ].join("\n");
}

export function phoneMessageResultText(file: PhoneMessageFile, timeZone: string): string {
  const { record, message } = file;
  const from = message.number ?? "没显示号码";
  return [
    message.shop === null
      ? `电话 ${record.id}，一个没打过交道的号码打来（${from}）`
      : `电话 ${record.id}，${message.shop} 打回来了（${from}），上次打给它的是电话 ${message.earlierCallId}`,
    `打来的时间：${ownerLocalTimestamp(record.createdAt, timeZone)}`,
    phoneMessageText(file),
    "接电话时只放了录音，说会转告，没有答应对方任何事。",
  ].join("\n");
}

export function phoneMessageIsWorthTelling({ message }: PhoneMessageFile): boolean {
  return message.shop !== null || message.outcome !== "no_message";
}

export function phoneCallResultText(
  { record, papers: { plan, tries } }: PhonePlacedFile,
  timeZone: string,
): string {
  const last = tries.at(-1);
  if (!last) throw new Error("PHONE_CALL_NEVER_TRIED");
  return [
    `电话 ${record.id}，打给 ${plan.card.shop}`,
    ...(isMarkedPractice(plan.card.shop) ? [PRACTICE_NOTE] : []),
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
      describe: "你替用户打给店家的电话有了结果，或者有人打你的电话、留了话",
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
    if ("message" in file && !phoneMessageIsWorthTelling(file)) return true;
    const sent = await this.#inbox.submit({
      sourceKind: PHONE_CALL_EVENT_KIND,
      sourceRef: file.record.id,
      sourceVersion: "1",
      summary:
        "message" in file
          ? phoneMessageResultText(file, this.#timeZone())
          : phoneCallResultText(file, this.#timeZone()),
      externalContent: true,
      threadId: file.record.threadId,
    });
    if (!sent.accepted) throw new Error(`PHONE_CALL_RESULT_NOT_TOLD:${sent.reason}`);
    return true;
  }
}
