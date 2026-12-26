import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";

const PLAN_USED_UP = new Set([401, 402, 403, 429]);
const SHOWN = 300;
const WHO_ASKS = "himawari-browser-walk";

async function bodyOf(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function jsonIn(body) {
  try {
    return JSON.parse(body.toString("utf8")) ?? {};
  } catch {
    return {};
  }
}

export function planOf(model, plans) {
  const [plan, ...name] = String(model ?? "").split("/");
  return name.length > 0 && Object.hasOwn(plans, plan)
    ? { upstream: plans[plan].replace(/\/$/u, ""), model: name.join("/") }
    : null;
}

export async function planRelay({ plans, key, catalog, maximumRequests, accepts }) {
  const used = { requests: 0, refused: [], stopped: null };
  const walk = `${WHO_ASKS}-${randomUUID()}`;
  const server = createServer((request, response) => {
    const answerWith = (status, value) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const refuse = (status, code) => {
      used.refused.push(code);
      answerWith(status, { error: { type: code, message: code } });
    };
    (async () => {
      if (![request.headers.authorization, request.headers["x-api-key"]].some(accepts))
        return refuse(401, "NOT_THIS_WALK");
      const path = request.url.replace(/^\/v1/u, "");
      if (request.method === "GET" && path === "/used") return answerWith(200, used);
      if (request.method === "GET" && path === "/models")
        return answerWith(200, {
          object: "list",
          data: catalog.filter(({ id }) => planOf(id, plans)),
        });
      const asked = jsonIn(await bodyOf(request));
      const plan = planOf(asked.model, plans);
      if (request.method !== "POST" || !plan) return refuse(403, "NOT_PAID_BY_PLAN");
      if (used.stopped) return refuse(402, "STOPPED_FOR_TODAY");
      if (used.requests >= maximumRequests) {
        used.stopped = "too many requests";
        return refuse(402, "STOPPED_FOR_TODAY");
      }
      used.requests += 1;
      const headers = {
        authorization: `Bearer ${key}`,
        ...(request.headers["x-api-key"] ? { "x-api-key": key } : {}),
        "user-agent": WHO_ASKS,
        "x-opencode-session": request.headers["x-session-affinity"] ?? walk,
      };
      for (const [name, value] of Object.entries(request.headers))
        if (/^(accept|content-type|anthropic-)/u.test(name)) headers[name] = value;
      const left = new AbortController();
      response.once("close", () => left.abort());
      const answer = await fetch(`${plan.upstream}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...asked, model: plan.model }),
        signal: left.signal,
      });
      const passed = {};
      for (const [name, value] of answer.headers)
        if (/^(content-type|retry-after|request-id)/u.test(name)) passed[name] = value;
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
