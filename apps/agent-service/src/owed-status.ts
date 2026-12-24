import type { OwedStatus } from "@himawari-agent/application";
import type { Wording } from "./action-things.js";

export const OWED_STATUS: Readonly<Record<OwedStatus, Wording>> = {
  owed: { zh: "欠着", en: "Still owed", ja: "まだできていません" },
  asked: { zh: "能办了", en: "Ready", ja: "できるようになりました" },
  doing: { zh: "在办", en: "In progress", ja: "対応中" },
  done: { zh: "办成了", en: "Done", ja: "できました" },
  dropped: { zh: "不要了", en: "Dropped", ja: "不要" },
  outdated: { zh: "过时了", en: "Out of date", ja: "時期を過ぎました" },
};
