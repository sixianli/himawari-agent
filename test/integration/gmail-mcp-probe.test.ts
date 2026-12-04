import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { probeGmailMcp } from "../../packages/platform-node/src/gmail-mcp-probe.js";

describe("[GMCP-1] the Gmail MCP access probe", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  });

  async function stub(
    handler: (
      body: Record<string, unknown>,
      request: IncomingMessage,
    ) => {
      readonly status?: number;
      readonly stream?: boolean;
      readonly headers?: Record<string, string>;
      readonly json: unknown;
    },
  ) {
    const seen: string[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        seen.push(`${String(body["method"])}:${request.headers.authorization ?? ""}`);
        const answer = handler(body, request);
        const payload = JSON.stringify(answer.json);
        response.writeHead(answer.status ?? 200, {
          "content-type": answer.stream ? "text/event-stream" : "application/json",
          ...(answer.headers ?? {}),
        });
        response.end(answer.stream ? `event: message\ndata: ${payload}\n\n` : payload);
      });
    });
    servers.push(server);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const { port } = server.address() as AddressInfo;
    return { endpoint: `http://127.0.0.1:${port}/mcp/v1`, seen };
  }

  it("counts the tools Google's server lists and says whether sending is among them", async () => {
    const { endpoint, seen } = await stub((body, request) => {
      if (body["method"] === "initialize")
        return {
          json: { jsonrpc: "2.0", id: 1, result: {} },
          headers: { "mcp-session-id": "s-1" },
        };
      if (body["method"] === "tools/list") {
        expect(request.headers["mcp-session-id"]).toBe("s-1");
        return {
          stream: true,
          json: {
            jsonrpc: "2.0",
            id: 2,
            result: { tools: [{ name: "search_threads" }, { name: "send_message" }] },
          },
        };
      }
      return { json: {} };
    });
    expect(await probeGmailMcp({ accessToken: "token-1", endpoint })).toEqual({
      step: "done",
      status: 200,
      outcome: "ok",
      errorWord: null,
      toolCount: 2,
      canSend: true,
    });
    expect(seen).toEqual([
      "initialize:Bearer token-1",
      "notifications/initialized:Bearer token-1",
      "tools/list:Bearer token-1",
    ]);
  });

  it("[reverse] reports Google's refusal as a word, never the token or the message body", async () => {
    const { endpoint } = await stub(() => ({
      status: 401,
      json: { error: { code: 401, status: "UNAUTHENTICATED", message: "invalid token token-2" } },
    }));
    const result = await probeGmailMcp({ accessToken: "token-2", endpoint });
    expect(result).toEqual({
      step: "initialize",
      status: 401,
      outcome: "http_error",
      errorWord: "UNAUTHENTICATED",
      toolCount: null,
      canSend: null,
    });
    expect(JSON.stringify(result)).not.toContain("token-2");
  });

  it("[reverse] a server nobody is listening on is a network error, not a crash", async () => {
    const { endpoint } = await stub(() => ({ json: {} }));
    await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
    const result = await probeGmailMcp({ accessToken: "token-3", endpoint });
    expect(result.outcome).toBe("network_error");
    expect(result.toolCount).toBeNull();
  });
});
