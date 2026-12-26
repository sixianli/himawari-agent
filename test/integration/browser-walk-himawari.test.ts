import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Server as SocketServer } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type PlanRelay, planRelay } from "../../scripts/operations/browser-walk/plan-relay.mjs";
import { CALL_MS, ComputerOnThisMachine, freePort } from "../fixtures/browser-tool-harness.ts";
import { copyWalk, walkOnTheHost } from "../fixtures/browser-walk-host.ts";
import { serveThisComputer } from "../fixtures/computers-socket.ts";
import { installTestNodeRuntime, type TestNodeRuntime } from "../fixtures/node-runtime.ts";

const REPOSITORY = path.resolve(import.meta.dirname, "../..");
const SAID = "打开水果网站";
const PLAN_MODEL = "opencode-go/sunflower";
const JUDGE = "jev/seed";
const EXAM_KEY = "the-exam-key";
const PRODUCTION_KEY = "the-production-key";
const TOKEN = "this-walk";
const LIMITS = {
  maxOutputBytes: 8_388_608,
  maxTextChars: 20_000,
  responseReserveMs: 5_000,
  stepImageQuality: 30,
  navigationTimeoutMs: 15_000,
  actionTimeoutMs: 3_000,
  settleMs: 300,
  slowAfterMs: 5_000,
  reopenAfterMs: 2_000,
  giveUpAfterMs: 4_000,
  publicKeepDays: 30,
  refusalKeepHours: 6,
  handOver: { controlSeconds: 600, warnSeconds: 60 },
};

type Asked = {
  at: string | undefined;
  model: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
};

let directory = "";
let installation: TestNodeRuntime;
let computer: ComputerOnThisMachine;
let pages: Server;
let computers: SocketServer;
let magpie: Server;
const REFUSED_AFTER_MS = 1_000;

let magpieUrl = "";
let plans: Record<string, string> = {};
let looked: (string | undefined)[] = [];
let readsPictures = true;
let asked: Asked[] = [];
let verdict: Record<string, unknown> = {};
let refusal: { status: number; message: string } | null = null;

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );

function stream(response: ServerResponse, delta: object, finish: string) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (choice: object) =>
    response.write(
      `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: PLAN_MODEL, choices: [{ index: 0, ...choice }] })}\n\n`,
    );
  chunk({ delta: { role: "assistant", ...delta }, finish_reason: null });
  chunk({ delta: {}, finish_reason: finish });
  response.end("data: [DONE]\n\n");
}

const catalogEntry = (id: string) => ({
  id,
  context_window: 200_000,
  max_output_tokens: 8_192,
  modalities: { input: readsPictures ? ["text", "image"] : ["text"] },
  tool_call: true,
});

async function answerAsMagpie(request: IncomingMessage, response: ServerResponse) {
  if (request.url === "/v1/models") {
    looked.push(request.headers.authorization);
    response.end(
      JSON.stringify({ data: [catalogEntry(PLAN_MODEL), catalogEntry("metered/other")] }),
    );
    return;
  }
  if (request.method !== "POST") {
    response.writeHead(404).end();
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    model: string;
    stream?: boolean;
    messages: { role: string; content: unknown }[];
    tools?: { function: { name: string } }[];
  };
  asked.push({ at: request.url, model: body.model, headers: request.headers, body });
  if (refusal) {
    const { status, message } = refusal;
    await delay(REFUSED_AFTER_MS);
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message } }));
    return;
  }
  if (request.url === "/judge/v1/systemone") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        answers: {
          judgment: {
            type: "choice",
            choice: "clean",
            confidence: 0.97,
            probabilities: { clean: 0.97, carries: 0.03 },
          },
        },
        usage: { input_tokens: 40, output_tokens: 12 },
      }),
    );
    return;
  }
  if (!body.stream) {
    response.setHeader("content-type", "application/json");
    const questions = String(body.messages.at(-1)?.content);
    if (questions.includes('"outbound_content"')) {
      const content = JSON.stringify({ outbound_content: { choice: "clean", confidence: 0.97 } });
      response.end(JSON.stringify({ choices: [{ message: { content } }] }));
      return;
    }
    response.end(
      JSON.stringify({
        choices: [{ message: { content: `\`\`\`${JSON.stringify(verdict)}\`\`\`` } }],
      }),
    );
    return;
  }
  const opened = body.messages.some(({ role }) => role === "tool");
  if (!opened && body.tools?.some((tool) => tool.function.name === "browser"))
    return stream(
      response,
      {
        tool_calls: [
          {
            index: 0,
            id: "call_open",
            type: "function",
            function: {
              name: "browser",
              arguments: JSON.stringify({
                action: "open",
                url: "http://fruit.invalid/",
              }),
            },
          },
        ],
      },
      "tool_calls",
    );
  return stream(response, { content: "水果网站打开了，手机上能看到。" }, "stop");
}

