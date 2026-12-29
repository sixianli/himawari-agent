import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const HELPER = "packages/runtime-sandbox/test/traffic-log.ts";
const opensTheLog = (text) => /\bEgressTrafficLog\s*\.\s*open\s*\(/u.test(text);

it("[I-261225-gmlj] 测试只经 traffic-log.ts 打开出口记录，它保证删目录之前先等记录写完", () => {
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "test",
      ":(glob)packages/*/test/**",
      ":(glob)apps/*/test/**",
    ],
    { cwd: repositoryRoot, encoding: "utf8" },
  )
    .split("\n")
    .filter((file) => /\.(ts|mjs)$/u.test(file));
  const opening = files.filter((file) =>
    opensTheLog(readFileSync(path.join(repositoryRoot, file), "utf8")),
  );
  expect(opening).toEqual([HELPER]);
});
