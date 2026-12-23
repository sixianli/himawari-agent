export const GMAIL_MCP_ENDPOINT = "https://gmailmcp.googleapis.com/mcp/v1";

const PROTOCOL_VERSION = "2025-06-18";
const WORD = /^[A-Za-z0-9_.-]{1,64}$/u;

export interface GmailMcpProbeResult {
  readonly step: "initialize" | "tools_list" | "done";
  readonly status: number | null;
  readonly outcome: "ok" | "http_error" | "protocol_error" | "network_error";
  readonly errorWord: string | null;
  readonly toolCount: number | null;
  readonly canSend: boolean | null;
}

export interface GmailMcpProbeOptions {
  readonly accessToken: string;
  readonly endpoint?: string;
  readonly fetch?: typeof fetch;
  readonly signal?: AbortSignal;
}

function word(value: unknown): string | null {
  return typeof value === "string" && WORD.test(value) ? value : null;
}

const SCOPE_PREFIX = "https://www.googleapis.com/auth/";
const MEDIA_TYPE = /^[a-z]+\/[a-z0-9.+-]{1,64}$/u;

export interface GmailMcpRefusal {
  readonly challenge: string | null;
  readonly scopes: readonly string[];
  readonly bodyType: string | null;
  readonly bodyBytes: number;
}

function refusalOf(response: Response, bodyBytes: number): GmailMcpRefusal {
  const authenticate = response.headers.get("www-authenticate") ?? "";
  const scope = authenticate.match(/\bscope="([^"]*)"/u)?.[1] ?? "";
  const mediaType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
  return {
    challenge: word(authenticate.match(/\berror="([^"]*)"/u)?.[1]),
    scopes: scope
      .split(/\s+/u)
      .map((entry) =>
        word(entry.startsWith(SCOPE_PREFIX) ? entry.slice(SCOPE_PREFIX.length) : entry),
      )
      .filter((entry): entry is string => entry !== null)
      .slice(0, 10),
    bodyType: MEDIA_TYPE.test(mediaType) ? mediaType : null,
    bodyBytes,
  };
}

async function readAnswer(
  response: Response,
): Promise<{ readonly message: Record<string, unknown> | null; readonly bytes: number }> {
  const text = await response.text();
  return { message: parseJsonRpc(text, response), bytes: Buffer.byteLength(text) };
}

async function readJsonRpc(response: Response): Promise<Record<string, unknown> | null> {
  return parseJsonRpc(await response.text(), response);
}

