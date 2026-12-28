import { rm } from "node:fs/promises";
import { buildPortableExport, parsePortable } from "@himawari-agent/persistence-sqlite";
import { createDataExportTextPolicy } from "@himawari-agent/platform-node";
import { afterEach, expect, it } from "vitest";
import { openSide, putPayload, type Side } from "./data-export-fixture.ts";

const NOW = "2026-12-28T00:00:00.000Z";
const VERSIONS = [
  { source: "factory", text: "说话\n先给结论。", restoredFrom: null },
  { source: "chat", text: "说话\n只说结论。", restoredFrom: null },
  { source: "restored", text: "说话\n先给结论。", restoredFrom: 1 },
];
const sides: Side[] = [];

afterEach(async () => {
  for (const side of sides.splice(0)) {
    side.database.close();
    await rm(side.directory, { recursive: true, force: true });
  }
});

it("[ADR-0417] takes every version of the Soul along in the export, word for word and in order", async () => {
  const side = await openSide("soul");
  sides.push(side);
  for (const [index, { source, text, restoredFrom }] of VERSIONS.entries()) {
    const ref = await putPayload(side, `soul-content-${index + 1}`, text);
    side.database
      .prepare(
        `INSERT INTO soul_versions (owner_id, agent_id, version, content_ref, digest, source,
           evidence_ref, request_key, run_id, restored_from, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)`,
      )
      .run(
        side.ownerId,
        side.agentId,
        index + 1,
        ref,
        "a".repeat(64),
        source,
        `key-${index}`,
        restoredFrom,
        NOW,
      );
  }
  const { files } = await buildPortableExport({
    database: side.database,
    scope: { ownerId: side.ownerId, agentId: side.agentId },
    migrationSequence: side.migrationSequence,
    protector: side.protector,
    policy: createDataExportTextPolicy(),
    now: () => NOW,
  });
  const lines = new TextDecoder()
    .decode(files.get("data/soul.jsonl"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(lines).toMatchObject(
    VERSIONS.map(({ source, restoredFrom }, index) => ({
      version: index + 1,
      source,
      restoredFrom,
    })),
  );
  expect(lines.map(({ content }) => JSON.stringify(content))).toEqual(
    VERSIONS.map(({ text }) => expect.stringContaining(JSON.stringify(text).slice(1, -1))),
  );
  expect(() => parsePortable(files, side.migrationSequence)).not.toThrow();
});
