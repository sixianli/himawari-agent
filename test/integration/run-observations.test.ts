import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runProductionTurn } from "../fixtures/production-run-harness.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function service(options: { readonly observe: boolean }) {
  const turn = await runProductionTurn(
    {
      prompt: "帮我查一下东京和大阪的天气。",
      answer: "东京晴，大阪那边没查到。",
      toolBatches: [
        [
          { name: "weather", id: "call-tokyo", arguments: { city: "Tokyo" } },
          { name: "weather", id: "call-osaka", arguments: { city: "Osaka" } },
        ],
      ],
      execute: (invocation) =>
        (invocation.arguments as { city?: string }).city === "Tokyo"
          ? {
              outcome: "succeeded" as const,
              resultRef: null,
              errorCode: null,
              externalActionId: null,
              modelContent: "晴",
            }
          : {
              outcome: "failed" as const,
              resultRef: null,
              errorCode: "WEB_FETCH_UNREACHABLE" as const,
              externalActionId: null,
              modelContent: "没查到",
            },
      observe: options.observe,
    },
    cleanups,
  );
  const { ownerId, agentId, runId, status, failure, recordingFailure, repository } = turn;
  const read = openQualifiedDatabase(turn.databasePath);
  try {
    return {
      runId,
      status,
      failure,
      recordingFailure,
      toolCalls: read
        .prepare(
          "SELECT run_id AS runId, tool_call_id AS toolCallId, tool, outcome FROM tool_call_observations ORDER BY tool_call_id",
        )
        .all(),
      firstTexts: read.prepare("SELECT run_id AS runId FROM run_first_text_observations").all() as {
        runId: string;
      }[],
      metrics: await repository.developerMetrics().readFacts({
        ownerId,
        agentId,
        since: "2026-12-06T00:00:00.000Z",
        until: "2026-12-08T00:00:00.000Z",
        spendSince: "2026-12-06T00:00:00.000Z",
        actionsSince: "2026-12-06T00:00:00.000Z",
      }),
    };
  } finally {
    read.close();
  }
}

describe("[ADR-0327] a real run leaves the numbers the developer overview reads", () => {
  it("keeps each tool call's outcome and when the answer text started, with no arguments or results", async () => {
    const observed = await service({ observe: true });
    expect(observed.status).toBe("completed");
    expect(observed.failure).not.toHaveBeenCalled();
    expect(observed.recordingFailure).not.toHaveBeenCalled();
    expect(observed.toolCalls).toEqual([
      { runId: observed.runId, toolCallId: "call-osaka", tool: "weather", outcome: "failed" },
      { runId: observed.runId, toolCallId: "call-tokyo", tool: "weather", outcome: "succeeded" },
    ]);
    expect(observed.firstTexts).toEqual([{ runId: observed.runId }]);
    expect(observed.metrics.runs).toEqual([
      expect.objectContaining({
        id: observed.runId,
        source: "user_message",
        firstTextAt: expect.any(String),
        toolCalls: 2,
        toolFailures: 1,
      }),
    ]);
  });

  it("[I-261229-wbcy] keeps the registered reason when a tool was refused before it ran, so the page can say why; reverse: the tool that ran keeps none", async () => {
    const turn = await runProductionTurn(
      {
        prompt: "帮我查一下东京和大阪的天气。",
        answer: "东京晴，大阪那边没有权限查。",
        toolBatches: [
          [
            { name: "weather", id: "call-tokyo", arguments: { city: "Tokyo" } },
            { name: "weather", id: "call-osaka", arguments: { city: "Osaka" } },
          ],
        ],
        refuse: (invocation) =>
          (invocation.arguments as { city?: string }).city === "Osaka"
            ? { reasonCode: "permission_revoked", errorCode: "not_authorized" }
            : undefined,
        execute: () => ({
          outcome: "succeeded" as const,
          resultRef: null,
          errorCode: null,
          externalActionId: null,
          modelContent: "晴",
        }),
        observe: true,
      },
      cleanups,
    );
    expect(turn.status).toBe("completed");
    const read = openQualifiedDatabase(turn.databasePath);
    try {
      expect(
        read
          .prepare(
            "SELECT tool_call_id AS id, outcome, error_code AS errorCode FROM tool_call_observations ORDER BY tool_call_id",
          )
          .all(),
      ).toEqual([
        { id: "call-osaka", outcome: "not_dispatched", errorCode: "not_authorized" },
        { id: "call-tokyo", outcome: "succeeded", errorCode: null },
      ]);
    } finally {
      read.close();
    }
  });

  it("REVERSE: a service that is not given the observation store records nothing and still answers", async () => {
    const observed = await service({ observe: false });
    expect(observed.status).toBe("completed");
    expect(observed.toolCalls).toEqual([]);
    expect(observed.firstTexts).toEqual([]);
    expect(observed.metrics.runs).toEqual([
      expect.objectContaining({ firstTextAt: null, toolCalls: 0, toolFailures: 0 }),
    ]);
  });
});
