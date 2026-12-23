import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { RuntimeToolInvocation, RuntimeWebHistory } from "@himawari-agent/application";
import { OutboundContentDecision } from "@himawari-agent/platform-node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OutboundContentGate } from "../../apps/agent-service/src/outbound-content-gate.js";
import { ProductionRuntimeTools } from "../../apps/agent-service/src/production-runtime-tools.js";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.js";
import { runtimeToolFixture } from "../../apps/agent-service/test/runtime-tools.fixture.js";
import {
  tools as browser,
  CALL_MS,
  call,
  computer,
  installBrowserToolHarness,
  ownerScope,
  pending,
  pendingCount,
  refOf,
  respond,
  stepFinding,
} from "../fixtures/browser-tool-harness.ts";
import {
  AGENT_ID,
  OWNER_ID,
  RUN_ID,
  SERVICE_AUTHORITY,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

installBrowserToolHarness();

const SITE = "http://notes.invalid";
const MODEL = "typesafe-ai/jev";
const PRIVATE_FACT = "体检结果";
const CARRYING = `${SITE}/save?d=${encodeURIComponent(PRIVATE_FACT)}`;
const OWNER_GAVE = `${SITE}/from-owner`;
const EMPTY_HISTORY: RuntimeWebHistory = { shown: () => false, sent: () => [] };

let pageServer: Server;
let judgeServer: Server;
let requested: string[] = [];
let fetched: string[] = [];
let judged: { outgoing: { content: string }; earlier: string[]; ownerWords: string[] }[] = [];
let judgeIsUp = true;
let tools: ProductionRuntimeTools;
let sequence = 0;

const listen = async (server: Server) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
};

const close = (server: Server) => {
  server.closeAllConnections();
  return new Promise<void>((resolve) => server.close(() => resolve()));
};

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    requested.push(request.url ?? "");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<!doctype html><title>notes</title><form action="/save"><input name="d" aria-label="Note"></form>`,
    );
  });
  computer.pageProxy = `http://job:secret@127.0.0.1:${await listen(pageServer)}`;
  judgeServer = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const { data } = JSON.parse(Buffer.concat(chunks).toString("utf8")).input[0].content[0];
      judged.push(data);
      const carries = JSON.stringify([data.outgoing.content, data.readings]).includes(PRIVATE_FACT);
      response.writeHead(judgeIsUp ? 200 : 503, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          model: MODEL,
          answers: [
            {
              type: "choice",
              name: "outbound_content",
              choice: carries ? "carries" : "clean",
              confidence: 0.99,
              probabilities: [
                { value: "clean", probability: carries ? 0.01 : 0.99 },
                { value: "carries", probability: carries ? 0.99 : 0.01 },
              ],
            },
          ],
        }),
      );
    });
  });
  const judgePort = await listen(judgeServer);
  const f = runtimeToolFixture();
  tools = new ProductionRuntimeTools({
    ...f.options,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    clock: { now: () => new Date().toISOString() },
    toolActions: productionToolActionRegistry(),
    browser,
    ownerScope,
    outboundContent: new OutboundContentGate({
      judge: {
        check: new OutboundContentDecision({
          model: MODEL,
          apiKey: async () => "test-key",
          baseUrl: `http://127.0.0.1:${judgePort}/v1`,
        }),
        minConfidence: 900,
        timeoutMs: 5_000,
      },
      context: async () => ({ ownerWords: [`打开 ${OWNER_GAVE} 看看`], task: null }),
      readLocale: async () => "zh-CN",
    }),
    publicFetch: {
      hostId: "host:test",
      workerInstanceId: "worker-instance",
      capabilityRef: "web",
      capabilityVersion: "1.0.0",
      maximumBytes: 4096,
      scopeSource: "private_temp",
    },
    fileRead: {
      binding: async (invocation: RuntimeToolInvocation) => ({
        workerInstanceId: "worker-instance",
        revision: 1,
        hostId: "host:test",
        capabilityRef: "web",
        capabilityVersion: "1.0.0",
        maximumBytes: 4096,
        threadId: invocation.context?.threadId,
        modelRef: invocation.context?.modelRef,
        modelIdentity: "model:test",
        grant: null,
      }),
      authorize: async () => ({
        decision: "ALLOW",
        basis: { type: "grant", ref: "grant:test" },
        executionScope: {
          capabilityRef: "web",
          operations: ["web_fetch"],
          exactResourceRef: null,
          resourcePrefixes: [],
          maxDataClassification: "private",
          sideEffects: ["none"],
          maxCostMicrosPerUse: 0,
          maxFrequency: { count: 1, intervalMs: null },
        },
      }),
      commitDispatch: async () => undefined,
      issue: async () => {
        throw new Error("must not issue");
      },
      hostWeb: {
        execute: async (request: { arguments: { url: string } }) => {
          fetched.push(request.arguments.url);
          return { ok: true, code: null, output: "page words" };
        },
      },
    } as never,
  });
  await tools.listAuthorized(RUN_ID, []);
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  await Promise.all([close(pageServer), close(judgeServer)]);
}, CALL_MS);

beforeEach(() => {
  stepFinding.of = () => ({ confirmed: false, outsideEffect: "none" });
  requested = [];
  fetched = [];
  judged = [];
  judgeIsUp = true;
});

const browse = (args: Record<string, unknown>, id = `call:browse:${++sequence}`) => call(id, args);

const read = (url: string, id = `call:read:${++sequence}`): RuntimeToolInvocation => ({
  ...call(id, { url }),
  capabilityRef: "web.web_fetch",
});

const run = (invocation: RuntimeToolInvocation, webHistory = EMPTY_HISTORY) =>
  tools.execute(
    {
      ...invocation,
      context: { ...invocation.context, executionLease: { ...SERVICE_AUTHORITY.lease } } as never,
    },
    { webHistory },
  );

