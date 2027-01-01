import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = readFileSync(
  new URL("../../scripts/delivery-mode/rehearsal/rehearse.sh", import.meta.url),
  "utf8",
);
const wholeFunction = (name) =>
  script.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, "mu"))?.[0];
const folders = [];

function watch(nextStartAfterSeconds, limit) {
  const folder = mkdtempSync(path.join(tmpdir(), "himawari-storm-"));
  folders.push(folder);
  writeFileSync(path.join(folder, "storm.conf"), "");
  return spawnSync(
    "bash",
    [
      "-c",
      `${wholeFunction("refuse")}
${wholeFunction("require_storm_alive")}
backup_starts() { [[ "$1" -le "$next" && "$next" -le "$2" ]] && echo started; true; }
next="$(($(date +%s) + ${nextStartAfterSeconds}))"
require_storm_alive`,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        backup_storm: path.join(folder, "storm.conf"),
        storm_answers_within: String(limit),
      },
    },
  );
}

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("the rehearsal makes sure backups keep starting before it deploys", () => {
  it("waits for the next start when the backup running now takes longer than the old 6 seconds", () => {
    const seen = watch(8, 20);
    expect(seen.status, seen.stderr).toBe(0);
    expect(seen.stdout).toContain("REHEARSAL_BACKUP_STORM_ALIVE");
  });

  it("REVERSE: refuses when no new backup starts, and an earlier start does not count", () => {
    const seen = watch(-1, 2);
    expect(seen.status).toBe(2);
    expect(seen.stderr).toContain("REHEARSAL_REFUSED BACKUP_STORM_DEAD");
  });
});
