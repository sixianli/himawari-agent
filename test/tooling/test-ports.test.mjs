import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const LETS_GO_BEFORE_USE =
  /listen\(0\b[\s\S]{0,320}?\.close\([\s\S]{0,40}?(?:return|resolve\()\s*port\b/u;
const LETS_GO_BEFORE_USE_IN_PYTHON =
  /^( *)with socket\.\w+\(.*\) as (\w+):\n(?:\1 +.*\n)*?\1 +.*\b\2\.getsockname\(\)\[1\]\n(?!\1 )/mu;
const THIS_FILE = "test/tooling/test-ports.test.mjs";

const asksForAPort = `
async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}`;

const asksForAPortInPython = `
        with socket.create_server((LOCAL, 0)) as probe:
            self.port = probe.getsockname()[1]
        self.process = subprocess.Popen([program, str(self.port)])
`;
const keepsItsPortInPython = `
        held = self.enterContext(socket.socket())
        held.bind(("127.0.0.1", 0))
        self.port = held.getsockname()[1]
`;

const tracked = (...places) =>
  execFileSync("git", ["ls-files", ...places], { cwd: repositoryRoot, encoding: "utf8" })
    .split("\n")
    .filter((file) => file && file !== THIS_FILE);
const whichMatch = (files, pattern) =>
  files.filter((file) => pattern.test(readFileSync(path.join(repositoryRoot, file), "utf8")));

describe("怎么要端口", () => {
  it("[EADDRINUSE] 不许先放开再用：别的测试会在中间占走，要用 packages/runtime-sandbox/test/own-port.ts", () => {
    expect(asksForAPort).toMatch(LETS_GO_BEFORE_USE);
    const files = tracked("*.ts", "*.mjs");
    expect(whichMatch(files, LETS_GO_BEFORE_USE)).toEqual([]);
  });

  it("[EADDRINUSE] Python 程序和它们的测试也不许：把占住的那个留着，或者改用文件形式的套接字", () => {
    expect(asksForAPortInPython).toMatch(LETS_GO_BEFORE_USE_IN_PYTHON);
    expect(keepsItsPortInPython).not.toMatch(LETS_GO_BEFORE_USE_IN_PYTHON);
    expect(whichMatch(tracked("*.py"), LETS_GO_BEFORE_USE_IN_PYTHON)).toEqual([]);
  });
});
