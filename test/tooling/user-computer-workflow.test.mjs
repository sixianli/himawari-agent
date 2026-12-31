import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = path.resolve(import.meta.dirname, "../..");
const folder = "test/qualification";
const { on: triggers } = parse(
  readFileSync(path.join(root, ".github/workflows/user-computer.yml"), "utf8"),
);
const config = readFileSync(path.join(root, folder, "vitest.user-computer.config.ts"), "utf8");
const tests = readdirSync(path.join(root, folder)).filter((name) => config.includes(name));

const covered = (paths, file) =>
  paths.some((pattern) =>
    pattern.endsWith("/**") ? file.startsWith(pattern.slice(0, -2)) : pattern === file,
  );

const needed = tests.flatMap((name) =>
  [...readFileSync(path.join(root, folder, name), "utf8").matchAll(/from "(\.\.\/[^"]+)"/gu)]
    .map(([, target]) => path.join(folder, target).replace(/\.js$/u, ".ts"))
    .filter((file) => file.startsWith("apps/") || file.startsWith("packages/")),
);

describe("真 Docker 测试的触发清单", () => {
  it("找得到要查的测试和它们用到的代码", () => {
    expect(tests).toContain("project-computer-qualification.ts");
    expect(needed).toContain("apps/agent-service/src/production-project-pi.ts");
  });

  it.each(["pull_request", "push"])("[I-261231-itry] 改了测试直接用到的代码就会跑：%s", (event) => {
    expect(needed.filter((file) => !covered(triggers[event].paths, file))).toEqual([]);
  });
});
