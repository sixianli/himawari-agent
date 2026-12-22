import { createServer } from "node:http";
import { Readable } from "node:stream";
import { chatFor, decisionFrom } from "./decisions.mjs";

const PLAN_USED_UP = new Set([401, 402, 403, 429]);
const SHOWN = 300;

async function bodyOf(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function modelIn(body) {
  try {
    const { model } = JSON.parse(body.toString("utf8"));
    return typeof model === "string" ? model : null;
  } catch {
    return null;
  }
}

export function paidByPlan(model, planProviders) {
  return planProviders.some((provider) => String(model ?? "").startsWith(`${provider}/`));
}

export async function planRelay({ upstream, key, planProviders, maximumRequests, accepts }) {
  const base = upstream.replace(/\/$/u, "");
  const used = { requests: 0, refused: [], stopped: null };
  const server = createServer((request, response) => {
    const refuse = (status, code) => {
      used.refused.push(code);
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { type: code, message: code } }));
    };
    (async () => {
      if (![request.headers.authorization, request.headers["x-api-key"]].some(accepts))
        return refuse(401, "NOT_THIS_WALK");
      const asked = await bodyOf(request);
      const path = request.url.replace(/^\/v1/u, "");
      const headers = {
        authorization: `Bearer ${key}`,
        ...(request.headers["x-api-key"] ? { "x-api-key": key } : {}),
      };
      for (const [name, value] of Object.entries(request.headers))
        if (/^(accept|content-type|anthropic-|x-magpie-)/u.test(name)) headers[name] = value;
      if (request.method === "GET" && path === "/models") {
        const listed = await fetch(`${base}/models`, { headers });
        const catalog = await listed.json();
        response.writeHead(listed.status, { "content-type": "application/json" });
        return response.end(
          JSON.stringify({
            ...catalog,
            data: (catalog.data ?? []).filter(({ id }) => paidByPlan(id, planProviders)),
          }),
        );
      }
      if (request.method !== "POST" || !paidByPlan(modelIn(asked), planProviders))
        return refuse(403, "NOT_PAID_BY_PLAN");
      if (used.stopped) return refuse(402, "STOPPED_FOR_TODAY");
      if (used.requests >= maximumRequests) {
        used.stopped = "too many requests";
        return refuse(402, "STOPPED_FOR_TODAY");
      }
      used.requests += 1;
      const left = new AbortController();
      response.once("close", () => left.abort());
      const decision = path === "/decisions" ? JSON.parse(asked.toString("utf8")) : null;
      const answer = await fetch(`${base}${decision ? "/chat/completions" : path}`, {
        method: "POST",
        headers,
        body: decision ? JSON.stringify(chatFor(decision)) : asked,
        signal: left.signal,
      });
      const provider = answer.headers.get("x-magpie-provider");
      if (provider !== null && !planProviders.includes(provider))
        used.stopped = `answered by ${provider}`;
      const passed = {};
      for (const [name, value] of answer.headers)
        if (/^(content-type|retry-after|request-id|x-magpie-)/u.test(name)) passed[name] = value;
      if (decision && answer.ok) {
        const decided = JSON.stringify(decisionFrom(decision, await answer.json()));
        response.writeHead(200, { "content-type": "application/json" });
        return response.end(decided);
      }
      response.writeHead(answer.status, passed);
      if (!answer.ok) {
        const refusal = await answer.text();
        if (PLAN_USED_UP.has(answer.status) || /credit balance/iu.test(refusal))
          used.stopped = `${answer.status} ${refusal.slice(0, SHOWN)}`;
        return response.end(refusal);
      }
      Readable.fromWeb(answer.body)
        .on("error", () => response.destroy())
        .pipe(response);
    })().catch(() => {
      if (response.headersSent) response.destroy();
      else refuse(502, "UPSTREAM_UNREACHABLE");
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    used,
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
