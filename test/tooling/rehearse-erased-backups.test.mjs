import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = readFileSync(
  new URL("../../scripts/delivery-mode/rehearsal/rehearse.sh", import.meta.url),
  "utf8",
);
const listing = script.match(/^backup_contents\(\) \{\n[\s\S]*?^\}/m)?.[0];
const leftOver = script.match(/comm -12 "\$before_files" "\$after_files"/)?.[0];
const stores = [];

function store(files) {
  const folder = mkdtempSync(path.join(tmpdir(), "himawari-erased-backups-"));
  stores.push(folder);
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(folder, name), text);
  return folder;
}

function leftAfterErasing(before, after) {
  const folder = store(before);
  const replace = Object.entries(after)
    .map(([name, text]) => `printf %s '${text}' > "$backup_store/${name}"`)
    .join("\n");
  return execFileSync(
    "bash",
    [
      "-c",
      `${listing}
before_files="$(mktemp)"; after_files="$(mktemp)"
backup_contents > "$before_files"
rm -f "$backup_store"/*
${replace}
backup_contents > "$after_files"
${leftOver}
rm -f "$before_files" "$after_files"`,
    ],
    { encoding: "utf8", env: { ...process.env, backup_store: folder } },
  );
}

afterEach(() => {
  for (const folder of stores.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("[ADR-0375] the rehearsal looks for backups made before the account was erased", () => {
  it("takes a new repository's own config for new, and an old one that stayed for old", () => {
    expect(leftAfterErasing({ config: "old" }, { config: "new" })).toBe("");
    expect(leftAfterErasing({ config: "old" }, { config: "old" })).toContain("config");
    expect(
      leftAfterErasing({ config: "old", pack: "chat" }, { config: "new", pack: "chat" }),
    ).toMatch(/pack\n$/);
  });
});
