import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { RunEndingChoice } from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { productionRunEndings } from "../../apps/agent-service/src/production-run-ending.ts";
import { runProductionTurn } from "../fixtures/production-run-harness.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const MODEL = "typesafe-ai/jev";
const ENDINGS: readonly RunEndingChoice[] = [
  "delivered",
  "needs_user",
  "waiting",
  "cannot",
  "stopped_short",
  "asked_back",
  "promised_later",
];

async function judge(verdicts: readonly (RunEndingChoice | number)[]) {
  const asked: { reply: string; ask: string[]; steps: unknown[] }[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      asked.push(body.input[0].content[0].data);
      const verdict = verdicts[asked.length - 1];
      if (verdict === undefined || typeof verdict === "number") {
        response.writeHead(verdict ?? 500).end("{}");
        return;
      }
      const shares = Object.fromEntries(ENDINGS.map((name) => [name, name === verdict ? 1 : 0]));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          model: MODEL,
          answers: [
            {
              type: "choice",
              name: "ending",
              choice: verdict,
              confidence: 1,
              probabilities: shares,
            },
            {
              type: "choice",
              name: "proof",
              choice: "fine",
              confidence: 1,
              probabilities: { untested: 0, fine: 1 },
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  return { asked, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

const look = (id: string, city: string) => ({
  name: "weather",
  id,
  arguments: { city },
});

async function turn(
  replies: NonNullable<Parameters<typeof runProductionTurn>[0]["replies"]>,
  verdicts: readonly (RunEndingChoice | number)[],
) {
  const { asked, baseUrl } = await judge(verdicts);
  const failures: unknown[] = [];
  const ran = await runProductionTurn(
    {
      prompt: "帮我查一下东京的天气。",
      answer: "",
      toolBatches: [],
      replies,
      execute: (invocation) =>
        (invocation.arguments as { city?: string }).city === "Tokyo"
          ? {
              outcome: "failed" as const,
              resultRef: null,
              errorCode: "WEATHER_CITY_UNKNOWN",
              externalActionId: null,
              modelContent: "没查到",
            }
          : {
              outcome: "succeeded" as const,
              resultRef: null,
              errorCode: null,
              externalActionId: null,
              modelContent: "晴",
            },
      observe: true,
      endings: ({ ownerId, agentId, repository, protector, now }) =>
        productionRunEndings({
          configuration: {
            ownerId,
            agentId,
            secretReferences: [
              { ref: "judge-key", version: "v1", purpose: "judge", scope: "agent" },
            ],
            runPolicy: {
              version: "1",
              memoryLimit: 5,
              ownerIntentCheck: {
                enabled: true,
                minConfidence: 900,
                timeoutMs: 5_000,
                model: MODEL,
                secretRef: "judge-key",
                baseUrl,
              },
            },
          } as never,
          secretSource: { productionSuitable: true, resolve: async () => "key" } as never,
          threads: repository.threadRepository(),
          runs: repository.threadRepository(),
          payloads: repository.payloadStore(ownerId, agentId),
          protector,
          source: repository.runExecutionSource(ownerId, agentId),
          inboxRuns: { get: () => undefined },
          subthreads: {
            taskOf: async () => undefined,
            tasksReportedIn: async () => [],
            waitingFor: async () => [],
          },
          account: async () => ({ steps: [] }),
          reminders: async () => [],
          commands: () => [],
          store: repository.runObservations(),
          now,
          onFailure: (error) => failures.push(error),
        }),
    },
    cleanups,
  );
  const { ownerId, agentId, threadId, repository, protector } = ran;
  const messages = await repository
    .threadRepository()
    .listMessages(ownerId, agentId, threadId, 0, 20);
  const answers: string[] = [];
  for (const message of messages.filter(({ role }) => role === "agent")) {
    const payload = await repository.payloadStore(ownerId, agentId).get(message.contentRef);
    if (payload)
      answers.push(
        new TextDecoder().decode(await protector.unprotect({ ownerId, agentId, payload })),
      );
  }
  const read = openQualifiedDatabase(ran.databasePath);
  try {
    return {
      ...ran,
      asked,
      failures,
      answers,
      endings: read
        .prepare(
          `SELECT ending, went_on AS wentOn, first_gap AS firstGap, steps_succeeded AS succeeded,
                  steps_failed AS failed, unchecked_reason AS reason
           FROM run_ending_observations`,
        )
        .all(),
    };
  } finally {
    read.close();
  }
}

describe("[ADR-0400] a run does not stop while there is another way to try", () => {
  it("tries another way in the same answer, and records that it stopped short first and then got it done", async () => {
    const ran = await turn(
      [
        { tools: [look("call-tokyo", "Tokyo")] },
        { text: "没查到，你自己去天气网站看看吧。" },
        { text: "我换新宿的观测站查。", tools: [look("call-shinjuku", "Shinjuku")] },
        { text: "东京今天晴。" },
      ],
      ["stopped_short", "delivered"],
    );
    expect(ran.failure).not.toHaveBeenCalled();
    expect(ran.failures).toEqual([]);
    expect(ran.status).toBe("completed");
    expect(ran.answers).toEqual([
      "没查到，你自己去天气网站看看吧。\n\n我换新宿的观测站查。\n\n东京今天晴。",
    ]);
    expect(ran.asked).toMatchObject([
      {
        ask: ["帮我查一下东京的天气。"],
        reply: "没查到，你自己去天气网站看看吧。",
        steps: [{ tool: "weather", outcome: "failed" }],
      },
      {
        steps: [
          { tool: "weather", outcome: "failed" },
          { tool: "weather", outcome: "succeeded" },
        ],
      },
    ]);
    expect(ran.endings).toEqual([
      {
        ending: "done",
        wentOn: 1,
        firstGap: "untried",
        succeeded: 1,
        failed: 1,
        reason: null,
      },
    ]);
  });

  it("REVERSE: a chat stops after one model request, with nothing added", async () => {
    const ran = await turn([{ text: "不客气。" }], ["delivered"]);
    expect(ran.answers).toEqual(["不客气。"]);
    expect(ran.modelRequests).toHaveLength(1);
    expect(ran.endings).toMatchObject([{ ending: "chat", wentOn: 0, firstGap: null }]);
  });

  it("REVERSE: when nothing new comes of it, the owner sees only the first answer", async () => {
    const ran = await turn(
      [{ tools: [look("call-tokyo", "Tokyo")] }, { text: "没查到。" }, { text: "没有要补的" }],
      ["stopped_short"],
    );
    expect(ran.status).toBe("completed");
    expect(ran.answers).toEqual(["没查到。"]);
    expect(ran.endings).toMatchObject([{ ending: "untried", wentOn: 1 }]);
  });

  it("REVERSE: when the judge cannot be reached the run stops as before and is not counted as done", async () => {
    const ran = await turn([{ text: "没查到。" }], [402]);
    expect(ran.status).toBe("completed");
    expect(ran.answers).toEqual(["没查到。"]);
    expect(ran.endings).toMatchObject([
      { ending: "unchecked", wentOn: 0, reason: "RUN_ENDING_HTTP_402" },
    ]);
  });
});