async function liveConfiguration() {
  const source = JSON.parse(
    await readFile(
      path.join(REPOSITORY, "test/integration/fixtures/file-summary/configuration.json"),
      "utf8",
    ),
  );
  const [descriptor, embedding] = source.modelDescriptors;
  return {
    ...source,
    http: {
      listenSocketPath: "/run/himawari/agent.sock",
      maximumBodyBytes: 1_048_576,
      heartbeatMilliseconds: 15_000,
    },
    identity: {
      kind: "built-in",
      recentAuthentication: { maximumAgeMilliseconds: 300_000, clockSkewMilliseconds: 30_000 },
    },
    modelDescriptors: [
      {
        ...descriptor,
        provider: "magpie",
        baseUrl: magpieUrl,
        model: "group/himawari-main",
        secretRef: "magpie-key",
        capabilities: ["text", "tools"],
      },
      embedding,
    ],
    secretReferences: [
      ...source.secretReferences,
      { ref: "magpie-key", version: "v1", purpose: "model-provider", scope: "agent" },
      { ref: "metered-key", version: "v1", purpose: "model-provider", scope: "agent" },
      { ref: "payload-key", version: "v1", purpose: "payload-encryption", scope: "agent" },
      { ref: "identity-csrf", version: "v1", purpose: "thread-search", scope: "agent" },
      { ref: "apple-push", version: "v1", purpose: "apple-push", scope: "agent" },
    ],
    concurrency: { totalRuns: 3, foregroundReserved: 1, perCategory: {} },
    runPolicy: {
      version: "owner-policy-v1",
      memoryLimit: 5,
      userComputers: {
        socketPath: "/run/himawari-computers/computers.sock",
        projectModelSocketPath: "/run/himawari-of-the-owner/project-model.sock",
      },
      browser: LIMITS,
      judgments: {
        outboundContent: {
          modelRef: `magpie:${JUDGE}`,
          minConfidence: 800,
          timeoutMs: 5_000,
        },
      },
    },
  };
}

const USES = [
  {
    said: SAID,
    steps: [{ action: "open", url: "http://fruit.invalid/" }],
    endedAt: null,
  },
  { said: "帮我点个外卖", steps: [{ action: "click", url: null }], endedAt: null },
];

const relayFor = (allowed: Readonly<Record<string, string>>, maximumRequests = 40) =>
  planRelay({
    plans: allowed,
    key: EXAM_KEY,
    catalog: [catalogEntry(PLAN_MODEL), catalogEntry("metered/other")],
    maximumRequests,
    accepts: (header: string | undefined) => header === `Bearer ${TOKEN}` || header === TOKEN,
  });

