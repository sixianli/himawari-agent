import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "../../scripts/mail/cloudflare-mail.mjs");
const account = "0123456789abcdef0123456789abcdef";
const zone = "fedcba9876543210fedcba9876543210";
const cleanups = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()();
});

const NEEDED = [
  `/zones/${zone}/email/routing`,
  `/zones/${zone}/dns_records`,
  `/zones/${zone}/email/routing/rules/catch_all`,
  `/accounts/${account}/workers/scripts`,
];

async function run({
  subscriptions = [],
  refuse = [],
  tokenStatus = "active",
  lists = {},
  accountToken = false,
  mode = "check",
  scripts = [],
  mx = [],
  serverStatus = 401,
  routing = { enabled: false, status: "unconfigured" },
} = {}) {
  const seen = [];
  const sent = {};
  const state = { routing, rule: { enabled: false, actions: [{ type: "drop" }] } };
  const allowed = new Set(NEEDED);
  const server = createServer(async (request, response) => {
    const route = new URL(request.url, "http://x").pathname.replace("/client/v4", "");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (route === "/incoming") {
      response.writeHead(serverStatus);
      return response.end();
    }
    seen.push(`${request.method} ${route}`);
    const body = Buffer.concat(chunks);
    const reply = (status, result) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          success: status < 400,
          errors: status < 400 ? [] : [{ code: 10000 }],
          result,
        }),
      );
    };
    if (request.headers.authorization !== "Bearer mail-token") return reply(401, null);
    const verify = accountToken ? `/accounts/${account}/tokens/verify` : "/user/tokens/verify";
    if (route === verify) return reply(200, { id: "t", status: tokenStatus });
    if (refuse.includes(route)) return reply(403, null);
    if (route === `/accounts/${account}/subscriptions`) return reply(200, subscriptions);
    if (request.method === "GET" && allowed.has(route)) {
      if (route.endsWith("/scripts")) return reply(200, scripts);
      if (route.endsWith("/dns_records")) return reply(200, mx);
      if (route.endsWith("/routing")) return reply(200, state.routing);
      if (route.endsWith("/catch_all")) return reply(200, state.rule);
    }
    if (request.method === "PUT" && route.endsWith("/scripts/mail-worker")) {
      const form = await new Response(body, {
        headers: { "content-type": request.headers["content-type"] },
      }).formData();
      sent.metadata = JSON.parse(form.get("metadata"));
      sent.module = await form.get(sent.metadata.main_module).text();
      return reply(200, {});
    }
    if (request.method === "POST" && route.endsWith("/email/routing/dns")) {
      state.routing = { enabled: true, status: "ready" };
      return reply(200, state.routing);
    }
    if (request.method === "PUT" && route.endsWith("/catch_all")) {
      state.rule = JSON.parse(body.toString());
      return reply(200, state.rule);
    }
    return route in lists ? reply(200, lists[route]) : reply(403, null);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((done) => server.close(done)));
  const directory = mkdtempSync(path.join(os.tmpdir(), "himawari-mail-check-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const config = path.join(directory, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      accountId: account,
      zoneId: zone,
      domain: "example.test",
      worker: "mail-worker",
      incomingUrl: `http://127.0.0.1:${server.address().port}/incoming`,
      compatibilityDate: "2026-12-01",
    }),
  );
  const result = await new Promise((resolve) => {
    execFile(
      process.execPath,
      [script, mode, config],
      {
        env: {
          ...process.env,
          CLOUDFLARE_MAIL_TOKEN: "mail-token",
          CLOUDFLARE_API_BASE: `http://127.0.0.1:${server.address().port}/client/v4`,
        },
      },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, out: stdout + stderr }),
    );
  });
  return { ...result, seen, sent, state };
}

const paid = {
  id: "s1",
  state: "Paid",
  price: 5,
  currency: "USD",
  frequency: "monthly",
  rate_plan: { id: "workers_paid", public_name: "Workers Paid" },
};

