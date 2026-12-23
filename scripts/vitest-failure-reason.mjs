const TIMEOUT_PLACEHOLDER = "Error: STACK_TRACE_ERROR";

export function failureReason(assertion) {
  const first = (assertion.failureMessages?.[0] ?? "").split("\n")[0].trim();
  const seconds = ((assertion.duration ?? 0) / 1000).toFixed(1);
  if (first === TIMEOUT_PLACEHOLDER) return `超时，跑了 ${seconds} 秒`;
  return `${first === "" ? "报告里没有原因" : first.slice(0, 300)}，跑了 ${seconds} 秒`;
}
