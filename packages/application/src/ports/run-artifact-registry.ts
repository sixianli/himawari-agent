import type { RunPayloadArtifactPurpose } from "./run-payload-artifacts.js";

export type RunArtifactRetention = "run_log" | "permanent" | "legacy";

export interface RunArtifactKindEntry {
  readonly purpose: RunPayloadArtifactPurpose;
  readonly prefix: string;
  readonly retention: RunArtifactRetention;
  readonly reader: string;
  readonly keptWhileUndoable?: true;
  readonly onlyWhileRunning?: true;
  readonly legacyRemovable?: "now" | "after-conversation-recorded";
}

export const RUN_LOG_RETENTION_DAYS = Object.freeze({ normal: 14, problem: 90 });

const SAME_RUN_TOOLS =
  "同一轮的工具执行、宕机续跑和诊断（apps/agent-service/src/production-runtime-tools.ts）";
const RETIRED_SANDBOX =
  "旧进程沙箱写的，写和读它的代码已随 ADR 0298 删掉；留着登记，过期清理才认得旧行并按保存期删掉";

export const RUN_ARTIFACT_KINDS = {
  "trace-event": {
    purpose: "trace",
    prefix: "trace-event:",
    retention: "run_log",
    reader: "手机步骤页（ThreadExecutionProjection）和运维 run-steps 读过程记录载荷",
  },
  "trace-event-v1": {
    purpose: "trace",
    prefix: "trace:",
    retention: "run_log",
    reader: "同 trace-event；键直接是事件编号的旧写法，只读不再写",
  },
  "runtime-copy": {
    purpose: "trace",
    prefix: "runtime:",
    retention: "legacy",
    legacyRemovable: "now",
    reader: "旧的逐条副本和整份请求，只有 runLogTool 的旧形状还读；一次性清理时删",
  },
  "runtime-continuation": {
    purpose: "trace",
    prefix: "runtime-continuation:",
    retention: "run_log",
    reader: "等工具时挂起的轮次续跑（runtime-continuation-service）",
    onlyWhileRunning: true,
  },
  "run-carried-authority": {
    purpose: "trace",
    prefix: "run-carried-authority:",
    retention: "run_log",
    reader:
      "停下等人的轮次被新版本接手时记下的上一任执行者（runtime-continuation-service 写，production-runtime-tools 读）",
    onlyWhileRunning: true,
  },
  "runtime-tool-intent": {
    purpose: "trace",
    prefix: "runtime-tool-intent:",
    retention: "run_log",
    reader: SAME_RUN_TOOLS,
  },
  "runtime-tool-result": {
    purpose: "trace",
    prefix: "runtime-tool-result:",
    retention: "run_log",
    reader: SAME_RUN_TOOLS,
  },
  "runtime-tool-recovered-result": {
    purpose: "trace",
    prefix: "runtime-tool-recovered-result:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "runtime-tool-output": {
    purpose: "trace",
    prefix: "runtime-tool-output:",
    retention: "run_log",
    reader: `${SAME_RUN_TOOLS}；做过的事清单撤回时读原来那次的输出（apps/agent-service/src/action-undo.ts），所以这一轮有能撤回的事时不删`,
    keptWhileUndoable: true,
  },
  "runtime-tool-diagnostic": {
    purpose: "trace",
    prefix: "runtime-tool-diagnostic:",
    retention: "run_log",
    reader: `${SAME_RUN_TOOLS}；运维 diagnose（sqlite-run-diagnostics）`,
  },
  "runtime-tool-display-image": {
    purpose: "trace",
    prefix: "runtime-tool-display-image:",
    retention: "run_log",
    reader: "手机步骤页每一步的截图（工具结果的 displayImageRef，ThreadExecutionProjection）",
  },
  "runtime-sandbox-delivery": {
    purpose: "trace",
    prefix: "runtime-sandbox-delivery:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "runtime-file-read": {
    purpose: "trace",
    prefix: "runtime-file-read:",
    retention: "run_log",
    reader: SAME_RUN_TOOLS,
  },
  "runtime-command-deadline": {
    purpose: "trace",
    prefix: "runtime-command-deadline:",
    retention: "run_log",
    reader: SAME_RUN_TOOLS,
  },
  "runtime-background-command": {
    purpose: "trace",
    prefix: "runtime-background-command:",
    retention: "run_log",
    reader: SAME_RUN_TOOLS,
  },
  "runtime-background-command-label": {
    purpose: "trace",
    prefix: "runtime-background-command-label:",
    retention: "run_log",
    reader: SAME_RUN_TOOLS,
  },
  "runtime-background-invocation": {
    purpose: "trace",
    prefix: "runtime-background-invocation:",
    retention: "run_log",
    reader: "换了版本或重启后按编号接回还在跑的后台命令（production-runtime-tools.ts）",
    onlyWhileRunning: true,
  },
  "runtime-background-management": {
    purpose: "trace",
    prefix: "runtime-background-management:",
    retention: "run_log",
    reader: SAME_RUN_TOOLS,
  },
  "app-code": {
    purpose: "trace",
    prefix: "app-code:",
    retention: "run_log",
    reader:
      "同一轮的应用代码调用步骤（apps/agent-service/src/production-app-tools.ts），宕机续跑时读",
  },
  "app-code-batch": {
    purpose: "trace",
    prefix: "app-code-batch:",
    retention: "run_log",
    reader: "同一轮的应用代码批次计划和放行（apps/agent-service/src/production-app-tools.ts）",
  },
  "app-confirm": {
    purpose: "trace",
    prefix: "app-confirm:",
    retention: "run_log",
    reader:
      "同一轮里应用自己要你再确认一次的问题和答没答过（apps/agent-service/src/production-app-tools.ts）",
  },
  "app-consequence": {
    purpose: "trace",
    prefix: "app-consequence:",
    retention: "run_log",
    reader:
      "要先问你的那一步第一次判出的后果，停下等你、重跑时照它办，不再判出别的（ADR 0450 决定 1）（apps/agent-service/src/production-app-tools.ts）",
  },
  "connect-declined": {
    purpose: "trace",
    prefix: "connect-declined:",
    retention: "run_log",
    reader:
      "同一轮里再用到用户刚说先不连的应用时，不再出卡（ADR 0449 决定 5）（apps/agent-service/src/production-runtime-tools.ts）",
  },
  "outbound-content-check": {
    purpose: "trace",
    prefix: "outbound-content-check:",
    retention: "run_log",
    reader: "同一轮再送出同样的内容时（apps/agent-service/src/production-runtime-tools.ts）",
  },
  "owner-scope-intent": {
    purpose: "trace",
    prefix: "owner-scope-intent:",
    retention: "run_log",
    reader: "同一轮的主人范围授权（apps/agent-service/src/owner-scope-authorization.ts）",
  },
  "sandbox-control": {
    purpose: "trace",
    prefix: "sandbox-control:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "sandbox-scope": {
    purpose: "trace",
    prefix: "sandbox-scope:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "sandbox-stream-page": {
    purpose: "trace",
    prefix: "sandbox-stream-page:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "sandbox-stream-chunk": {
    purpose: "trace",
    prefix: "sandbox-stream-chunk:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "sandbox-stream-end": {
    purpose: "trace",
    prefix: "sandbox-stream-end:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "sandbox-stream-cursor": {
    purpose: "trace",
    prefix: "sandbox-stream-cursor:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "sandbox-output-page": {
    purpose: "trace",
    prefix: "sandbox-output-page:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "sandbox-readiness": {
    purpose: "trace",
    prefix: "sandbox-readiness:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "sandbox-output-cursor": {
    purpose: "trace",
    prefix: "sandbox-output-cursor:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "sandbox-tool-result-lost": {
    purpose: "trace",
    prefix: "sandbox-tool-result-lost:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "sandbox-tool-result-unrecoverable": {
    purpose: "trace",
    prefix: "sandbox-tool-result-unrecoverable:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "pi-file-recovery": {
    purpose: "trace",
    prefix: "pi-file-recovery:",
    retention: "run_log",
    reader: RETIRED_SANDBOX,
  },
  "managed-task": {
    purpose: "trace",
    prefix: "managed-task:",
    retention: "run_log",
    reader: "同一轮的托管任务结果（apps/agent-service/src/production-managed-tasks.ts）",
  },
  "capability-output": {
    purpose: "worker_result",
    prefix: "capability-output:",
    retention: "run_log",
    reader: "同一轮的能力调用结果和协调（run_coordination_worker_results 有外键引用时不删）",
  },
  context: {
    purpose: "context",
    prefix: "context:",
    retention: "run_log",
    reader: "建这一轮模型请求时读组上下文信封（context-projection-service）",
  },
  "run-system-instruction": {
    purpose: "context",
    prefix: "run-system-instruction:",
    retention: "run_log",
    reader: "这一轮和它的续跑读系统提示；线程提示词包用外键引用的不删",
  },
  "run-runtime-environment": {
    purpose: "context",
    prefix: "run-runtime-environment:",
    retention: "run_log",
    reader: "这一轮和它的续跑读运行环境说明",
  },
  "run-execution-input": {
    purpose: "context",
    prefix: "run-execution-input:",
    retention: "run_log",
    reader: "这一轮开始和重启时读（run-execution-input-service、production-run-expiry）",
  },
  compaction: {
    purpose: "context",
    prefix: "compaction:",
    retention: "permanent",
    reader: "压缩摘要，后面的轮次接着用",
  },
  "thread-prompt-bundle-pin": {
    purpose: "context",
    prefix: "thread-prompt-bundle-pin:",
    retention: "permanent",
    reader: "线程固定的提示词包，这个线程后面每一轮都读（thread-prompt-bundle-service）",
  },
  "context-external-content": {
    purpose: "context",
    prefix: "context-external-content:",
    retention: "permanent",
    reader: "线程、工作区或一轮的外来内容标记，后面的轮次都读（context-external-content.ts）",
  },
  "model-release-call": {
    purpose: "context",
    prefix: "model-release-call",
    retention: "run_log",
    reader: "同一轮的模型发布调用",
  },
  "conversation-message": {
    purpose: "runtime_history",
    prefix: "message:",
    retention: "permanent",
    reader: "对话记录：下一轮带历史、续跑、回看（runtime-history-service）",
  },
  "conversation-snapshot": {
    purpose: "runtime_history",
    prefix: "snapshot:",
    retention: "legacy",
    legacyRemovable: "after-conversation-recorded",
    reader: "旧的整份历史快照，一次性转换成对话记录后删",
  },
  "final-answer": {
    purpose: "final_answer",
    prefix: "final-answer:",
    retention: "permanent",
    reader: "手机上看到的最终回答",
  },
  "stopped-answer": {
    purpose: "final_answer",
    prefix: "stopped-answer:",
    retention: "permanent",
    reader: "停下时已经写出、手机上保留的半截回答",
  },
  "failed-answer": {
    purpose: "final_answer",
    prefix: "failed-answer:",
    retention: "permanent",
    reader: "出错停下时，手机上保留的已经说过的话和停在哪一步",
  },
} as const satisfies Record<string, RunArtifactKindEntry>;

