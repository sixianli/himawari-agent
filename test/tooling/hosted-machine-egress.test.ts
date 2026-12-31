import { spawnSync } from "node:child_process";
import type { lookup as resolveName } from "node:dns";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo, LookupFunction } from "node:net";
import path from "node:path";
import { createMitmCA } from "@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-ca.js";
import { mintLeafCert } from "@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-leaf.js";
import { afterEach, describe, expect, it } from "vitest";
import { reachesGithub, throughThisMachine } from "../../scripts/evals/hosted-machine-egress.ts";

const closing: (() => unknown)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

const answering = (addresses: readonly string[]) =>
  ((_host: string, _options: object, callback: (...given: unknown[]) => void) =>
    callback(
      null,
      addresses.map((address) => ({ address, family: 4 })),
    )) as unknown as typeof resolveName;

const asked = (lookup: LookupFunction, host: string) =>
  new Promise((resolve) =>
    lookup(host, { all: true }, (error, addresses) => resolve(error ?? addresses)),
  );

async function github(headers: Record<string, string>) {
  const authority = createMitmCA({});
  const leaf = mintLeafCert(authority, "api.github.com");
  const server = createServer({ key: leaf.keyPem, cert: leaf.certPem }, (_request, response) => {
    response.writeHead(200, headers);
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    server.close();
    server.closeAllConnections();
  });
  const url = `https://api.github.com:${(server.address() as AddressInfo).port}/`;
  return { url, upstreamAuthorities: authority.certPem };
}

describe("[I-261231-fbpa] 考试的机器把 GitHub 的名字指到它自己的转发程序", () => {
  it("GitHub 照这台机器自己的路走；反向：别的名字指到本机、GitHub 指到别的内网地址，都不连", async () => {
    const machine = throughThisMachine(answering(["127.0.0.2"]));
    expect(await asked(machine, "api.github.com")).toEqual([{ address: "127.0.0.2", family: 4 }]);
    expect(await asked(machine, "localhost")).toBeInstanceOf(Error);
    const metadata = throughThisMachine(answering(["169.254.169.254"]));
    expect(await asked(metadata, "api.github.com")).not.toEqual([
      { address: "169.254.169.254", family: 4 },
    ]);
    const mixed = throughThisMachine(answering(["127.0.0.2", "10.0.0.8"]));
    expect(await asked(mixed, "api.github.com")).not.toContainEqual({
      address: "10.0.0.8",
      family: 4,
    });
  });

  it("开考前从真的出口读一次：GitHub 答了才算，答的不是 GitHub 就不开考", async () => {
    const lookup = throughThisMachine(answering(["127.0.0.1"]));
    const real = await github({ "x-github-request-id": "one" });
    expect(await reachesGithub({ lookup, ...real }, real.url)).toBe("EXAM_REACHES_GITHUB");
    const other = await github({});
    await expect(reachesGithub({ lookup, ...other }, other.url)).rejects.toThrow("200 OK");
  });

  it("真的装在电脑服务的出口上，没装上或者读不到就不开考", () => {
    const loaded = spawnSync(
      process.execPath,
      [
        "--import",
        path.resolve("scripts/evals/hosted-machine-egress.mjs"),
        path.resolve("packages/runtime-sandbox/src/user-computer/egress.ts"),
      ],
      { encoding: "utf8" },
    );
    expect(loaded.stdout).toContain("EXAM_THROUGH_THIS_MACHINE");
    const start = readFileSync("scripts/evals/start-eval-computers.sh", "utf8");
    expect(start).toContain("EVAL_COMPUTERS_CANNOT_REACH_GITHUB");
    expect(start).toContain("EVAL_COMPUTERS_NOT_THROUGH_THIS_MACHINE");
  });
});