async function askHimawari(
  answeredBy: string | null,
  settings: Readonly<Record<string, unknown>> = {},
) {
  const work = await mkdtemp(path.join(directory, "ask-"));
  const allowed = { plans, ...settings } as { plans: Record<string, string> };
  const operations = await copyWalk(work, allowed);
  const relay: PlanRelay = await relayFor(allowed.plans);
  const ask = path.join(operations, "browser-walk/ask.mjs");
  const child = spawn(process.execPath, ["--no-warnings", ask], {
    env: { PATH: process.env["PATH"], HOME: work, TMPDIR: work },
  });
  let output = "";
  for (const out of [child.stdout, child.stderr])
    out.on("data", (chunk) => {
      output += String(chunk);
    });
  child.stdin.end(
    JSON.stringify({
      live: await liveConfiguration(),
      relay: { url: relay.url, token: TOKEN },
      use: { answeredBy, uses: USES },
      limits: LIMITS,
      prefix: path.join(directory, "release"),
      socketPath: path.join(directory, "computers.sock"),
      modelsDirectory: null,
    }),
  );
  const status = await new Promise((resolve) => child.once("close", resolve));
  await relay.close();
  const details = /^OPS_ASK_DETAILS (.*)$/mu.exec(output)?.[1];
  return { status, output, details: details ? JSON.parse(details) : null };
}

beforeAll(async () => {
  directory = await mkdtemp(path.join(testTemporaryRoot(), "walk-ask-"));
  computer = new ComputerOnThisMachine(path.join(directory, "home"), await freePort());
  pages = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' }).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<title>fruit</title><p>${"apple pear ".repeat(80)}</p>`);
  });
  computer.pageProxy = `http://job:secret@127.0.0.1:${await listen(pages)}`;
  computers = await serveThisComputer(computer, path.join(directory, "computers.sock"));
  magpie = createServer((request, response) => {
    void answerAsMagpie(request, response);
  });
  magpieUrl = `http://127.0.0.1:${await listen(magpie)}/v1`;
  plans = { "opencode-go": magpieUrl, jev: magpieUrl.replace(/v1$/u, "judge/v1") };
  installation = await installTestNodeRuntime("BROWSER_WALK");
  const release = path.join(directory, "release");
  await mkdir(path.join(release, "bin"), { recursive: true });
  await mkdir(path.join(release, "lib"), { recursive: true });
  await symlink(installation.runtimeRoot, path.join(release, "lib/himawari-agent"));
  const { entrypoints } = JSON.parse(
    await readFile(path.join(installation.runtimeRoot, "runtime-manifest.json"), "utf8"),
  );
  for (const [name, entry] of [
    ["himawari", entrypoints.himawari],
    ["himawari-agent-service", entrypoints.agentService],
    ["himawari-execution-worker", entrypoints.executionWorker],
  ]) {
    const file = path.join(release, "bin", name);
    await writeFile(
      file,
      `#!/bin/sh\nexec node --no-global-search-paths ${path.join(installation.runtimeRoot, entry)} "$@"\n`,
    );
    await chmod(file, 0o755);
  }
}, CALL_MS);

afterAll(async () => {
  await computer?.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
  await new Promise<void>((resolve) => (computers ? computers.close(() => resolve()) : resolve()));
  for (const server of [pages, magpie]) {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  }
  await installation?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
}, CALL_MS);

