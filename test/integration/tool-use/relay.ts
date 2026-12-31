import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import {
  type EvalAdmission,
  type EvalBudget,
  EvalBudgetExceeded,
  type EvalPrice,
  type EvalUsage,
  usageFromResponseText,
} from "../../../scripts/evals/eval-budget.mjs";

export interface ModelRelay {
  readonly baseUrl: string;
  readonly requests: number;
  readonly refusedOverBudget: EvalBudgetExceeded | undefined;
  close(): Promise<void>;
}

export interface ShownText {
  readonly at: number;
  readonly text: string;
}

export interface RelayExchange {
  readonly session: string;
  readonly askedAt: number;
  readonly sentAt: number;
  readonly answeredAt: number;
  readonly usage: EvalUsage | undefined;
  readonly shown: readonly ShownText[];
}

export interface RelayRefusal {
  readonly status: number | null;
  readonly afterMs: number;
  readonly said: string;
}

const REFUSAL_WORDS = 300;

export type RelayFetch = (url: string, init: RequestInit) => Promise<Response>;

function textOfEvent(event: string): string {
  const data = event
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .join("");
  if (!data.startsWith("{")) return "";
  const parsed = JSON.parse(data) as {
    delta?: { type?: string; text?: string };
    choices?: { delta?: { content?: string | null } }[];
  };
  if (parsed.delta?.type === "text_delta") return parsed.delta.text ?? "";
  return parsed.choices?.[0]?.delta?.content ?? "";
}

async function readAnswer(
  stream: ReadableStream<Uint8Array>,
): Promise<{ readonly raw: string; readonly shown: readonly ShownText[] }> {
  const decoder = new TextDecoder();
  const shown: ShownText[] = [];
  let raw = "";
  let parsedTo = 0;
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
    raw += decoder.decode(chunk, { stream: true });
    const end = raw.lastIndexOf("\n\n");
    if (end < parsedTo) continue;
    const text = raw.slice(parsedTo, end).split("\n\n").map(textOfEvent).join("");
    parsedTo = end + 2;
    if (text) shown.push({ at: Date.now(), text });
  }
  return { raw: raw + decoder.decode(), shown };
}

async function body(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function sessionOf(request: IncomingMessage): string {
  const affinity = request.headers["x-session-affinity"];
  return typeof affinity === "string" && affinity.length > 0 ? affinity : "himawari-tool-use-eval";
}

function maxOutputTokensOf(requestBody: Buffer, fallback: number | undefined): number {
  const parsed = JSON.parse(requestBody.toString("utf8")) as {
    max_tokens?: unknown;
    max_completion_tokens?: unknown;
  };
  const value = parsed.max_tokens ?? parsed.max_completion_tokens ?? fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0)
    throw new Error("RELAY_MAX_OUTPUT_TOKENS_REQUIRED");
  return value;
}

const FORWARDED_HEADERS = ["anthropic-version", "anthropic-beta"] as const;

function upstreamAuthentication(request: IncomingMessage, apiKey: string): Record<string, string> {
  const forwarded = Object.fromEntries(
    FORWARDED_HEADERS.flatMap((name) => {
      const value = request.headers[name];
      return typeof value === "string" && value.length > 0 ? [[name, value]] : [];
    }),
  );
  return request.headers["x-api-key"] === undefined
    ? { ...forwarded, authorization: `Bearer ${apiKey}` }
    : { ...forwarded, "x-api-key": apiKey };
}

export async function startModelRelay(input: {
  readonly upstream: string;
  readonly apiKey: string;
  readonly fetch: RelayFetch;
  readonly catalog?: unknown;
  readonly observe?: (body: Buffer) => void;
  readonly answered?: (exchange: RelayExchange) => void;
  readonly refused?: (refusal: RelayRefusal) => void;
  readonly budget?: EvalBudget;
  readonly price?: EvalPrice;
  readonly defaultMaxOutputTokens?: number;
}): Promise<ModelRelay> {
  let requests = 0;
  let refusedOverBudget: EvalBudgetExceeded | undefined;
  const openAnswers = new Set<Promise<void>>();
  const admit = async (budget: EvalBudget, asked: Parameters<EvalBudget["admit"]>[0]) => {
    for (;;) {
      try {
        const admission = budget.admit(asked);
        let answered = () => {};
        const answer = new Promise<void>((resolve) => {
          answered = resolve;
        });
        openAnswers.add(answer);
        return {
          settle: (usage: Parameters<EvalAdmission["settle"]>[0]) => {
            admission.settle(usage);
            openAnswers.delete(answer);
            answered();
          },
        };
      } catch (error) {
        if (!(error instanceof EvalBudgetExceeded) || openAnswers.size === 0) throw error;
        await Promise.race(openAnswers);
      }
    }
  };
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
    const askedAt = Date.now();
    const requestBody = observed(await body(request));
    let admission: Awaited<ReturnType<typeof admit>> | undefined;
    if (input.budget) {
      try {
        admission = await admit(input.budget, {
          requestBytes: requestBody.length,
          maxOutputTokens: maxOutputTokensOf(requestBody, input.defaultMaxOutputTokens),
          ...(input.price ? { price: input.price } : {}),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "relay";
        if (error instanceof EvalBudgetExceeded) refusedOverBudget = error;
        response.writeHead(error instanceof EvalBudgetExceeded ? 402 : 400, {
          "content-type": "application/json",
        });
        response.end(JSON.stringify({ error: { type: "eval_budget", message } }));
        return;
      }
    }
    const sentAt = Date.now();
    try {
      const forwarded = await input.fetch(`${upstream}/${url.slice("/v1/".length)}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...upstreamAuthentication(request, input.apiKey),
          "x-opencode-session": sessionOf(request),
        },
        body: new Uint8Array(requestBody),
      });
      response.writeHead(forwarded.status, {
        "content-type": forwarded.headers.get("content-type") ?? "application/json",
      });
      if (!forwarded.body) {
        admission?.settle({});
        response.end();
        return;
      }
      if (!admission) {
        Readable.fromWeb(forwarded.body as never).pipe(response);
        return;
      }
      const [toClient, toBudget] = forwarded.body.tee();
      const settled = admission;
      const ok = forwarded.ok;
      void readAnswer(toBudget).then(
        ({ raw, shown }) => {
          const usage = ok ? usageFromResponseText(raw) : {};
          settled.settle(usage);
          if (!ok)
            input.refused?.({
              status: forwarded.status,
              afterMs: Date.now() - sentAt,
              said: raw.slice(0, REFUSAL_WORDS),
            });
          input.answered?.({
            session: sessionOf(request),
            askedAt,
            sentAt,
            answeredAt: Date.now(),
            usage,
            shown,
          });
        },
        () => {
          settled.settle(undefined);
        },
      );
      Readable.fromWeb(toClient as never).pipe(response);
    } catch (error) {
      admission?.settle(undefined);
      input.refused?.({
        status: null,
        afterMs: Date.now() - sentAt,
        said: String(error).slice(0, REFUSAL_WORDS),
      });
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
    get refusedOverBudget() {
      return refusedOverBudget;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
