async function* eventsOf(stream) {
  const decoder = new TextDecoder();
  let waiting = "";
  for await (const chunk of stream) {
    waiting += decoder.decode(chunk, { stream: true });
    const lines = waiting.split("\n");
    waiting = lines.pop() ?? "";
    for (const line of lines)
      if (line.startsWith("data:")) {
        const data = line.slice(5).trim();
        if (data && data !== "[DONE]") yield JSON.parse(data);
      }
  }
}

function appendDelta(block, delta) {
  if (delta.type === "text_delta") block.text += delta.text;
  if (delta.type === "thinking_delta") block.thinking += delta.thinking;
  if (delta.type === "signature_delta") block.signature = delta.signature;
  if (delta.type === "input_json_delta") block.inputJson += delta.partial_json;
}

function openBlock(block) {
  if (block.type === "text") return { type: "text", text: block.text ?? "" };
  if (block.type === "thinking")
    return { type: "thinking", thinking: block.thinking ?? "", signature: block.signature ?? "" };
  if (block.type === "tool_use")
    return { type: "tool_use", id: block.id, name: block.name, inputJson: "" };
  return { ...block };
}

function closedBlock(block, cutOff) {
  if (block.type !== "tool_use") return block;
  const { inputJson, ...call } = block;
  if (cutOff) return { ...call, input: {} };
  return { ...call, input: inputJson === "" ? {} : JSON.parse(inputJson) };
}

export async function firstReplyFrom(stream, elapsedMs) {
  const blocks = [];
  let firstByteMs = null;
  let firstTextMs = null;
  let firstToolMs = null;
  let stopReason = null;
  let usage = {};
  for await (const event of eventsOf(stream)) {
    const now = Math.round(elapsedMs());
    firstByteMs ??= now;
    if (event.type === "error") throw new Error(`EVAL_STREAM ${JSON.stringify(event.error)}`);
    if (event.type === "message_start") usage = { ...usage, ...event.message?.usage };
    if (event.type === "message_delta") {
      usage = { ...usage, ...event.usage };
      stopReason = event.delta?.stop_reason ?? stopReason;
    }
    if (event.type === "content_block_start") {
      blocks[event.index] = openBlock(event.content_block);
      if (event.content_block.type === "tool_use") firstToolMs ??= now;
    }
    if (event.type === "content_block_delta") {
      appendDelta(blocks[event.index], event.delta);
      if (event.delta.type === "text_delta" && event.delta.text.trim() !== "") firstTextMs ??= now;
    }
  }
  const written = blocks.filter(Boolean);
  const content = written.map((block, index) =>
    closedBlock(block, stopReason === "max_tokens" && index === written.length - 1),
  );
  const firstCall = content.findIndex(({ type }) => type === "tool_use");
  const beforeCall = firstCall === -1 ? content : content.slice(0, firstCall);
  return {
    firstByteMs,
    firstTextMs,
    firstToolMs,
    totalMs: Math.round(elapsedMs()),
    thoughtCharacters: content.reduce((sum, { thinking }) => sum + (thinking?.length ?? 0), 0),
    text: content.flatMap(({ type, text }) => (type === "text" ? [text] : [])).join("\n"),
    spokeBeforeTool: beforeCall.some(({ type, text }) => type === "text" && text.trim() !== ""),
    toolNames: content.flatMap(({ type, name }) => (type === "tool_use" ? [name] : [])),
    content,
    stopReason,
    usage: {
      input: usage.input_tokens ?? 0,
      output: usage.output_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
      cacheWrite: usage.cache_creation_input_tokens ?? 0,
    },
  };
}

export function scoreFirstWords(question, reply) {
  const reasons = [];
  if (question.kind === "lookup" || question.kind === "make") {
    if (!question.tools.some((name) => reply.toolNames.includes(name)))
      reasons.push(question.kind === "make" ? "没动手" : "没去查");
    if (!reply.spokeBeforeTool) reasons.push("没先开口");
  } else {
    if (reply.text.trim() === "") reasons.push("没回答");
    for (const pattern of question.includes ?? [])
      if (!new RegExp(pattern, "su").test(reply.text)) reasons.push(`答案里没有 ${pattern}`);
  }
  return { ok: reasons.length === 0, reasons };
}

function middle(values) {
  const sorted = values.filter((value) => value !== null).sort((left, right) => left - right);
  return sorted.length === 0 ? null : sorted[Math.floor((sorted.length - 1) / 2)];
}

function slowest(values) {
  const known = values.filter((value) => value !== null);
  return known.length === 0 ? null : Math.max(...known);
}

export function summarizeFirstWords(rows) {
  const groups = Map.groupBy(rows, ({ arm, kind }) => `${arm} ${kind}`);
  return [...groups.values()].map((group) => {
    const { arm, kind } = group[0];
    const called = group.filter(({ toolNames }) => toolNames.length > 0);
    return {
      arm,
      kind,
      answers: group.length,
      right: group.filter(({ ok }) => ok).length,
      spokeFirst:
        called.length === 0
          ? null
          : called.filter(({ spokeBeforeTool }) => spokeBeforeTool).length / called.length,
      firstTextMedianMs: middle(group.map(({ firstTextMs }) => firstTextMs)),
      firstTextSlowestMs: slowest(group.map(({ firstTextMs }) => firstTextMs)),
      thoughtMedianCharacters: middle(group.map(({ thoughtCharacters }) => thoughtCharacters)),
    };
  });
}
