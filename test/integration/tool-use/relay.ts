import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";

export interface ModelRelay {
  readonly baseUrl: string;
  readonly requests: number;
  close(): Promise<void>;
}

export type RelayFetch = (url: string, init: RequestInit) => Promise<Response>;

async function body(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function sessionOf(request: IncomingMessage): string {
  const affinity = request.headers["x-session-affinity"];
  return typeof affinity === "string" && affinity.length > 0 ? affinity : "himawari-tool-use-eval";
}

export async function startModelRelay(input: {
  readonly upstream: string;
  readonly apiKey: string;
  readonly fetch: RelayFetch;
  readonly catalog?: unknown;
  readonly observe?: (body: Buffer) => void;
}): Promise<ModelRelay> {
  let requests = 0;
  const observed = (bytes: Buffer) => {
    input.observe?.(bytes);
    return bytes;
  };
  const upstream = input.upstream.replace(/\/+$/u, "");
  const server: Server = createServer(async (request, response) => {
    const url = request.url ?? "/";
    if (request.method === "GET" && url === "/v1/models" && input.catalog !== undefined) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(input.catalog));
      return;
    }
    if (request.method !== "POST" || !url.startsWith("/v1/")) {
      response.writeHead(404).end();
      return;
    }
    requests += 1;
    try {
      const forwarded = await input.fetch(`${upstream}/${url.slice("/v1/".length)}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${input.apiKey}`,
          "x-opencode-session": sessionOf(request),
        },
        body: new Uint8Array(observed(await body(request))),
      });
      response.writeHead(forwarded.status, {
        "content-type": forwarded.headers.get("content-type") ?? "application/json",
      });
      if (!forwarded.body) {
        response.end();
        return;
      }
      Readable.fromWeb(forwarded.body as never).pipe(response);
    } catch (error) {
      response.writeHead(502, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ error: { message: error instanceof Error ? error.message : "relay" } }),
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    get requests() {
      return requests;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
