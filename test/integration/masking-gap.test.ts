import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ModelEgress } from "@himawari-agent/application";
import * as answers from "@himawari-agent/sensitive-capture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { payloadOf } from "../../apps/admin-cli/src/run-trace-export.ts";
import {
  findMaskingGap,
  type MaskingGap,
  readConversations,
  report,
  rulesFromSources,
} from "../../scripts/operations/masking-gap.mjs";
import { repositoryRoot } from "../fixtures/product-path-harness.ts";
import { seedThread } from "./chat-export-fixture.ts";
import { openSide, putPayload, type Side, seedMemory } from "./data-export-fixture.ts";

const MADE_UP = "Mv7#tulipKq2";
const MADE_UP_BEFORE = "Rw4!lemonTz9";
const MADE_UP_WORD = "向日葵";
const MADE_UP_TOOL = "Hb5&cedarPn3";
const VALUES = [MADE_UP, MADE_UP_BEFORE, MADE_UP_WORD, MADE_UP_TOOL];

let side: Side;
let result: MaskingGap;
let lines: string[];

async function seedToolRun() {
  await seedThread(side, "thread-tool", { messages: [] });
  const trigger = await putPayload(side, "payload-trigger", "fixture");
  const at = "2026-12-15T16:10:00.000Z";
  side.database
    .prepare(
      `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
        source_id, payload_ref, source_proof_ref, occurred_at)
      VALUES ('trigger-tool', ?, ?, 'thread-tool', 'trigger-tool', 'user_message', 'fixture', ?,
        'fixture-proof', ?)`,
    )
    .run(side.ownerId, side.agentId, trigger, at);
  side.database
    .prepare(
      `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
        status, created_at, updated_at)
      VALUES ('run:tool', ?, ?, 'thread-tool', 'session-tool', 'trigger-tool', 0, 'completed', ?, ?)`,
    )
    .run(side.ownerId, side.agentId, at, at);
  const stored = [
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "c1",
          name: "bash",
          arguments: { command: "security find-generic-password -w wifi" },
        },
      ],
    },
    { role: "toolResult", content: [{ type: "text", text: MADE_UP_TOOL }] },
  ];
  for (const [index, message] of stored.entries()) {
    const ref = await putPayload(side, `payload-history-${index}`, JSON.stringify(message));
    side.database
      .prepare(
        `INSERT INTO run_payload_artifacts (owner_id, agent_id, run_id, purpose, operation_key,
          payload_ref, content_digest, content_type, classification, created_at, history_sequence)
        SELECT owner_id, agent_id, 'run:tool', 'runtime_history', ?, ref, content_digest,
          'application/json', 'private', ?, ? FROM payloads WHERE ref = ?`,
      )
      .run(`message:${index}`, at, index + 1, ref);
  }
}

describe("[I-261224-jhvy] masking gap over stored conversations", () => {
  beforeAll(async () => {
    side = await openSide("masking-gap");
    await seedThread(side, "thread-split", {
      messages: [
        { text: "路由器密码：" },
        { text: "好，发来吧", role: "agent" },
        { text: MADE_UP, role: "owner" },
        { text: "记下了", role: "agent" },
        { text: `再试一次 ${MADE_UP}`, role: "owner" },
      ],
    });
    await seedThread(side, "thread-before", {
      messages: [
        { text: MADE_UP_BEFORE, role: "owner" },
        { text: "这是什么？", role: "agent" },
        { text: "刚才那串是我的邮箱密码", role: "owner" },
      ],
    });
    await seedThread(side, "thread-word", {
      messages: [{ text: "保险箱密码：" }, { text: MADE_UP_WORD, role: "owner" }],
    });
    await seedToolRun();
    await seedMemory(side, { id: "memory-router", text: `家里路由器用 ${MADE_UP}` });
    const built = path.join(side.directory, "built");
    const catalog = path.join(side.directory, "catalog.mjs");
    await writeFile(catalog, "export const TRUSTED_PROMPT_TEXTS = [];\n");
    const scope = { ownerId: side.ownerId, agentId: side.agentId };
    const { counts, ...read } = await readConversations({
      database: side.database,
      scope,
      protector: side.protector,
      payloadOf,
    });
    result = await findMaskingGap({
      before: await rulesFromSources(repositoryRoot, built, pathToFileURL(catalog).href),
      now: ModelEgress,
      answers,
      scope,
      ...read,
    });
    lines = [];
    report(result, counts, (line) => lines.push(line));
  });

  afterAll(async () => {
    side.database.close();
    await rm(side.directory, { recursive: true });
  });

  it("names the day, the place and how each password got out when its label sat in another message", () => {
    const row = { kind: "password", shape: "password-like", spots: 1, distinct: 1 };
    expect(result.gaps).toEqual([
      { ...row, day: "2026-11-01", where: "memory", how: "said-again" },
      { ...row, day: "2026-11-01", where: "owner-side", how: "said-again" },
      { ...row, day: "2026-11-01", where: "owner-side", how: "two-messages" },
      { ...row, day: "2026-12-16", where: "tool-result", how: "two-messages" },
    ]);
    expect(result.totals["distinctLeaked"]).toBe(2);
  });

  it("lists what even the current rules cannot recognise only as suspects", () => {
    expect(result.suspects).toEqual([
      {
        day: "2026-11-01",
        time: "09:00",
        how: "plain-word-after-label",
        shape: "other",
        spots: 1,
        distinct: 1,
      },
      {
        day: "2026-11-01",
        time: "09:00",
        how: "sent-before-label",
        shape: "password-like",
        spots: 1,
        distinct: 1,
      },
    ]);
  });

  it("prints counts, days and minutes only, never a password or a piece of one", () => {
    const printed = lines.join("\n");
    expect(lines.length).toBeGreaterThan(5);
    for (const value of VALUES) {
      expect(printed).not.toContain(value);
      expect(printed).not.toContain(value.slice(0, 3));
    }
    for (const line of lines) expect(line).toMatch(/^OPS_MASKGAP_[A-Z]+ \{/u);
  });

  it("[reverse] finds nothing in a conversation without passwords", async () => {
    const at = "2026-12-20T01:00:00.000Z";
    const said = ["帮我看看明天 10:30 的会", "订单号是 JP20261220, 周五送到"];
    const quiet = await findMaskingGap({
      before: ModelEgress,
      now: ModelEgress,
      answers,
      scope: { ownerId: side.ownerId, agentId: side.agentId },
      threads: [said.map((content) => ({ at, message: { role: "user", content } }))],
      spoken: [said.map((text) => ({ at, role: "user" as const, text }))],
      memories: [],
    });
    expect(quiet.gaps).toEqual([]);
    expect(quiet.elsewhere).toEqual([]);
    expect(quiet.suspects).toEqual([]);
    expect(quiet.totals["messages"]).toBe(2);
  });
});
