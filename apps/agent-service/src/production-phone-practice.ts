import type { PhoneCallCard, RuntimeToolDescriptor } from "@himawari-agent/application";

const PRACTICE_MARK = "（练习）";

export const PRACTICE_NUMBER_SHOWN = "只练习，还没有号码";
export const PRACTICE_CARD_WARNING =
  "这是练习：响的是你自己的手机，不会打给店家，说好的也不算数；回拨号码是练习用的假号码";
export const PRACTICE_NOTE =
  "这是练习电话：响的是用户自己的手机，店家没有接到，说好的内容都不算数，什么也没有订下。要真的办这件事，得另想办法。";

export function phoneIsPractice(endpoint: string): boolean {
  return !endpoint.includes("{number}");
}

export function toolsThatCount<Tool extends Pick<RuntimeToolDescriptor, "name">>(
  tools: readonly Tool[],
  phoneEndpoint: string | undefined,
): readonly Tool[] {
  return phoneEndpoint !== undefined && phoneIsPractice(phoneEndpoint)
    ? tools.filter(({ name }) => !name.startsWith("phone_call_"))
    : tools;
}

export function markedPractice(shop: string): string {
  return isMarkedPractice(shop) ? shop : `${shop}${PRACTICE_MARK}`;
}

export function isMarkedPractice(shop: string): boolean {
  return shop.endsWith(PRACTICE_MARK);
}

export function withoutPracticeMark(card: PhoneCallCard): PhoneCallCard {
  return isMarkedPractice(card.shop)
    ? { ...card, shop: card.shop.slice(0, -PRACTICE_MARK.length) }
    : card;
}
