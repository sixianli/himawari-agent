import type { ProductConfiguration } from "@himawari-agent/platform-node";
import { describe, expect, it } from "vitest";
import { configuredWorkspaceRoot } from "../src/production-run-policy.js";

const grant = {
  id: "directory:prod",
  hostId: "host:prod",
  displayPath: "/var/lib/himawari/workspace",
  revokedAt: null,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

function rootFor(runPolicy: Record<string, unknown>) {
  const configuration = {
    ownerId: "owner:a",
    agentId: "agent:a",
    runPolicy: { coding: { grantId: grant.id, hostId: grant.hostId }, ...runPolicy },
  } as unknown as ProductConfiguration;
  const repository = { readScopedState: async () => ({ value: grant }) } as never;
  const clock = { now: () => "2026-12-18T00:00:00.000Z" } as never;
  return configuredWorkspaceRoot(configuration, repository, clock)();
}

describe("运行环境说明里的工作目录", () => {
  it("[I-WS-PATH] 工具在用户的电脑里跑时，写电脑里真实的工作目录，和 bash 的 pwd 一致", async () => {
    expect(await rootFor({ userComputers: { image: "x" } })).toBe("/home/himawari/workspace");
  });

  it("[I-WS-PATH][reverse] 不用电脑时照旧写授权目录", async () => {
    expect(await rootFor({})).toBe("/var/lib/himawari/workspace");
  });
});