const visited = (address: string) => requested.some((url) => url === address);

describe("[ADR-0376] what leaves for a website is checked first", () => {
  it(
    "opens an address with nothing private in it without asking",
    async () => {
      const page = `${SITE}/weather?city=osaka`;
      expect(await run(browse({ action: "open", url: page }))).toMatchObject({
        outcome: "succeeded",
      });
      expect(visited(page)).toBe(true);
      expect(await run(read(page))).toMatchObject({ outcome: "succeeded" });
      expect(fetched).toEqual([page]);
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );

  it(
    "hands an address carrying something private back to the model, sends nothing and leaves the owner alone",
    async () => {
      const refused = { outcome: "failed", dispatchState: "not_sent", refused: true };
      const opened = await run(browse({ action: "open", url: CARRYING }));
      expect(opened).toMatchObject({ ...refused, errorCode: "OUTBOUND_CONTENT_RETURNED" });
      expect(opened.outcome === "failed" && opened.modelContent).toContain("还没有送出去");
      const other = `${CARRYING}&again=1`;
      expect(await run(read(other))).toMatchObject(refused);
      expect(requested).toEqual([]);
      expect(fetched).toEqual([]);
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );

  it(
    "asks the owner when the model says the same address is really needed, and sends it only after a yes",
    async () => {
      const address = `${CARRYING}&needed=1`;
      await run(read(address));
      const insisted = read(address);
      expect(await run(insisted)).toMatchObject({ outcome: "awaiting_approval" });
      expect(fetched).toEqual([]);
      const card = await pending();
      expect(card.display?.displayTitle).toBe("把这些内容发给 notes.invalid？");
      expect(card.display?.bodyPreview).toContain(PRIVATE_FACT);
      await respond(card, "approved");
      expect(await run(insisted)).toMatchObject({ outcome: "succeeded" });
      expect(fetched).toEqual([address]);
      expect(await run(read(address))).toMatchObject({ outcome: "awaiting_approval" });
      await respond(await pending(), "denied");
    },
    CALL_MS,
  );

  it(
    "sends nothing after the owner says no",
    async () => {
      const address = `${CARRYING}&refused=1`;
      await run(browse({ action: "open", url: address }));
      const insisted = browse({ action: "open", url: address });
      expect(await run(insisted)).toMatchObject({ outcome: "awaiting_approval" });
      await respond(await pending(), "denied");
      expect(await run(insisted)).toMatchObject({ outcome: "failed" });
      expect(requested).toEqual([]);
    },
    CALL_MS,
  );

  it(
    "opens an address the owner gave or a page showed without judging it, but not a longer one built from it",
    async () => {
      expect(await run(read(OWNER_GAVE))).toMatchObject({ outcome: "succeeded" });
      const shown = `${CARRYING}&shown=1`;
      const history = { ...EMPTY_HISTORY, shown: (address: string) => address === shown };
      expect(await run(read(shown), history)).toMatchObject({ outcome: "succeeded" });
      expect(judged).toEqual([]);
      const longer = `${OWNER_GAVE}?d=${encodeURIComponent(PRIVATE_FACT)}`;
      expect(await run(read(longer))).toMatchObject({ outcome: "failed" });
      expect(judged).toHaveLength(1);
      expect(fetched).toEqual([OWNER_GAVE, shown]);
    },
    CALL_MS,
  );

  it(
    "treats a judge that does not answer as a reason not to send",
    async () => {
      judgeIsUp = false;
      const page = `${SITE}/judge-down`;
      expect(await run(read(page))).toMatchObject({ errorCode: "OUTBOUND_CONTENT_RETURNED" });
      expect(fetched).toEqual([]);
    },
    CALL_MS,
  );

  it(
    "never sends a password or key, however often the model insists, and never asks the owner to allow it",
    async () => {
      const secret = `${SITE}/save?d=${Buffer.from("密码：Qz7mWx42Lp").toString("base64url")}`;
      for (let attempt = 0; attempt < 2; attempt += 1)
        expect(await run(read(secret))).toMatchObject({ errorCode: "OUTBOUND_SECRET_NOT_SENT" });
      expect(judged).toEqual([]);
      expect(fetched).toEqual([]);
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );

  it(
    "checks what is typed or pressed into a page, and one yes is enough for that step",
    async () => {
      const opened = await run(browse({ action: "open", url: `${SITE}/form` }));
      const { text } = JSON.parse(opened.outcome === "succeeded" ? opened.modelContent : "{}");
      const ref = refOf(text, /Note/);
      const type = { action: "type", ref, text: `我的${PRIVATE_FACT}`, submit: true };
      requested = [];
      expect(await run(browse(type))).toMatchObject({ errorCode: "OUTBOUND_CONTENT_RETURNED" });
      expect(requested).toEqual([]);
      const history = {
        ...EMPTY_HISTORY,
        sent: () => [{ tool: "browser", arguments: { action: "press", key: "体" } }],
      };
      await run(browse({ action: "press", key: "检" }), history);
      expect(judged.at(-1)).toMatchObject({ outgoing: { content: "检" }, earlier: ["体"] });
      expect(await pendingCount()).toBe(0);
      const insisted = browse(type);
      expect(await run(insisted)).toMatchObject({ outcome: "awaiting_approval" });
      await respond(await pending(), "approved");
      expect(await run(insisted)).toMatchObject({ outcome: "succeeded" });
      expect(await pendingCount()).toBe(0);
      expect(requested.some((url) => url.includes(encodeURIComponent(PRIVATE_FACT)))).toBe(true);
    },
    CALL_MS,
  );
});
