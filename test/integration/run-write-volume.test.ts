import { randomBytes } from "node:crypto";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runProductionTurn } from "../fixtures/production-run-harness.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const CITIES = ["Tokyo", "Osaka", "Kyoto", "Nagoya", "Sapporo"];
const SMALL_RESULT_BYTES = 300;
const LARGE_RESULT_BYTES = 6_000;
const COPY_ALLOWANCE_BYTES = 1_024;
const BOOKKEEPING_CEILING_BYTES = 200 * 1_024;

function rowBytes(databasePath: string): number {
  const database = openQualifiedDatabase(databasePath);
  try {
    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    let total = 0;
    for (const { name } of tables) {
      const columns = database.prepare("SELECT name FROM pragma_table_info(?)").all(name) as {
        name: string;
      }[];
      if (columns.length === 0) continue;
      const sum = columns
        .map((column) => `coalesce(length(CAST("${column.name}" AS BLOB)), 0)`)
        .join(" + ");
      total += (
        database.prepare(`SELECT coalesce(sum(${sum}), 0) AS bytes FROM "${name}"`).get() as {
          bytes: number;
        }
      ).bytes;
    }
    return total;
  } finally {
    database.close();
  }
}

function conversationBytes(databasePath: string): number {
  const database = openQualifiedDatabase(databasePath);
  try {
    return (
      database
        .prepare(`SELECT coalesce(sum(length(p.ciphertext)), 0) AS bytes FROM payloads p
          JOIN run_payload_artifacts a ON a.owner_id = p.owner_id AND a.agent_id = p.agent_id AND a.payload_ref = p.ref
          WHERE (a.purpose = 'runtime_history' AND a.operation_key LIKE 'message:%') OR a.purpose = 'final_answer'`)
        .get() as { bytes: number }
    ).bytes;
  } finally {
    database.close();
  }
}

async function fiveToolTurn(resultBytes: number) {
  let before = 0;
  const turn = await runProductionTurn(
    {
      prompt: "帮我查一下五个城市的天气。",
      answer: "五个城市都查到了。",
      toolBatches: CITIES.map((city, index) => [
        { name: "weather", id: `call-${index}`, arguments: { city } },
      ]),
      execute: (invocation) => ({
        outcome: "succeeded" as const,
        resultRef: null,
        errorCode: null,
        externalActionId: null,
        modelContent: `${(invocation.arguments as { city?: string }).city}:${randomBytes(
          (resultBytes * 3) / 4,
        ).toString("base64")}`,
      }),
      observe: true,
      beforeRun: (databasePath) => {
        before = rowBytes(databasePath) - conversationBytes(databasePath);
      },
    },
    cleanups,
  );
  expect(turn.status).toBe("completed");
  expect(turn.failure).not.toHaveBeenCalled();
  const content = conversationBytes(turn.databasePath);
  return {
    content,
    bookkeeping: rowBytes(turn.databasePath) - content - before,
  };
}

describe("[ADR-0329] a turn with five tool calls writes its content once", () => {
  it("writes no more beside the conversation when the tool results grow, and keeps per-turn bookkeeping under its ceiling", async () => {
    const small = await fiveToolTurn(SMALL_RESULT_BYTES);
    const large = await fiveToolTurn(LARGE_RESULT_BYTES);

    expect(large.content - small.content).toBeGreaterThan(
      CITIES.length * (LARGE_RESULT_BYTES - SMALL_RESULT_BYTES) * 0.5,
    );
    expect(large.bookkeeping - small.bookkeeping).toBeLessThan(COPY_ALLOWANCE_BYTES);
    expect(large.bookkeeping).toBeLessThan(BOOKKEEPING_CEILING_BYTES);
  });
});
