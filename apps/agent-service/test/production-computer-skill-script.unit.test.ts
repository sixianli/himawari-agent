import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPUTER_CHECK_SCRIPTS_SCRIPT,
  COMPUTER_PLACE_SKILL_SCRIPT,
  COMPUTER_SKILLS_DIRECTORY,
} from "../src/production-computer-skill-script.js";
import { createProductionComputerTools } from "../src/production-computer-tools.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    execFileSync("chmod", ["-R", "u+w", root]);
    rmSync(root, { recursive: true, force: true });
  }
});

function place(target: string, files: Readonly<Record<string, string>>) {
  execFileSync("python3", ["-I", "-c", COMPUTER_PLACE_SKILL_SCRIPT, target], {
    input: JSON.stringify({
      files: Object.entries(files).map(([name, text]) => ({
        path: name,
        base64: Buffer.from(text).toString("base64"),
      })),
    }),
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function newTarget() {
  const root = mkdtempSync(path.join(os.tmpdir(), "himawari-skill-place-"));
  roots.push(root);
  return path.join(root, "expense-report-0123456789ab");
}

const mode = (file: string) => (statSync(file).mode & 0o777).toString(8);

describe("[ADR-0368] a skill's scripts are put into the owner's computer read-only", () => {
  it("writes every file, makes only scripts runnable, and puts the saved version back over anything changed there", () => {
    const target = newTarget();
    const files = { "SKILL.md": "做报销表", "scripts/total.py": "#!/usr/bin/env python3\n" };
    place(target, files);
    expect(readFileSync(path.join(target, "SKILL.md"), "utf8")).toBe("做报销表");
    expect(mode(path.join(target, "SKILL.md"))).toBe("444");
    expect(mode(path.join(target, "scripts/total.py"))).toBe("555");
    expect(mode(target)).toBe("555");
    execFileSync("chmod", ["-R", "u+w", target]);
    writeFileSync(path.join(target, "SKILL.md"), "被改过");
    writeFileSync(path.join(target, "extra.py"), "多出来的");
    place(target, files);
    expect(readFileSync(path.join(target, "SKILL.md"), "utf8")).toBe("做报销表");
    expect(() => statSync(path.join(target, "extra.py"))).toThrow();
  });

  it("REVERSE: a path that leaves the skill's folder stops the placement", () => {
    const target = newTarget();
    expect(() => place(target, { "../outside.sh": "x" })).toThrow("SKILL_PATH_INVALID");
    expect(() => statSync(path.join(path.dirname(target), "outside.sh"))).toThrow();
    expect(() => statSync(target)).toThrow();
  });

  it("runs in the round's own draft computer, after the workspace is there, and names the folder by content", async () => {
    const calls: unknown[] = [];
    const computers = {
      seedWorkspace: async (input: unknown) => {
        calls.push(["seed", input]);
        return { seeded: true };
      },
      exec: async (input: { readonly argv: readonly string[]; readonly draft?: string }) => {
        calls.push(["exec", input.draft, input.argv.at(-1)]);
        return {
          exitCode: calls.length > 2 ? 1 : 0,
          stdout: new Uint8Array(),
          stderr: new TextEncoder().encode("SKILL_PATH_INVALID"),
          truncated: false,
        };
      },
    };
    const tools = createProductionComputerTools({
      computers: computers as never,
      runtimeRoot: () => "/runtime",
    });
    const input = {
      ownerId: "owner",
      runId: "run-1",
      grant: { id: "grant", displayPath: "/workspace" } as never,
      name: "expense-report",
      digest: "0123456789abcdef".repeat(4),
      files: [{ path: "SKILL.md", bytes: new Uint8Array([1]) }],
      deadlineAt: "2026-12-22T00:00:00.000Z",
    };
    const target = `${COMPUTER_SKILLS_DIRECTORY}/expense-report-0123456789ab`;
    expect(await tools.placeSkill?.(input)).toBe(target);
    expect(calls).toEqual([
      ["seed", { ownerId: "owner", source: "/workspace" }],
      ["exec", "run-1", target],
    ]);
    await expect(tools.placeSkill?.(input)).rejects.toThrow("SKILL_PATH_INVALID");
  });
});

describe("[ADR-0368] a skill whose script cannot even be read is sent back before it is tried", () => {
  function check(files: Readonly<Record<string, string>>) {
    return JSON.parse(
      execFileSync("python3", ["-I", "-c", COMPUTER_CHECK_SCRIPTS_SCRIPT], {
        input: JSON.stringify({
          files: Object.entries(files).map(([name, text]) => ({
            path: name,
            base64: Buffer.from(text).toString("base64"),
          })),
        }),
        encoding: "utf8",
      }),
    ) as { path: string; problem: string }[];
  }

  it("names the file and says where it breaks, for Python, shell and Node, also without a suffix", () => {
    const found = check({
      "total.py": "import sys\nprint(sum(\n",
      "run.sh": "if true; then\necho 1\n",
      "sort.mjs": "export const x = ;\n",
      count: "#!/usr/bin/env python3\ndef broken(:\n",
    });
    expect(found.map(({ path: file }) => file)).toEqual([
      "total.py",
      "run.sh",
      "sort.mjs",
      "count",
    ]);
    expect(found[0]?.problem).toMatch(/^2: /u);
    expect(found[1]?.problem).toContain("run.sh");
  });

  it("REVERSE: good scripts and files that are not scripts pass, and nothing is run", () => {
    const touched = path.join(newTarget(), "..", "touched");
    expect(
      check({
        "total.py": `open(${JSON.stringify(touched)}, "w").write("x")\n`,
        "run.sh": `#!/bin/bash\ntouch ${touched}\n`,
        "sort.mjs": "import { a } from 'nowhere';\nexport const x = a;\n",
        "template.md": "if ( { [",
        "data.csv": "a,b\n",
      }),
    ).toEqual([]);
    expect(() => statSync(touched)).toThrow();
  });
});
