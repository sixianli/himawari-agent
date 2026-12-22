import { createServer } from "node:http";
import { Readable } from "node:stream";

const MILLION = 1_000_000;
const FORWARDED_REQUEST_HEADERS = ["anthropic-beta", "anthropic-version", "content-type"];
const DROPPED_RESPONSE_HEADERS = new Set(["connection", "content-encoding", "content-length"]);

export function costOf(usage, price) {
  const tokens = (name) => usage[name] ?? 0;
  return (
    (tokens("input_tokens") * price.input +
      tokens("output_tokens") * price.output +
      tokens("cache_read_input_tokens") * price.cacheRead +
      tokens("cache_creation_input_tokens") * price.cacheWrite) /
    MILLION
  );
}

export function usageIn(text) {
  const usage = {};
  const add = (found) => {
    for (const [name, value] of Object.entries(found ?? {}))
      if (typeof value === "number") usage[name] = value;
  };
  if (text.trimStart().startsWith("{")) {
    add(JSON.parse(text).usage);
    return usage;
  }
  for (const line of text.split("\n")) {
    if (!line.startsWith("data: {")) continue;
    const event = JSON.parse(line.slice("data: ".length));
    add(event.message?.usage);
    add(event.usage);
  }
  return usage;
}

export class Purse {
  #spent = new Map();

  constructor({ total, each }) {
    this.total = total;
    this.each = each;
  }

  spentBy(run) {
    return this.#spent.get(run) ?? 0;
  }

  get spent() {
    return [...this.#spent.values()].reduce((sum, value) => sum + value, 0);
  }

  allows(run) {
    return this.spent < this.total && this.spentBy(run) < this.each;
  }

  charge(run, dollars) {
    this.#spent.set(run, this.spentBy(run) + dollars);
  }
}

async function bodyOf(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export async function openRelay({ host, key, model, price, purse, upstream }) {
  const refuse = (response, status, message) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify({ type: "error", error: { type: "trial_refused", message } }));
  };
  const server = createServer((request, response) => {
    void (async () => {
      const [, run, ...rest] = new URL(request.url, "http://relay").pathname.split("/");
      if (request.method !== "POST" || rest.join("/") !== "v1/messages")
        return refuse(response, 404, "only /v1/messages");
      const body = await bodyOf(request);
      if (JSON.parse(body.toString("utf8")).model !== model)
        return refuse(response, 400, `only ${model}`);
      if (!purse.allows(run)) return refuse(response, 402, "the trial budget is spent");
      const headers = { "x-api-key": key };
      for (const name of FORWARDED_REQUEST_HEADERS)
        if (request.headers[name]) headers[name] = request.headers[name];
      const answer = await fetch(`${upstream}/v1/messages`, { method: "POST", headers, body });
      response.writeHead(
        answer.status,
        Object.fromEntries(
          [...answer.headers].filter(([name]) => !DROPPED_RESPONSE_HEADERS.has(name)),
        ),
      );
      const seen = [];
      try {
        for await (const chunk of Readable.fromWeb(answer.body)) {
          seen.push(chunk);
          response.write(chunk);
        }
      } finally {
        const said = Buffer.concat(seen).toString("utf8");
        if (answer.ok) purse.charge(run, costOf(usageIn(said), price));
      }
      response.end();
    })().catch((error) => {
      if (!response.headersSent) refuse(response, 502, error.message);
      else response.destroy();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  return {
    url: (run) => `http://${host}:${server.address().port}/${run}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