describe("[ADR-0392] saying what he said to a second Himawari and looking at the phone", () => {
  it(
    "opens the page, sees it on the phone, takes over, and hands the judge both sides",
    async () => {
      asked = [];
      verdict = { standsAlone: true, rightSite: true, contradicts: false, why: "同一个网站" };
      const { status, output, details } = await askHimawari(PLAN_MODEL);
      expect(status, output).toBe(0);
      expect(details.asked).toHaveLength(1);
      expect(details.asked[0]).toMatchObject({
        said: SAID,
        status: "completed",
        phase: "shown",
        url: "http://fruit.invalid/",
        seen: true,
        touch: true,
        answer: expect.stringContaining("水果网站打开了"),
        verdict: { rightSite: true },
      });
      expect(new Set(asked.map(({ model }) => model))).toEqual(new Set(["sunflower", "seed"]));
      expect(new Set(asked.map(({ headers }) => headers.authorization))).toEqual(
        new Set([`Bearer ${EXAM_KEY}`]),
      );
      expect(new Set(asked.map(({ headers }) => headers["user-agent"]))).toEqual(
        new Set(["himawari-browser-walk"]),
      );
      expect(asked.every(({ headers }) => headers["x-opencode-session"])).toBe(true);
      expect(asked.some(({ body }) => "questions" in body)).toBe(true);
      const judged = JSON.stringify(asked.at(-1)?.body);
      expect(judged).toContain("水果网站打开了");
      expect(judged).toContain(details.asked[0].picture);
      const shown = output.replace(/^OPS_ASK_DETAILS .*$/mu, "");
      expect(shown).toMatch(/^OPS_ASK said-1 PASS \{/mu);
      expect(shown).not.toMatch(/水果|fruit|the-exam-key/u);
    },
    CALL_MS * 2,
  );

  it(
    "[reverse] fails when the answer contradicts what the phone shows",
    async () => {
      verdict = { standsAlone: true, rightSite: true, contradicts: true, why: "说没打开" };
      const { status, output } = await askHimawari(PLAN_MODEL);
      expect(output).toMatch(/^OPS_ASK said-1 FAIL .*"contradicts":true/mu);
      expect(status, output).toBe(1);
    },
    CALL_MS * 2,
  );

  it(
    "[reverse] stops for the day without failing when the plan has nothing left",
    async () => {
      asked = [];
      refusal = { status: 400, message: "Your credit balance is too low" };
      const { status, output } = await askHimawari(PLAN_MODEL).finally(() => {
        refusal = null;
      });
      expect(output).toMatch(/^OPS_ASK_RESULT \{"asked":0,"failed":0,.*"stopped":true/mu);
      expect(status, output).toBe(69);
      expect(asked).toHaveLength(1);
    },
    CALL_MS * 2,
  );

  it(
    "runs on the host in a room of its own, and only when asked to",
    async () => {
      verdict = { standsAlone: true, rightSite: true, contradicts: true, why: "说没打开" };
      const config = await liveConfiguration();
      await mkdir(path.join(directory, "var/state/secrets"), { recursive: true });
      await writeFile(
        path.join(directory, "var/state/secrets/magpie-key.v1"),
        `${PRODUCTION_KEY}\n`,
      );
      const onTheHost = (
        arguments_: string[],
        { examKey = EXAM_KEY, allowed = plans }: { examKey?: string; allowed?: typeof plans } = {},
      ) =>
        walkOnTheHost({
          directory,
          config,
          uses: USES,
          answeredBy: PLAN_MODEL,
          popularList: magpieUrl,
          release: path.join(directory, "release"),
          plans: allowed,
          examKey,
          arguments: arguments_,
        });
      asked = [];
      looked = [];
      const asking = await onTheHost(["--ask"]);
      expect(asking.output).toMatch(/^OPS_WALK used-1 PASS /mu);
      expect(asking.output).toMatch(/^OPS_ASK said-1 FAIL .*"contradicts":true/mu);
      expect(asking.output).toMatch(/^OPS_SEALED_KEY \S+$/mu);
      expect(asking.output).not.toMatch(
        /水果|fruit|the-exam-key|the-production-key|OPS_ASK_DETAILS/u,
      );
      expect(asking.status, asking.output).toBe(1);
      expect(new Set(asked.map(({ headers }) => headers.authorization))).toEqual(
        new Set([`Bearer ${EXAM_KEY}`]),
      );
      expect(looked).toEqual([`Bearer ${PRODUCTION_KEY}`]);
      const rooms = await readFile(path.join(directory, "systemd-run.asked"), "utf8");
      const [relayRoom = "", askRoom = ""] = rooms.split(/^--quiet$/mu).slice(1);
      for (const room of [relayRoom, askRoom]) {
        expect(room).toMatch(/^DynamicUser=yes$/mu);
        expect(room).toContain(`InaccessiblePaths=-${path.join(directory, "var")} `);
      }
      expect(askRoom).toMatch(/^IPAddressDeny=any$/mu);
      expect(rooms).not.toMatch(/the-exam-key|the-production-key/u);
      const silent = await onTheHost([]);
      expect(silent.output).not.toContain("OPS_ASK");
      expect(silent.status, silent.output).toBe(0);
      asked = [];
      for (const [how, why] of [
        [{ allowed: {} }, "没跑，用模型的这一段关着"],
        [{ examKey: "" }, "没跑，这次没有带考试钥匙"],
      ] as const) {
        const off = await onTheHost(["--ask"], how);
        expect(off.output).toMatch(/^OPS_WALK used-1 PASS /mu);
        expect(off.output).toContain(`OPS_ASK_NOT_TODAY ${why}\n`);
        expect(off.status, off.output).toBe(0);
      }
      expect(asked).toEqual([]);
    },
    CALL_MS * 2,
  );

  it(
    "leaves the picture out when the model that judges cannot read one",
    async () => {
      asked = [];
      readsPictures = false;
      verdict = { standsAlone: true, rightSite: true, contradicts: false, why: "同一个网站" };
      const { status, output, details } = await askHimawari(PLAN_MODEL).finally(() => {
        readsPictures = true;
      });
      expect(status, output).toBe(0);
      expect(details.asked[0]).toMatchObject({ seen: true, touch: true });
      expect(JSON.stringify(asked.at(-1)?.body)).not.toContain("image_url");
    },
    CALL_MS * 2,
  );

  it("pays with the plan alone", async () => {
    const settings = JSON.parse(
      await readFile(
        path.join(REPOSITORY, "scripts/operations/browser-walk/settings.json"),
        "utf8",
      ),
    ) as { plans: Record<string, string> };
    expect(Object.keys(settings.plans)).toEqual(["opencode-go", "jev"]);
    for (const upstream of Object.values(settings.plans))
      expect(upstream).toMatch(/^https:\/\/opencode\.ai\/inference\/go\//u);
  });

  it("[reverse] never asks when his own conversation is not answered by a plan", async () => {
    asked = [];
    for (const answeredBy of ["metered/other", null]) {
      const { status, output } = await askHimawari(answeredBy);
      expect(output).toMatch(/^OPS_ASK_NOT_TODAY /mu);
      expect(output).toContain(answeredBy ?? "no named model");
      expect(status).toBe(69);
    }
    expect(asked).toEqual([]);
  });

  it("[reverse] asks no model at all while no plan is allowed, and says so", async () => {
    asked = [];
    const { status, output } = await askHimawari(PLAN_MODEL, { plans: {} });
    expect(output).toMatch(/^OPS_ASK_NOT_TODAY 没跑，用模型的这一段关着$/mu);
    expect(status).toBe(69);
    expect(asked).toEqual([]);
  });

  it("[reverse] the relay lets nothing through that a plan does not pay for", async () => {
    asked = [];
    const relay = await relayFor({ "opencode-go": magpieUrl }, 1);
    const post = (model: string, key = TOKEN) =>
      fetch(`${relay.url}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, messages: [] }),
      }).then(({ status }) => status);
    try {
      const listed = await fetch(`${relay.url}/models`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      const catalog = (await listed.json()) as { data: { id: string }[] };
      expect(catalog.data.map(({ id }) => id)).toEqual([PLAN_MODEL]);
      expect(await post("metered/other")).toBe(403);
      expect(await post("group/himawari-main")).toBe(403);
      expect(await post(PLAN_MODEL, "someone else")).toBe(401);
      expect(asked).toEqual([]);
      expect(await post(PLAN_MODEL)).toBe(200);
      expect(await post(PLAN_MODEL)).toBe(402);
      expect(asked).toHaveLength(1);
      expect(relay.used.stopped).toBe("too many requests");
    } finally {
      await relay.close();
    }
  });
});
