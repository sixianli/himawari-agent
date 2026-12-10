import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const ONE_STEP = /,\s*\{\s*progress:\s*\(\)\s*=>\s*0x7fffffff\s*\}\s*\)$/;

function stepwiseBackupCalls(source) {
  const calls = [];
  const pattern = /(?:await\s+)?[A-Za-z_$][\w$]*\.backup\(/g;
  for (const match of source.matchAll(pattern)) {
    let depth = 0;
    let end = match.index + match[0].length - 1;
    for (; end < source.length; end += 1) {
      if (source[end] === "(") depth += 1;
      if (source[end] === ")" && --depth === 0) break;
    }
    const call = source.slice(match.index, end + 1);
    if (!ONE_STEP.test(call)) calls.push(call);
  }
  return calls;
}

describe("SQLite online backups copy the whole database in one step", () => {
  it("[I-261210-stnr] no SQLite backup() call copies page by page, where every service write restarts it", () => {
    const files = execFileSync("git", ["ls-files", "--", "*.ts", "*.mjs", "*.js"], {
      cwd: root,
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file && !/(^|\/)(test|tests|node_modules)\//.test(file));
    const offenders = files.flatMap((file) =>
      stepwiseBackupCalls(readFileSync(path.join(root, file), "utf8")).map(
        (call) => `${file}: ${call}`,
      ),
    );
    expect(offenders).toEqual([]);
  });

  it("flags the page-by-page call that left the pre-deploy copy check running for two hours", () => {
    expect(
      stepwiseBackupCalls('await source.backup(path.join(copyRoot, "data", "product.sqlite"));'),
    ).toHaveLength(1);
    expect(
      stepwiseBackupCalls(
        'await source.backup(path.join(copyRoot, "data", "product.sqlite"), { progress: () => 0x7fffffff });',
      ),
    ).toEqual([]);
  });
});
