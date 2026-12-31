import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  backupSourceProblems,
  mustBeBackedUp,
  SOURCES_FILE,
} from "../../scripts/check-backup-sources.mjs";

const repository = path.resolve(import.meta.dirname, "../..");
const read = (file) => JSON.parse(readFileSync(path.join(repository, file), "utf8"));
const essential = mustBeBackedUp({
  instance: read("scripts/delivery-mode/instances/andy-production.json"),
  computers: read("scripts/operations/computers/settings.json"),
});
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const entry = {
  path: "/var/lib/himawari/state/models",
  reason: "a public download that comes back on its own",
  madeBy: { file: "maker.ts", text: '"models"' },
};

function problems(change = {}, sources = ["/var/lib/himawari*", "/etc/himawari*"]) {
  const root = mkdtempSync(path.join(tmpdir(), "backup-sources-"));
  roots.push(root);
  writeFileSync(path.join(root, "maker.ts"), 'join(root, "models")\n');
  return backupSourceProblems({
    root,
    essential,
    listed: { sources, notBackedUp: [{ ...entry, ...change }] },
  });
}

describe("[ADR-0441] what the backup leaves out is listed with a reason", () => {
  it("REVERSE: the list in this repository, and a good entry, have no problem", () => {
    expect(backupSourceProblems({ listed: read(SOURCES_FILE), essential })).toEqual([]);
    expect(problems()).toEqual([]);
  });

  it.each([
    ["an entry without a reason", { reason: " " }],
    ["an entry nothing makes any more", { madeBy: { file: "maker.ts", text: '"old-models"' } }],
    ["an entry whose maker is gone", { madeBy: { file: "gone.ts", text: "x" } }],
    ["an entry that does not say who makes it", { madeBy: undefined }],
    ["the keys", { path: "/var/lib/himawari/state/secrets" }],
    ["a whole computer", { path: "/var/lib/himawari-computers/computers/*/home" }],
    ["everything about computers", { path: "/var/lib/himawari-computers" }],
    ["signed-in websites", { path: "/var/lib/himawari-computers/computers/*/home/.himawari/*" }],
  ])("stops %s", (_name, change) => {
    expect(problems(change)).not.toEqual([]);
  });

  it("stops a data directory that no source covers", () => {
    expect(problems({}, ["/var/lib/himawari*"]).join("\n")).toContain("/etc/himawari/config.json");
  });
});
