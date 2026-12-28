import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "../../scripts/operations/production-ops.sh");
const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function readBack(lines) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "production-ops-recall-use-"));
  directories.push(directory);
  writeFileSync(path.join(directory, "public.pem"), "public");
  const file = path.join(directory, "recall-use.jsonl");
  if (lines) writeFileSync(file, lines);
  return spawnSync("bash", [script, "recall-use"], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HIMAWARI_OPS_PUBLIC_KEY: path.join(directory, "public.pem"),
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_RECALL_USE: file,
    },
  });
}

const round = (at, runId, passages) =>
  `${JSON.stringify({ schema: "himawari-recall-use.v1", at, runId, passages })}\n`;

describe("[ADR-0412-D7] reading back how many given old conversations were used", () => {
  it("sums by the week that starts on Monday in Tokyo and keeps unjudged passages out of the judged count", () => {
    const { status, stdout } = readBack(
      round("2026-12-27T14:59:00.000Z", "run-sunday", [{ cited: true, used: true }]) +
        round("2026-12-27T15:01:00.000Z", "run-monday", [
          { cited: true, used: true },
          { cited: false, used: false },
        ]) +
        round("2026-12-29T03:00:00.000Z", "run-unjudged", [{ cited: false, used: null }]),
    );
    expect(status).toBe(0);
    expect(stdout.split("\n").filter((line) => line.startsWith("OPS_RECALL_USE_WEEK"))).toEqual([
      'OPS_RECALL_USE_WEEK {"week":"2026-12-21","rounds":1,"passages":1,"judged":1,"used":1,"cited":1}',
      'OPS_RECALL_USE_WEEK {"week":"2026-12-28","rounds":2,"passages":3,"judged":2,"used":1,"cited":1}',
    ]);
    expect(stdout).toContain('"runId":"run-unjudged","used":[null],"cited":[false]');
    expect(stdout).toContain("OPS_DONE");
  });

  it("REVERSE: says there is no record yet instead of reporting zero used", () => {
    const { status, stdout } = readBack(undefined);
    expect(status).toBe(0);
    expect(stdout).toContain("OPS_RECALL_USE none");
    expect(stdout).not.toContain("OPS_RECALL_USE_WEEK");
  });

  it("REVERSE: a damaged file fails instead of giving a partial count", () => {
    const { status, stderr, stdout } = readBack("{broken\n");
    expect(status).not.toBe(0);
    expect(`${stdout}${stderr}`).toContain("RECALL_USE_UNREADABLE");
  });
});
