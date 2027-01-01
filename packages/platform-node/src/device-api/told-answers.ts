import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { DEVICE_API_PREFIX, header, rawQuery, requestPath } from "./ports.js";

export const TOLD_ANSWER_KEPT_MILLISECONDS = 10 * 60_000;
export const TOLD_ANSWER_BYTES = 2 * 1024 * 1024;
export const TOLD_ANSWERS_BYTES = 16 * 1024 * 1024;

const SINGLE_USE_SIGN_IN_PATHS = new Set(["sign-in/finish", "sign-in/setup/finish"]);
const HEADERS_OF_ONE_CONNECTION = new Set([
  "connection",
  "content-length",
  "date",
  "keep-alive",
  "transfer-encoding",
]);

interface ToldAnswer {
  readonly statusCode: number;
  readonly headers: Readonly<Record<string, number | string | string[] | undefined>>;
  readonly body: Buffer;
}

interface AskedOnce {
  readonly answer: Promise<ToldAnswer | undefined>;
  readonly settle: (answer: ToldAnswer | undefined) => void;
  readonly key: string;
  known: boolean;
}

function askingKey(request: FastifyRequest): string | undefined {
  if (request.method !== "POST") return undefined;
  const hash = createHash("sha256").update(`${requestPath(request)}\n${rawQuery(request)}\n`);
  const signature = header(request, "signature");
  const signatureInput = header(request, "signature-input");
  if (signature !== undefined && signatureInput !== undefined)
    return hash
      .update(`${signatureInput}\n${signature}\n${header(request, "content-digest") ?? ""}`)
      .digest("base64url");
  const path = requestPath(request).slice(DEVICE_API_PREFIX.length + 1);
  if (!SINGLE_USE_SIGN_IN_PATHS.has(path) || !Buffer.isBuffer(request.body)) return undefined;
  return hash.update(request.body).digest("base64url");
}

export function repeatToldAnswers(
  device: FastifyInstance,
  options: { readonly stillAllowed: (request: FastifyRequest) => Promise<unknown> },
): { readonly recognised: (request: FastifyRequest) => void } {
  const asked = new Map<string, AskedOnce>();
  const asking = new WeakMap<FastifyRequest, AskedOnce>();
  const kept = new Map<string, { readonly bytes: number; readonly timer: NodeJS.Timeout }>();
  let keptBytes = 0;

  const forget = (key: string) => {
    asked.delete(key);
    const held = kept.get(key);
    if (!held) return;
    clearTimeout(held.timer);
    keptBytes -= held.bytes;
    kept.delete(key);
  };
  const keep = (key: string, bytes: number) => {
    const timer = setTimeout(() => forget(key), TOLD_ANSWER_KEPT_MILLISECONDS);
    timer.unref();
    kept.set(key, { bytes, timer });
    keptBytes += bytes;
    for (const oldest of kept.keys()) {
      if (keptBytes <= TOLD_ANSWERS_BYTES) break;
      forget(oldest);
    }
  };
  const finish = (request: FastifyRequest, answer?: ToldAnswer) => {
    const own = asking.get(request);
    if (!own) return;
    asking.delete(request);
    own.settle(answer);
    if (answer) keep(own.key, answer.body.length);
    else asked.delete(own.key);
  };

  device.addHook("preHandler", async (request, reply) => {
    const key = askingKey(request);
    if (key === undefined) return;
    const earlier = asked.get(key);
    if (earlier) {
      const answer = await earlier.answer;
      if (!answer) return;
      await options.stillAllowed(request);
      for (const [name, value] of Object.entries(answer.headers))
        if (value !== undefined) reply.header(name, value);
      return reply.code(answer.statusCode).send(answer.body);
    }
    let settle: AskedOnce["settle"] = () => undefined;
    const answer = new Promise<ToldAnswer | undefined>((resolve) => {
      settle = resolve;
    });
    const own: AskedOnce = { answer, settle, key, known: false };
    asked.set(key, own);
    asking.set(request, own);
  });
  device.addHook("onSend", async (request, reply: FastifyReply, payload) => {
    const own = asking.get(request);
    if (!own) return payload;
    const signedIn = header(request, "signature") === undefined && reply.statusCode < 300;
    const body =
      typeof payload === "string" || Buffer.isBuffer(payload)
        ? Buffer.from(payload)
        : payload === null || payload === undefined
          ? Buffer.alloc(0)
          : undefined;
    if ((own.known || signedIn) && body && body.length <= TOLD_ANSWER_BYTES)
      finish(request, {
        statusCode: reply.statusCode,
        headers: Object.fromEntries(
          Object.entries(reply.getHeaders()).filter(
            ([name]) => !HEADERS_OF_ONE_CONNECTION.has(name.toLowerCase()),
          ),
        ),
        body,
      });
    else finish(request);
    return payload;
  });
  device.addHook("onResponse", async (request) => finish(request));
  device.addHook("onClose", async () => {
    for (const key of [...kept.keys()]) forget(key);
  });

  return {
    recognised: (request) => {
      const own = asking.get(request);
      if (own) own.known = true;
    },
  };
}
