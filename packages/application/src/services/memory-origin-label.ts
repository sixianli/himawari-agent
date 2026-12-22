import { isReferenceOrigin, type MemoryOriginName } from "@himawari-agent/gateway-contracts";

const LABELS: Readonly<Record<MemoryOriginName, string>> = {
  owner: "用户说的",
  file: "用户给的文件",
  import: "从别家 AI 导入的",
  agent: "别的 agent 送来的",
  reminder: "建提醒时记的",
  inferred: "推断的",
  mail: "来自邮件",
  web: "来自网页",
  app: "来自接入的应用",
  document: "来自文件",
  perception: "来自感知记录",
  outside: "来自外部内容",
  unchecked: "来源还没核对",
};

export function memoryOriginLabel(origin: MemoryOriginName): string {
  return LABELS[origin];
}

export function memoryOriginNote(origin: MemoryOriginName): string {
  return isReferenceOrigin(origin) || origin === "inferred" || origin === "agent"
    ? `（${LABELS[origin]}）`
    : "";
}
