import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const LETS_GO_BEFORE_USE =
  /listen\(0\b[\s\S]{0,320}?\.close\([\s\S]{0,40}?(?:return|resolve\()\s*port\b/u;
const THIS_FILE = "test/tooling/test-ports.test.mjs";
const RUNS_ALONE_ON_ITS_MAC = "test/ios-e2e/backend.ts";

const asksForAPort = `
async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}`;

describe("测试怎么要端口", () => {
  it("[EADDRINUSE] 不许先放开再用：别的测试会在中间占走，要用 packages/runtime-sandbox/test/own-port.ts", () => {
    expect(asksForAPort).toMatch(LETS_GO_BEFORE_USE);
    const files = execFileSync(
      "git",
      ["ls-files", "test/*", "packages/*/test/*", "apps/*/test/*"],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
      },
    )
      .split("\n")
      .filter((file) => /\.(ts|mjs)$/u.test(file) && file !== THIS_FILE);
    const letsGo = files.filter((file) =>
      LETS_GO_BEFORE_USE.test(readFileSync(path.join(repositoryRoot, file), "utf8")),
    );
    expect(letsGo).toEqual([RUNS_ALONE_ON_ITS_MAC]);
  });
});