export type RunArtifactKind = keyof typeof RUN_ARTIFACT_KINDS;

declare const runArtifactKeyBrand: unique symbol;

export type RunArtifactKey = string & { readonly [runArtifactKeyBrand]: true };

export function runArtifactKey(kind: RunArtifactKind, rest = ""): RunArtifactKey {
  return `${RUN_ARTIFACT_KINDS[kind].prefix}${rest}` as RunArtifactKey;
}

export function runArtifactKind(
  purpose: RunPayloadArtifactPurpose,
  operationKey: string,
): RunArtifactKind | null {
  let found: RunArtifactKind | null = null;
  for (const [kind, entry] of Object.entries(RUN_ARTIFACT_KINDS) as [
    RunArtifactKind,
    RunArtifactKindEntry,
  ][]) {
    if (entry.purpose !== purpose || !operationKey.startsWith(entry.prefix)) continue;
    if (found === null || entry.prefix.length > RUN_ARTIFACT_KINDS[found].prefix.length)
      found = kind;
  }
  return found;
}

export function storedRunArtifactKey(
  purpose: RunPayloadArtifactPurpose,
  operationKey: string,
): RunArtifactKey {
  if (runArtifactKind(purpose, operationKey) === null)
    throw new Error(`RUN_ARTIFACT_UNREGISTERED ${purpose} ${operationKey.split(":")[0]}`);
  return operationKey as RunArtifactKey;
}