function parseJsonRpc(text: string, response: Response): Record<string, unknown> | null {
  const type = response.headers.get("content-type") ?? "";
  const body = type.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .find((line) => line.length > 0)
    : text;
  if (!body) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function errorWord(message: Record<string, unknown> | null): string | null {
  const error = message?.["error"];
  if (typeof error !== "object" || error === null) return null;
  const record = error as Record<string, unknown>;
  return (
    word(record["status"]) ??
    word(typeof record["code"] === "number" ? `rpc${record["code"]}` : null)
  );
}

export async function probeGmailMcp(options: GmailMcpProbeOptions): Promise<GmailMcpProbeResult> {
  const call = options.fetch ?? fetch;
  const endpoint = options.endpoint ?? GMAIL_MCP_ENDPOINT;
  const headers: Record<string, string> = {
    authorization: `Bearer ${options.accessToken}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": PROTOCOL_VERSION,
  };
  const post = (body: unknown) =>
    call(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  const failure = (
    step: GmailMcpProbeResult["step"],
    outcome: GmailMcpProbeResult["outcome"],
    status: number | null,
    word_: string | null,
  ): GmailMcpProbeResult => ({
    step,
    status,
    outcome,
    errorWord: word_,
    toolCount: null,
    canSend: null,
  });
  try {
    const initialized = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "himawari-probe", version: "1" },
      },
    });
    const initMessage = await readJsonRpc(initialized);
    if (!initialized.ok)
      return failure("initialize", "http_error", initialized.status, errorWord(initMessage));
    if (!initMessage || initMessage["error"])
      return failure("initialize", "protocol_error", initialized.status, errorWord(initMessage));
    const session = initialized.headers.get("mcp-session-id");
    if (session) headers["mcp-session-id"] = session;
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }).then((answer) =>
      answer.text(),
    );
    const listed = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const listMessage = await readJsonRpc(listed);
    if (!listed.ok)
      return failure("tools_list", "http_error", listed.status, errorWord(listMessage));
    const result = listMessage?.["result"];
    const tools =
      typeof result === "object" && result !== null
        ? (result as Record<string, unknown>)["tools"]
        : undefined;
    if (!Array.isArray(tools))
      return failure("tools_list", "protocol_error", listed.status, errorWord(listMessage));
    const names = tools.map((tool) =>
      typeof tool === "object" && tool !== null ? (tool as Record<string, unknown>)["name"] : null,
    );
    return {
      step: "done",
      status: listed.status,
      outcome: "ok",
      errorWord: null,
      toolCount: tools.length,
      canSend: names.some((name) => name === "send_message" || name === "gmail.send_message"),
    };
  } catch (error) {
    return failure("initialize", "network_error", null, word((error as { name?: unknown }).name));
  }
}

export const GMAIL_MCP_SELF_ENDPOINT = "https://gmailmcp.googleapis.com/mcp/v1self";

export interface GmailMcpToolShape {
  readonly name: string;
  readonly readOnly: boolean | null;
  readonly destructive: boolean | null;
  readonly parameters: readonly string[];
  readonly required: readonly string[];
}

export interface GmailMcpInspection {
  readonly endpoint: string;
  readonly step: "initialize" | "tools_list" | "sample_call" | "done";
  readonly status: number | null;
  readonly outcome: "ok" | "http_error" | "protocol_error" | "network_error";
  readonly errorWord: string | null;
  readonly errorReasons: readonly string[];
  readonly refusal: GmailMcpRefusal | null;
  readonly protocolVersion: string | null;
  readonly serverCapabilities: readonly string[];
  readonly tools: readonly GmailMcpToolShape[];
  readonly sampleCall: {
    readonly tool: string;
    readonly arguments: readonly string[];
    readonly isError: boolean;
    readonly errorWord: string | null;
    readonly contentTypes: readonly string[];
    readonly structuredKeys: readonly string[];
    readonly firstListLength: number | null;
  } | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function errorReasons(message: Record<string, unknown> | null): string[] {
  const details = record(message?.["error"])?.["details"];
  if (!Array.isArray(details)) return [];
  return details
    .map((detail) => word(record(detail)?.["reason"]))
    .filter((reason): reason is string => reason !== null)
    .slice(0, 5);
}

function toolShape(tool: unknown): GmailMcpToolShape | null {
  const entry = record(tool);
  const name = word(entry?.["name"]);
  if (!entry || !name) return null;
  const annotations = record(entry["annotations"]);
  const schema = record(entry["inputSchema"]);
  const properties = record(schema?.["properties"]);
  const required = Array.isArray(schema?.["required"]) ? (schema["required"] as unknown[]) : [];
  const flag = (key: string) =>
    typeof annotations?.[key] === "boolean" ? (annotations[key] as boolean) : null;
  return {
    name,
    readOnly: flag("readOnlyHint"),
    destructive: flag("destructiveHint"),
    parameters: Object.keys(properties ?? {})
      .map(word)
      .filter((key): key is string => key !== null),
    required: required.map(word).filter((key): key is string => key !== null),
  };
}

function sampleArguments(tool: GmailMcpToolShape): Record<string, unknown> {
  const sample: Record<string, unknown> = {};
  if (tool.parameters.includes("query")) sample["query"] = "in:inbox";
  for (const key of ["pageSize", "maxResults", "max_results", "page_size"])
    if (tool.parameters.includes(key)) sample[key] = 1;
  return sample;
}

export async function inspectGmailMcp(
  options: GmailMcpProbeOptions & { readonly sampleTool?: string },
): Promise<GmailMcpInspection> {
  const call = options.fetch ?? fetch;
  const endpoint = options.endpoint ?? GMAIL_MCP_ENDPOINT;
  const headers: Record<string, string> = {
    authorization: `Bearer ${options.accessToken}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": PROTOCOL_VERSION,
  };
  const post = (body: unknown) =>
    call(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  let state: GmailMcpInspection = {
    endpoint,
    step: "initialize",
    status: null,
    outcome: "network_error",
    errorWord: null,
    errorReasons: [],
    refusal: null,
    protocolVersion: null,
    serverCapabilities: [],
    tools: [],
    sampleCall: null,
  };
  const fail = (
    outcome: GmailMcpInspection["outcome"],
    response: Response,
    answer: { readonly message: Record<string, unknown> | null; readonly bytes: number },
  ): GmailMcpInspection => ({
    ...state,
    status: response.status,
    outcome,
    errorWord: errorWord(answer.message),
    errorReasons: errorReasons(answer.message),
    refusal: response.ok ? null : refusalOf(response, answer.bytes),
  });
  try {
    const initialized = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "himawari-probe", version: "1" },
      },
    });
    const initAnswer = await readAnswer(initialized);
    const initMessage = initAnswer.message;
    if (!initialized.ok) return fail("http_error", initialized, initAnswer);
    if (!initMessage || initMessage["error"])
      return fail("protocol_error", initialized, initAnswer);
    const initResult = record(initMessage["result"]);
    state = {
      ...state,
      protocolVersion: word(initResult?.["protocolVersion"]),
      serverCapabilities: Object.keys(record(initResult?.["capabilities"]) ?? {})
        .map(word)
        .filter((key): key is string => key !== null),
      step: "tools_list",
    };
    const session = initialized.headers.get("mcp-session-id");
    if (session) headers["mcp-session-id"] = session;
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }).then((answer) =>
      answer.text(),
    );
    const listed = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const listAnswer = await readAnswer(listed);
    if (!listed.ok) return fail("http_error", listed, listAnswer);
    const tools = record(listAnswer.message?.["result"])?.["tools"];
    if (!Array.isArray(tools)) return fail("protocol_error", listed, listAnswer);
    state = {
      ...state,
      status: listed.status,
      tools: tools.map(toolShape).filter((tool): tool is GmailMcpToolShape => tool !== null),
    };
    const sample = state.tools.find(
      (tool) => tool.name === (options.sampleTool ?? "search_threads"),
    );
    if (!sample) return { ...state, step: "done", outcome: "ok" };
    state = { ...state, step: "sample_call" };
    const argumentsUsed = sampleArguments(sample);
    const called = await post({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: sample.name, arguments: argumentsUsed },
    });
    const callAnswer = await readAnswer(called);
    const callMessage = callAnswer.message;
    if (!called.ok) return fail("http_error", called, callAnswer);
    if (!callMessage || callMessage["error"]) return fail("protocol_error", called, callAnswer);
    const result = record(callMessage["result"]);
    const content = Array.isArray(result?.["content"]) ? (result["content"] as unknown[]) : [];
    const structured = record(result?.["structuredContent"]);
    const firstList = Object.values(structured ?? {}).find(Array.isArray) as unknown[] | undefined;
    const isError = result?.["isError"] === true;
    const errorText = isError
      ? content.map((item) => record(item)?.["text"]).find((text) => typeof text === "string")
      : undefined;
    return {
      ...state,
      step: "done",
      status: called.status,
      outcome: "ok",
      sampleCall: {
        tool: sample.name,
        arguments: Object.keys(argumentsUsed),
        isError,
        errorWord:
          typeof errorText === "string"
            ? (errorText.match(/\b[A-Z][A-Z_]{3,63}\b/u)?.[0] ?? "other")
            : null,
        contentTypes: content
          .map((item) => word(record(item)?.["type"]))
          .filter((type): type is string => type !== null),
        structuredKeys: Object.keys(structured ?? {})
          .map(word)
          .filter((key): key is string => key !== null),
        firstListLength: firstList ? firstList.length : null,
      },
    };
  } catch (error) {
    return {
      ...state,
      outcome: "network_error",
      errorWord: word((error as { name?: unknown }).name),
    };
  }
}