describe("checking that Himawari's mail costs nothing on Cloudflare", () => {
  it.each([[false], [true]])(
    "[ADR-0382] passes when the token works and the account has no paid subscription",
    async (accountToken) => {
      const { code, out, seen } = await run({ accountToken });
      expect(out).toContain("MAIL_RESULT passed");
      expect(code).toBe(0);
      expect(seen.every((entry) => entry.startsWith("GET "))).toBe(true);
    },
  );

  it("[ADR-0382] REVERSE: stops when any subscription has a price", async () => {
    const { code, out } = await run({ subscriptions: [paid] });
    expect(out).toContain("MAIL_CHECK_SUBSCRIPTION workers_paid price=5 USD state=Paid");
    expect(out).toContain("MAIL_RESULT failed PAID_SUBSCRIPTION");
    expect(code).toBe(1);
  });

  it("[ADR-0382] REVERSE: a price that cannot be read is not taken for free", async () => {
    const { code, out } = await run({ subscriptions: [{ ...paid, price: undefined }] });
    expect(out).toContain("MAIL_RESULT failed PAID_SUBSCRIPTION");
    expect(code).toBe(1);
  });

  it("[ADR-0382] REVERSE: names the subscriptions it may not read instead of calling them free", async () => {
    const { code, out } = await run({ refuse: [`/accounts/${account}/subscriptions`] });
    expect(out).toContain("MAIL_RESULT failed SUBSCRIPTIONS_UNREADABLE");
    expect(code).toBe(1);
  });

  it("[ADR-0382] REVERSE: names the permission the token lacks", async () => {
    const { code, out } = await run({ refuse: [`/zones/${zone}/dns_records`] });
    expect(out).toContain("MAIL_CHECK_PERMISSION DNS refused 403");
    expect(out).toContain("MAIL_RESULT failed PERMISSION_MISSING");
    expect(code).toBe(1);
  });

  it("[ADR-0382] REVERSE: refuses a token that reaches more than the mailbox needs, after reading the subscriptions", async () => {
    const { code, out } = await run({
      lists: { [`/accounts/${account}/access/apps`]: [{ id: "a" }, { id: "b" }] },
      subscriptions: [paid],
    });
    expect(out).toContain("MAIL_CHECK_BEYOND Access items=2");
    expect(out).toContain("MAIL_CHECK_BEYOND Tunnels refused 403");
    expect(out).toContain("MAIL_CHECK_SUBSCRIPTION workers_paid price=5 USD state=Paid");
    expect(out).toContain("MAIL_RESULT failed PAID_SUBSCRIPTION; PERMISSION_TOO_WIDE Access");
    expect(code).toBe(1);
  });

  it("[ADR-0382] an allowed list with nothing in it is not a wide token: Cloudflare filters lists by what the token may read", async () => {
    const { code, out } = await run({
      lists: { [`/accounts/${account}/access/apps`]: [], [`/accounts/${account}/cfd_tunnel`]: [] },
    });
    expect(out).toContain("MAIL_CHECK_BEYOND Tunnels items=0");
    expect(out).toContain("MAIL_RESULT passed");
    expect(code).toBe(0);
  });

  it("[ADR-0382] REVERSE: an answer that is not a list is not taken for an empty one", async () => {
    const { code, out } = await run({ lists: { [`/accounts/${account}/members`]: null } });
    expect(out).toContain("MAIL_CHECK_BEYOND Members unreadable");
    expect(out).toContain("MAIL_RESULT failed PERMISSION_TOO_WIDE Members");
    expect(code).toBe(1);
  });

  it("[ADR-0382] REVERSE: refuses a token that is no longer active", async () => {
    const { code, out } = await run({ tokenStatus: "expired" });
    expect(out).toContain("MAIL_RESULT failed TOKEN_NOT_ACTIVE");
    expect(code).toBe(1);
  });
});

const writes = (seen) => seen.filter((entry) => !entry.startsWith("GET "));

describe("opening Himawari's mail on Cloudflare", () => {
  it("[ADR-0382] uploads the forwarder with a new token that only leaves as its hash", async () => {
    const { code, out, sent } = await run({ mode: "forwarder" });
    expect(code).toBe(0);
    const token = sent.metadata.bindings.find(({ name }) => name === "INCOMING_TOKEN");
    expect(token.type).toBe("secret_text");
    expect(token.text).toMatch(/^[0-9a-f]{64}$/u);
    expect(out).toContain(
      `MAIL_FORWARDER_TOKEN_SHA256 ${createHash("sha256").update(token.text).digest("hex")}`,
    );
    expect(out).not.toContain(token.text);
    expect(sent.module).toContain("async email(message, env)");
  });

  it("[ADR-0382] uploading again keeps the token the server already knows", async () => {
    const { code, out, sent } = await run({ mode: "forwarder", scripts: [{ id: "mail-worker" }] });
    expect(code).toBe(0);
    expect(sent.metadata.keep_bindings).toEqual(["secret_text"]);
    expect(sent.metadata.bindings.map(({ name }) => name)).toEqual(["INCOMING_URL"]);
    expect(out).not.toContain("SHA256");
  });

  it("[ADR-0382] opens by sending every address of the domain to the forwarder", async () => {
    const { code, out, state } = await run({ mode: "open" });
    expect(out).toContain("MAIL_ROUTING enabled=true status=ready catch_all=true to=worker");
    expect(code).toBe(0);
    expect(state.rule).toMatchObject({
      enabled: true,
      matchers: [{ type: "all" }],
      actions: [{ type: "worker", value: ["mail-worker"] }],
    });
  });

  it.each([
    ["the account pays for anything", { subscriptions: [paid] }, "PAID_SUBSCRIPTION"],
    ["the server does not take mail yet", { serverStatus: 404 }, "SERVER_NOT_READY 404"],
    [
      "another mail service already receives for the domain",
      { mx: [{ content: "mx.other.example" }] },
      "OTHER_MAIL_SERVER mx.other.example",
    ],
  ])("[ADR-0382] REVERSE: changes nothing when %s", async (_, options, reason) => {
    const { code, out, seen } = await run({ mode: "open", ...options });
    expect(out).toContain(`MAIL_RESULT failed ${reason}`);
    expect(code).toBe(1);
    expect(writes(seen)).toEqual([]);
  });

  it("[ADR-0382] closing stops new mail even when the account is no longer free", async () => {
    const { code, state } = await run({ mode: "close", subscriptions: [paid] });
    expect(code).toBe(0);
    expect(state.rule).toMatchObject({ enabled: false, actions: [{ type: "drop" }] });
  });
});
