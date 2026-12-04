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

async function readJsonRpc(response: Response): Promise<Record<string, unknown> | null> {
  const text = await response.text();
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
