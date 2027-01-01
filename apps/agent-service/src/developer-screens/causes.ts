import type { ModelFailureCode } from "@himawari-agent/runtime-pi";

const MODEL = "模型调用";
const TOOL = "工具调用";
const SERVER = "服务器";
export const NO_CODE = "none";
const CUT_OFF_CODE = "RUN_EXECUTION_DEADLINE_EXCEEDED";

type Cause = { readonly name: string; readonly where: string };

const MODEL_CAUSES: Readonly<Record<ModelFailureCode, Cause>> = {
  PI_MODEL_RATE_LIMITED: { name: "模型服务限流（429）", where: MODEL },
  PI_MODEL_QUOTA_EXCEEDED: { name: "模型服务额度用完（402）", where: MODEL },
  PI_MODEL_KEY_REJECTED: { name: "模型服务说密钥不对（401）", where: MODEL },
  PI_MODEL_REFUSED: { name: "模型服务拒绝使用（403，常见是套餐到期）", where: MODEL },
  PI_MODEL_GONE: { name: "模型服务说这个模型没了（404/410）", where: MODEL },
  PI_MODEL_UNAVAILABLE: { name: "模型服务出错（5xx）", where: MODEL },
  PI_MODEL_ERROR: { name: "模型服务报错（没认出是哪种）", where: MODEL },
  PI_CONTEXT_WINDOW_EXHAUSTED: { name: "上下文太长，模型没地方写回答", where: MODEL },
  PI_MODEL_STREAM_CUT: { name: "模型回答到一半断线", where: MODEL },
  PI_MODEL_UNREACHABLE: { name: "连不上模型服务", where: MODEL },
  PI_REQUEST_HEAD_DIVERGED: { name: "请求被自己的核对拦下，没发出去", where: SERVER },
  PI_MODEL_CALL_BLOCKED: { name: "请求被自己的记账拦下，没发出去", where: SERVER },
};

const CAUSES: Readonly<Record<string, Cause>> = {
  ...MODEL_CAUSES,
  PI_MODEL_AUTH_FAILED: { name: "模型服务不认密钥（401/403）", where: MODEL },
  PI_FINAL_ANSWER_INCOMPLETE: { name: "模型的回答没写完", where: MODEL },
  PI_FINAL_ANSWER_EMPTY: { name: "模型最后没写回答", where: MODEL },
  RUNTIME_FINAL_ANSWER_INVALID: { name: "最后的回答不合格式", where: MODEL },
  MODEL_ROUTE_UNAVAILABLE: { name: "没有能用的模型", where: MODEL },
  PI_TOOL_LOOP_DETECTED: { name: "同一个工具绕圈调用", where: TOOL },
  RUNTIME_TOOL_EXECUTION_UNRESOLVED: { name: "工具跑完没有结果", where: TOOL },
  RUNTIME_TOOL_CHECKPOINT_FAILED: { name: "工具结果没存下", where: TOOL },
  RUNTIME_KNOWN_RESULT_UNAVAILABLE: { name: "工具结果读不回来", where: TOOL },
  RUNTIME_TOOL_RESULT_UNKNOWN: { name: "不知道工具办没办成", where: TOOL },
  [CUT_OFF_CODE]: { name: "一步卡住，一直没有动静", where: SERVER },
  RUNTIME_ATTEMPT_INTERRUPTED: { name: "跑到一半服务重启", where: SERVER },
  PI_RUNTIME_DID_NOT_SETTLE: { name: "Agent 循环没有收尾", where: SERVER },
  PI_RUNTIME_ERROR: { name: "Agent 循环出错", where: SERVER },
  PI_UNKNOWN_EVENT_TYPE: { name: "Agent 循环收到不认识的事件", where: SERVER },
  RUNTIME_COMPLETION_OUTPUT_MISSING: { name: "跑完了但回答丢了", where: SERVER },
  WORKER_BUDGET_EXCEEDED: { name: "花费到了这一轮的上限", where: SERVER },
  WORKER_PROGRESS_BUDGET_EXCEEDED: { name: "步数到了这一轮的上限", where: SERVER },
  SANDBOX_ADMINISTRATOR_CONFIRMED_CLEANUP: { name: "工作区被手动清理", where: SERVER },
};

export function causeOf(code: string | null): {
  readonly key: string;
  readonly name: string;
  readonly where: string;
  readonly cutOff: boolean;
} {
  const cutOff = code === CUT_OFF_CODE;
  if (code === null) return { key: NO_CODE, name: "没记下原因", where: "—", cutOff };
  const known = CAUSES[code];
  return known
    ? { key: code, ...known, cutOff }
    : { key: code, name: "没见过的错误", where: "还没写过说明", cutOff };
}
