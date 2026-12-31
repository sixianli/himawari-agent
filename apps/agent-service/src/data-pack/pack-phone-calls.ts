import type { PhoneCallPapers, PhoneMessage } from "@himawari-agent/application";
import type { ExportScope, openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";
import { phoneMessageText, phoneTryText } from "../production-phone-call-results.ts";

type Database = ReturnType<typeof openReadOnlyDatabase>;

export interface PhoneCallRow {
  readonly id: string;
  readonly contentRef: string;
  readonly yenHundredths: number;
  readonly callAt: string | null;
  readonly createdAt: string;
}

export interface PhoneShopRow {
  readonly shop: string;
  readonly number: string;
  readonly refusedAt: string;
}

type PackedRow = Omit<PhoneCallRow, "contentRef">;

export type PackedPhoneCall = PackedRow & (PhoneCallPapers | PhoneMessage);

export function listPhoneCalls(database: Database, scope: ExportScope): readonly PhoneCallRow[] {
  return database
    .prepare(
      `SELECT id, content_ref AS contentRef, yen_hundredths AS yenHundredths, call_at AS callAt,
        created_at AS createdAt
      FROM phone_calls WHERE owner_id = @ownerId AND agent_id = @agentId
      ORDER BY created_at, id`,
    )
    .all({ ownerId: scope.ownerId, agentId: scope.agentId }) as PhoneCallRow[];
}

export function listShopsRefusingAi(
  database: Database,
  scope: ExportScope,
): readonly PhoneShopRow[] {
  return database
    .prepare(
      `SELECT shop, number, refused_at AS refusedAt FROM phone_shops_refusing_ai
      WHERE owner_id = @ownerId AND agent_id = @agentId ORDER BY refused_at, number`,
    )
    .all({ ownerId: scope.ownerId, agentId: scope.agentId }) as PhoneShopRow[];
}

export function parsePhoneCallPapers(text: string): PhoneCallPapers | PhoneMessage {
  return JSON.parse(text) as PhoneCallPapers | PhoneMessage;
}

const shownTime = (at: string) => at.slice(0, 16).replace("T", " ");

export function phoneCallTitle(call: PackedPhoneCall): string {
  if ("plan" in call) return call.plan.card.shop;
  return `来电：${call.shop ?? call.number ?? "没显示号码"}`;
}

export function phoneCallText(call: PackedPhoneCall): string {
  if (!("plan" in call))
    return call.outcome === null ? "还在通话" : phoneMessageText({ message: call });
  const { plan, tries, callAt } = call;
  return [
    `要办的事：${plan.purpose}`,
    ...tries.map((one) => `${shownTime(one.at)} 打过去。${phoneTryText(one, plan.card)}`),
    ...(callAt === null ? [] : [`定在 ${shownTime(callAt)} 打`]),
  ].join("\n");
}

export const phoneCallNote = (call: PackedPhoneCall) =>
  "plan" in call
    ? `${call.plan.number} · 话费 ${Math.ceil(call.yenHundredths / 100)} 日元`
    : (call.number ?? "没显示号码");

export function phoneCallsMarkdown(
  calls: readonly PackedPhoneCall[],
  shops: readonly PhoneShopRow[],
  exportedAt: string,
): string {
  return [
    "# Himawari 的电话",
    "",
    `到 ${exportedAt} 为止，共 ${calls.length} 通，新的在前。时间是世界时。`,
    "",
    ...calls
      .toReversed()
      .flatMap((call) => [
        `## ${phoneCallTitle(call)}`,
        "",
        `${shownTime(call.createdAt)} · ${phoneCallNote(call)}`,
        "",
        phoneCallText(call).split("\n").join("\n\n"),
        "",
      ]),
    ...(shops.length === 0
      ? []
      : [
          "## 不接 AI 电话的店",
          "",
          ...shops.map(
            ({ shop, number, refusedAt }) => `- ${shop}，${number}，${shownTime(refusedAt)} 说的`,
          ),
          "",
        ]),
  ].join("\n");
}
