import { createHash } from "node:crypto";
import {
  type ActionLedgerEntry,
  type GovernedActionIntent,
  type HeldFileChange,
  HOST_READ_ONLY_ERROR_CODES,
  HostReadOnlyError,
  type PermissionDecision,
  type RuntimeToolInvocation,
  type ThreadArtifact,
  type ThreadArtifactStorePort,
  validateGovernedActionIntent,
} from "@himawari-agent/application";
import { describe, expect, it, vi } from "vitest";
import { actionUndoHandlers, ONE_TAP_UNDO_CAPABILITY_REFS } from "../src/action-undo.js";
import { undoEntryId } from "../src/action-undo-id.js";
import {
  executeProductionCodingRequest,
  resumeProductionComputerCommand,
} from "../src/production-coding-workflow.js";
import type { ProductionComputerLook } from "../src/production-computer-tools.js";
import {
  FILE_CHANGE_CAPABILITY_REF,
  ProductionFileChanges,
  ProductionFileChangeUndo,
} from "../src/production-file-changes.js";
import type {
  FileReadBinding,
  FileReadExecutionContext,
  ProductionFileReadServices,
} from "../src/production-file-read-workflow.js";
import { ProductionPictures } from "../src/production-pictures.js";
import { WebToolMemory } from "../src/web-tool-memory.js";
import { invocation, now, runtimeToolFixture } from "./runtime-tools.fixture.js";

function fixture() {
  const base = runtimeToolFixture();
  const authority = base.options.authority();
  const call: RuntimeToolInvocation = {
    ...invocation,
    capabilityRef: "coding.write",
    arguments: { path: "note.txt", content: "hello" },
    executionDeadlineAt: "2026-09-06T00:01:00.000Z",
    context: {
      threadId: "thread:test" as NonNullable<RuntimeToolInvocation["context"]>["threadId"],
      modelRef: "model:test",
      executionLease: {
        ...authority.product,
        authorityLeaseId: authority.lease.leaseId,
        authorityFencingToken: 1,
        executionLeaseId: "execution:test" as NonNullable<
          RuntimeToolInvocation["context"]
        >["executionLease"]["executionLeaseId"],
        expectedLeaseRevision: 1,
        consumerId: "consumer:test",
      },
    },
  };
  const binding: FileReadBinding = {
    revision: 1,
    hostId: "host:test",
    capabilityRef: "coding",
    capabilityVersion: "1.0.0",
    maximumBytes: 4096,
    threadId: "thread:test",
    modelRef: "model:test",
    modelIdentity: "model:openrouter:test",
    grant: {
      id: "directory:test",
      revision: 1,
      hostId: "host:test",
      canonicalRootId: "1:2",
      displayPath: "/workspace",
      operations: ["read", "create", "update"],
      dataClassification: "private",
      disclosure: "model",
      pathPolicy: "same_filesystem_no_links",
      mountPolicy: "fixed_device",
      authorizationRef: "owner:test",
      revokedAt: null,
      expiresAt: "2026-09-06T01:00:00.000Z",
    },
  };
  const values = new Map<string, unknown>();
  const ctx: FileReadExecutionContext = {
    ownerId: base.options.ownerId,
    agentId: base.options.agentId,
    now: () => now,
    authorityFence: () => 1,
    assertActive: async () => {},
    load: async (key) => values.get(key),
    save: async (key, value) => {
      if (!values.has(key)) values.set(key, structuredClone(value));
      return { ref: `payload:${key}`, value: values.get(key) };
    },
  };
  const authorize = vi.fn(
    async (
      _intent: import("@himawari-agent/application").GovernedActionIntent,
      _signal?: AbortSignal,
    ): Promise<PermissionDecision> => ({
      decision: "DENY",
      reasonCode: "policy_rule_denied",
      alternativesAllowed: false,
    }),
  );
  const services: ProductionFileReadServices = {
    binding: async () => binding,
    directoryGrant: async () => ({ revision: binding.revision, grant: binding.grant }),
    authorize,
    commitDispatch: vi.fn(async () => undefined),
  };
  return { base, values, call, binding, ctx, services, authorize };
}
function allowRead(): ProductionFileReadServices["authorize"] {
  return vi.fn<ProductionFileReadServices["authorize"]>(async () => ({
    decision: "ALLOW",
    basis: { type: "grant", ref: "grant:test" },
    executionScope: {
      capabilityRef: "coding",
      operations: ["read"],
      exactResourceRef: null,
      resourcePrefixes: [],
      maxDataClassification: "private",
      sideEffects: ["none"],
      maxCostMicrosPerUse: 0,
      maxFrequency: { count: 1, intervalMs: null },
    },
  }));
}
describe("governed coding requests", () => {
  it("binds the exact tool input and recipient to approval before anything runs", async () => {
    const f = fixture();
    await executeProductionCodingRequest(f.call, "write", f.services, f.ctx);
    expect(f.authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        capabilityRef: "coding",
        operation: "write",
        recipients: [f.binding.modelIdentity],
        disclosure: "named_recipients",
        sideEffect: "reversible",
      }),
      undefined,
      undefined,
      undefined,
    );
    expect(JSON.stringify(f.authorize.mock.calls)).not.toContain('"content":"hello"');
  });
  it.each(["../outside", "/outside", "a/../note.txt"])(
    "rejects an out-of-scope target %s",
    async (path) => {
      const f = fixture();
      expect(
        await executeProductionCodingRequest(
          { ...f.call, arguments: { path, content: "hello" } },
          "write",
          f.services,
          f.ctx,
        ),
      ).toMatchObject({ errorCode: "CODING_PATH_OUTSIDE_SCOPE", dispatchState: "not_sent" });
      expect(f.authorize).not.toHaveBeenCalled();
    },
  );
  it.each([".", "./", "/workspace", "/workspace/", "/workspace//"])(
    "[R2-T1] reports a directory target as a directory instead of outside scope: %s",
    async (path) => {
      const f = fixture();
      const result = await executeProductionCodingRequest(
        { ...f.call, capabilityRef: "coding.read", arguments: { path } },
        "read",
        f.services,
        f.ctx,
      );
      expect(result).toMatchObject({
        errorCode: "CODING_PATH_IS_DIRECTORY",
        dispatchState: "not_sent",
        outcome: "failed",
      });
      expect(result.modelContent).toContain("目录");
      expect(result.modelContent).toContain("ls");
      expect(f.authorize).not.toHaveBeenCalled();
    },
  );
  it.each(["/var/lib/himawari/state", "../outside", "/workspace/../outside", "/outside"])(
    "[R2-T1] still rejects an out-of-scope read target as outside scope: %s",
    async (path) => {
      const f = fixture();
      expect(
        await executeProductionCodingRequest(
          { ...f.call, capabilityRef: "coding.read", arguments: { path } },
          "read",
          f.services,
          f.ctx,
        ),
      ).toMatchObject({ errorCode: "CODING_PATH_OUTSIDE_SCOPE", dispatchState: "not_sent" });
      expect(f.authorize).not.toHaveBeenCalled();
    },
  );
  it("[R2-T1] keeps the granted directory as a valid ls, find and grep query", async () => {
    for (const tool of ["ls", "find", "grep"] as const) {
      const f = fixture();
      await executeProductionCodingRequest(
        { ...f.call, capabilityRef: `coding.${tool}`, arguments: {} },
        tool,
        f.services,
        f.ctx,
      );
      expect(f.authorize).toHaveBeenCalledWith(
        expect.objectContaining({ operation: tool }),
        undefined,
        undefined,
        undefined,
      );
    }
  });
  it("rates workspace risk by what the operation does rather than marking every call high", async () => {
    const cases = [
      ["read", { path: "notes.txt" }, "LOW"],
      ["ls", {}, "LOW"],
      ["find", {}, "LOW"],
      ["grep", {}, "LOW"],
      ["write", undefined, "MEDIUM"],
      ["edit", undefined, "MEDIUM"],
      ["bash", { command: "ls" }, "HIGH"],
      ["web_search", { query: "public weather" }, "MEDIUM"],
    ] as const;
    for (const [tool, args, risk] of cases) {
      const f = fixture();
      if (tool === "web_search") f.services.binding = async () => ({ ...f.binding, grant: null });
      await executeProductionCodingRequest(
        { ...f.call, capabilityRef: `coding.${tool}`, arguments: args ?? f.call.arguments },
        tool,
        f.services,
        f.ctx,
      );
      const intent = f.authorize.mock.calls[0]?.[0] as GovernedActionIntent;
      expect(intent, tool).toMatchObject({ finalRisk: risk });
      expect(() => validateGovernedActionIntent(intent), tool).not.toThrow();
    }
  });
  it("[R2-T1] reports the grant root as a directory for write and edit", async () => {
    for (const tool of ["write", "edit"] as const) {
      const f = fixture();
      expect(
        await executeProductionCodingRequest(
          {
            ...f.call,
            capabilityRef: `coding.${tool}`,
            arguments: { path: "/workspace", content: "x" },
          },
          tool,
          f.services,
          f.ctx,
        ),
      ).toMatchObject({ errorCode: "CODING_PATH_IS_DIRECTORY", dispatchState: "not_sent" });
      expect(f.authorize).not.toHaveBeenCalled();
    }
  });
  it("accepts the grant root for directory queries but does not execute without approval", async () => {
    const f = fixture();
    await executeProductionCodingRequest(
      { ...f.call, capabilityRef: "coding.ls", arguments: {} },
      "ls",
      f.services,
      f.ctx,
    );
    expect(f.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "ls" }),
      undefined,
      undefined,
      undefined,
    );
  });
  it("does not substitute changed arguments when a request is resumed", async () => {
    const f = fixture();
    await executeProductionCodingRequest(f.call, "write", f.services, f.ctx);
    expect(
      await executeProductionCodingRequest(
        { ...f.call, arguments: { path: "note.txt", content: "changed" } },
        "write",
        f.services,
        f.ctx,
      ),
    ).toMatchObject({ errorCode: "CODING_CONTEXT_CHANGED" });
    expect(f.authorize).toHaveBeenCalledTimes(1);
  });
  it("rejects missing grant disclosure and invalid deadlines before asking permission", async () => {
    const f = fixture();
    expect(
      await executeProductionCodingRequest(
        { ...f.call, executionDeadlineAt: "invalid" },
        "write",
        f.services,
        f.ctx,
      ),
    ).toMatchObject({ errorCode: "CODING_REQUEST_EXPIRED" });
    f.services.binding = async () => ({
      ...f.binding,
      grant: { ...f.binding.grant, disclosure: "none" },
    });
    expect(await executeProductionCodingRequest(f.call, "write", f.services, f.ctx)).toMatchObject({
      errorCode: "CODING_DIRECTORY_UNAVAILABLE",
    });
    expect(f.authorize).not.toHaveBeenCalled();
  });
});

it("binds public search disclosure to the provider and query before approval", async () => {
  const f = fixture();
  const call = {
    ...f.call,
    capabilityRef: "coding.web_search",
    arguments: { query: "Tokyo forecast", limit: 3 },
  };
  await executeProductionCodingRequest(call, "web_search", f.services, f.ctx);
  expect(f.authorize).toHaveBeenCalledWith(
    expect.objectContaining({
      operation: "web_search",
      recipients: [f.binding.modelIdentity, "https://mcp.exa.ai"],
      targets: expect.arrayContaining([{ type: "network-domain", ref: "mcp.exa.ai:443" }]),
      sideEffect: "none",
    }),
    undefined,
    undefined,
    undefined,
  );
});
it("rejects invalid public search queries before disclosure approval", async () => {
  const f = fixture();
  const result = await executeProductionCodingRequest(
    { ...f.call, capabilityRef: "coding.web_search", arguments: { query: "x", limit: 100 } },
    "web_search",
    f.services,
    f.ctx,
  );
  expect(result.errorCode).toBe("WEB_SEARCH_INPUT_INVALID");
  expect(f.authorize).not.toHaveBeenCalled();
});

it("discloses a configured provider chain to every provider and sends it to the host web search", async () => {
  const execute = vi.fn<NonNullable<ProductionFileReadServices["hostWeb"]>["execute"]>(
    async () => ({ ok: true, code: null, output: "{}" }),
  );
  const { f, services } = hostWebFixture(execute);
  await executeProductionCodingRequest(
    { ...f.call, capabilityRef: "coding.web_search", arguments: { query: "Tokyo forecast" } },
    "web_search",
    services,
    f.ctx,
  );
  expect(services.authorize).toHaveBeenCalledWith(
    expect.objectContaining({
      recipients: [f.binding.modelIdentity, "https://mcp.exa.ai", "https://api.deepseek.com"],
      targets: expect.arrayContaining([
        { type: "network-domain", ref: "api.deepseek.com:443" },
        { type: "network-domain", ref: "mcp.exa.ai:443" },
      ]),
    }),
    undefined,
    undefined,
    undefined,
  );
  expect(execute).toHaveBeenCalledWith(
    expect.objectContaining({ providers: ["exa-public", "deepseek"] }),
  );
});
it("fetches a public page through the host with the configured size and no model-chosen fields", async () => {
  const execute = vi.fn<NonNullable<ProductionFileReadServices["hostWeb"]>["execute"]>(
    async () => ({ ok: true, code: null, output: "page" }),
  );
  const { f, services } = hostWebFixture(execute);
  await executeProductionCodingRequest(
    { ...f.call, capabilityRef: "coding.web_fetch", arguments: { url: "https://example.org/a" } },
    "web_fetch",
    services,
    f.ctx,
  );
  expect(services.authorize).toHaveBeenCalledWith(
    expect.objectContaining({ operation: "web_fetch", sideEffect: "none" }),
    undefined,
    undefined,
    undefined,
  );
  expect(execute).toHaveBeenCalledWith(
    expect.objectContaining({
      tool: "web_fetch",
      arguments: { url: "https://example.org/a" },
      maximumBytes: f.binding.maximumBytes,
    }),
  );
});
it("[NL-11] passes the model's continuation offset to the host web fetch", async () => {
  const execute = vi.fn<NonNullable<ProductionFileReadServices["hostWeb"]>["execute"]>(
    async () => ({ ok: true, code: null, output: "page" }),
  );
  const { f, services } = hostWebFixture(execute);
  await executeProductionCodingRequest(
    {
      ...f.call,
      capabilityRef: "coding.web_fetch",
      arguments: { url: "https://example.org/a", offset: 102400 },
    },
    "web_fetch",
    services,
    f.ctx,
  );
  expect(execute).toHaveBeenCalledWith(
    expect.objectContaining({ arguments: { url: "https://example.org/a", offset: 102400 } }),
  );
});
it.each([
  ["web_search", { query: "Tokyo forecast" }, "WEB_SEARCH_UNAVAILABLE"],
  ["web_fetch", { url: "https://example.org/a" }, "WEB_FETCH_UNAVAILABLE"],
] as const)("反向：没有网页直连时 %s 不执行", async (tool, args, code) => {
  const f = fixture();
  f.services.binding = async () => ({ ...f.binding, grant: null });
  const services = { ...f.services, authorize: allowRead() } as unknown as typeof f.services;
  const result = await executeProductionCodingRequest(
    { ...f.call, capabilityRef: `coding.${tool}`, arguments: args },
    tool,
    services,
    f.ctx,
  );
  expect(result).toMatchObject({ outcome: "failed", errorCode: code });
});
it("passes cancellation to coding authorization before any file effect exists", async () => {
  const f = fixture();
  const controller = new AbortController();
  const authorize = vi.fn<ProductionFileReadServices["authorize"]>(async (_intent, signal) => {
    controller.abort();
    expect(signal?.aborted).toBe(true);
    return { decision: "DENY", reasonCode: "action_cancelled", alternativesAllowed: false };
  });
  expect(
    await executeProductionCodingRequest(
      f.call,
      "write",
      { ...f.services, authorize },
      {
        ...f.ctx,
        signal: controller.signal,
      },
    ),
  ).toMatchObject({ outcome: "failed", errorCode: "action_cancelled" });
  expect(authorize).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ operation: "write" }),
    controller.signal,
    undefined,
    undefined,
  );
});

it("authorizes private-only search without a directory and rejects using that binding for files", async () => {
  const f = fixture();
  f.services.binding = async () => ({ ...f.binding, grant: null });
  const call = {
    ...f.call,
    capabilityRef: "coding.web_search",
    arguments: { query: "public weather" },
  };
  await executeProductionCodingRequest(call, "web_search", f.services, f.ctx);
  expect(f.authorize).toHaveBeenCalledWith(
    expect.objectContaining({
      expiresAt: "2026-09-13T00:00:00.000Z",
      targets: expect.not.arrayContaining([expect.objectContaining({ type: "directory-grant" })]),
    }),
    undefined,
    undefined,
    undefined,
  );
  expect(JSON.stringify(f.authorize.mock.calls)).not.toContain("/workspace");
  f.authorize.mockClear();
  expect(await executeProductionCodingRequest(f.call, "write", f.services, f.ctx)).toMatchObject({
    errorCode: "CODING_DIRECTORY_UNAVAILABLE",
  });
  expect(f.authorize).not.toHaveBeenCalled();
});

it("[R2-P1] keeps a read rejected before execution as not sent", async () => {
  const f = fixture();
  const execute = vi.fn(async () => ({
    modelContent: "unreachable",
    isError: false,
    errorCode: null,
  }));
  const services = { ...f.services, authorize: allowRead(), computer: { execute } };
  const call = { ...f.call, capabilityRef: "coding.read", arguments: { path: "../outside" } };
  expect(await executeProductionCodingRequest(call, "read", services, f.ctx)).toMatchObject({
    outcome: "failed",
    dispatchState: "not_sent",
    errorCode: "CODING_PATH_OUTSIDE_SCOPE",
  });
  expect(execute).not.toHaveBeenCalled();
});

describe("工具在主人自己的电脑里跑", () => {
  it("授权之后交给电脑执行，路径换成工作目录里的相对路径，结果只执行一次", async () => {
    const f = fixture();
    const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>(
      async () => ({ modelContent: "pi-result.v1", isError: false, errorCode: null }),
    );
    const services = { ...f.services, authorize: allowRead(), computer: { execute } };
    const call = {
      ...f.call,
      capabilityRef: "coding.read",
      arguments: { path: "/workspace/docs/plan.md" },
    };
    const first = await executeProductionCodingRequest(call, "read", services, f.ctx);
    expect(first).toMatchObject({
      outcome: "succeeded",
      dispatchState: "accepted",
      modelContent: "pi-result.v1",
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      ownerId: f.ctx.ownerId,
      tool: "read",
      relativePath: "docs/plan.md",
      grant: f.binding.grant,
      maximumOutputBytes: f.binding.maximumBytes,
    });
    expect(await executeProductionCodingRequest(call, "read", services, f.ctx)).toEqual(first);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["/home/himawari/workspace/global-brief.html", "global-brief.html"],
    ["/home/himawari/workspace/docs/plan.md", "docs/plan.md"],
  ])(
    "[I-WS-PATH] 电脑里看到的工作目录绝对路径 %s 和授权目录是同一处，按相对路径 %s 交给电脑",
    async (path, relativePath) => {
      const f = fixture();
      const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>(
        async () => ({ modelContent: "pi-result.v1", isError: false, errorCode: null }),
      );
      const services = { ...f.services, authorize: allowRead(), computer: { execute } };
      const result = await executeProductionCodingRequest(
        { ...f.call, arguments: { path, content: "hello" } },
        "write",
        services,
        f.ctx,
      );
      expect(result).not.toMatchObject({ errorCode: "CODING_PATH_OUTSIDE_SCOPE" });
      expect(execute.mock.calls[0]?.[0]).toMatchObject({ tool: "write", relativePath });
    },
  );

  it.each([
    ["ls", "/tmp", ""],
    ["ls", "/tmp/page-check-a1/", "page-check-a1"],
    ["read", "/tmp/page-check-a1/phone.png", "page-check-a1/phone.png"],
    ["write", "/tmp/draft.md", "draft.md"],
  ] as const)(
    "[I-SELF-CHECK] 自己检查用的文件留在草稿区：%s %s 直接交给电脑，不用先抄进工作目录",
    async (tool, path, relativePath) => {
      const f = fixture();
      const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>(
        async () => ({ modelContent: "pi-result.v1", isError: false, errorCode: null }),
      );
      const services = { ...f.services, authorize: allowRead(), computer: { execute } };
      await executeProductionCodingRequest(
        { ...f.call, capabilityRef: `coding.${tool}`, arguments: { path, content: "hello" } },
        tool,
        services,
        f.ctx,
      );
      expect(execute.mock.calls[0]?.[0]).toMatchObject({ tool, root: "scratch", relativePath });
    },
  );

  it.each(["/tmp/../etc/passwd", "/tmpfoo/a.txt"])(
    "[I-SELF-CHECK][reverse] 借草稿区绕出去的路径 %s 照旧拒绝",
    async (path) => {
      const f = fixture();
      const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>();
      const services = { ...f.services, authorize: allowRead(), computer: { execute } };
      const call = { ...f.call, capabilityRef: "coding.read", arguments: { path } };
      expect(await executeProductionCodingRequest(call, "read", services, f.ctx)).toMatchObject({
        errorCode: "CODING_PATH_OUTSIDE_SCOPE",
        dispatchState: "not_sent",
      });
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it.each(["/home/himawari/other.html", "/home/himawari/workspace/../escape.html"])(
    "[I-WS-PATH][reverse] 电脑里工作目录之外的路径 %s 照旧拒绝",
    async (path) => {
      const f = fixture();
      const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>(
        async () => ({ modelContent: "pi-result.v1", isError: false, errorCode: null }),
      );
      const services = { ...f.services, authorize: allowRead(), computer: { execute } };
      expect(
        await executeProductionCodingRequest(
          { ...f.call, arguments: { path, content: "hello" } },
          "write",
          services,
          f.ctx,
        ),
      ).toMatchObject({ errorCode: "CODING_PATH_OUTSIDE_SCOPE", dispatchState: "not_sent" });
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it("bash 不带路径，交给电脑时相对路径为空", async () => {
    const f = fixture();
    const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>(
      async () => ({ modelContent: "pi-result.v1", isError: false, errorCode: null }),
    );
    const services = { ...f.services, authorize: allowRead(), computer: { execute } };
    const call = { ...f.call, capabilityRef: "coding.bash", arguments: { command: "pwd" } };
    const stop = new AbortController();
    await executeProductionCodingRequest(call, "bash", services, { ...f.ctx, signal: stop.signal });
    expect(execute.mock.calls[0]?.[0]).toMatchObject({ tool: "bash", relativePath: null });
    expect(execute.mock.calls[0]?.[0].signal).toBe(stop.signal);
  });

  it("真正交给电脑之前才记一次授权用量；记不上就不执行", async () => {
    const f = fixture();
    const order: string[] = [];
    const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>(
      async () => {
        order.push("execute");
        return { modelContent: "pi-result.v1", isError: false, errorCode: null };
      },
    );
    const commitDispatch = vi.fn<ProductionFileReadServices["commitDispatch"]>(async () => {
      order.push("commit");
    });
    const services = {
      ...f.services,
      authorize: allowRead(),
      commitDispatch,
      computer: { execute },
    };
    const call = { ...f.call, capabilityRef: "coding.bash", arguments: { command: "pwd" } };
    await executeProductionCodingRequest(call, "bash", services, f.ctx);
    expect(order).toEqual(["commit", "execute"]);
    expect(commitDispatch.mock.calls[0]?.[0]).toMatchObject({ decision: "ALLOW" });
    expect(typeof commitDispatch.mock.calls[0]?.[1]).toBe("string");

    const g = fixture();
    const refused = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>();
    const blocked = {
      ...g.services,
      authorize: allowRead(),
      commitDispatch: vi.fn<ProductionFileReadServices["commitDispatch"]>(async () => {
        throw new Error("reservation expired");
      }),
      computer: { execute: refused },
    };
    expect(await executeProductionCodingRequest(call, "bash", blocked, g.ctx)).toMatchObject({
      outcome: "failed",
      dispatchState: "not_sent",
      errorCode: "AUTHORIZATION_COMMIT_FAILED",
    });
    expect(refused).not.toHaveBeenCalled();
  });

  it("反向：工作目录以外的路径不交给电脑", async () => {
    const f = fixture();
    const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>();
    const services = { ...f.services, authorize: allowRead(), computer: { execute } };
    const call = { ...f.call, capabilityRef: "coding.read", arguments: { path: "/etc/passwd" } };
    expect(await executeProductionCodingRequest(call, "read", services, f.ctx)).toMatchObject({
      outcome: "failed",
      dispatchState: "not_sent",
      errorCode: "CODING_PATH_OUTSIDE_SCOPE",
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(["read", "write", "bash"] as const)(
    "反向：没开每人一台电脑时 %s 不执行",
    async (tool) => {
      const f = fixture();
      const services = { ...f.services, authorize: allowRead() };
      const call = {
        ...f.call,
        capabilityRef: `coding.${tool}`,
        arguments: tool === "bash" ? { command: "ls" } : { path: "note.txt", content: "x" },
      };
      expect(await executeProductionCodingRequest(call, tool, services, f.ctx)).toMatchObject({
        outcome: "failed",
        dispatchState: "not_sent",
        errorCode: "CODING_COMPUTER_UNAVAILABLE",
      });
    },
  );

  it("发出去以后服务重启、没拿到结果时报结果未知，不重做", async () => {
    const f = fixture();
    const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>();
    const services = { ...f.services, authorize: allowRead(), computer: { execute } };
    f.values.set("computer-dispatched", { at: now });
    const call = { ...f.call, capabilityRef: "coding.bash", arguments: { command: "rm -rf x" } };
    expect(await executeProductionCodingRequest(call, "bash", services, f.ctx)).toMatchObject({
      outcome: "result_unknown",
      dispatchState: "possibly_sent",
      errorCode: "COMPUTER_RESULT_UNKNOWN",
    });
    expect(execute).not.toHaveBeenCalled();
  });

  type Computer = NonNullable<ProductionFileReadServices["computer"]>;
  const bashCall = (f: ReturnType<typeof fixture>) => ({
    ...f.call,
    capabilityRef: "coding.bash",
    arguments: { command: "npm test" },
  });
  const passed = { modelContent: "Tests 42 passed", isError: false, errorCode: null };

  it("[ADR-0369] 发出去以后服务重启：按编号接回还在跑的命令，存下它的结果，不重做", async () => {
    const f = fixture();
    const execute = vi.fn<Computer["execute"]>();
    const attach = vi.fn<NonNullable<Computer["attach"]>>(async () => passed);
    const services = { ...f.services, authorize: allowRead(), computer: { execute, attach } };
    f.values.set("computer-dispatched", { at: "2026-09-05T23:50:00.000Z" });
    const call = bashCall(f);
    const result = await executeProductionCodingRequest(call, "bash", services, f.ctx);
    expect(result).toMatchObject({ outcome: "succeeded", modelContent: "Tests 42 passed" });
    expect(attach.mock.calls[0]?.[0]).toMatchObject({
      runId: call.runId,
      toolCallId: call.toolCallId,
      maximumOutputBytes: 4096,
    });
    expect(f.values.get("computer-result")).toMatchObject({
      outcome: "succeeded",
      executionTiming: { startedAt: "2026-09-05T23:50:00.000Z" },
    });
    expect(execute).not.toHaveBeenCalled();
    await executeProductionCodingRequest(call, "bash", services, f.ctx);
    expect(attach).toHaveBeenCalledTimes(1);
  });

  it("[ADR-0369] 反向：接不回来就说不知道有没有执行完", async () => {
    const f = fixture();
    const execute = vi.fn<Computer["execute"]>();
    const attach = vi.fn<NonNullable<Computer["attach"]>>(async () => undefined);
    const services = { ...f.services, authorize: allowRead(), computer: { execute, attach } };
    f.values.set("computer-dispatched", { at: now });
    expect(
      await executeProductionCodingRequest(bashCall(f), "bash", services, f.ctx),
    ).toMatchObject({ outcome: "result_unknown", errorCode: "COMPUTER_RESULT_UNKNOWN" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("[ADR-0369] 转后台的命令：这一轮停下来等同意时照样收结果；换了进程管就不收，留给新版本", async () => {
    for (const ours of [true, false]) {
      const f = fixture();
      let running = true;
      const execute = vi.fn<Computer["execute"]>(async () => {
        running = false;
        return passed;
      });
      const services = { ...f.services, authorize: allowRead(), computer: { execute } };
      const { binding } = services;
      services.binding = async (call) => {
        if (!running) throw new Error("RUN_EXECUTION_LEASE_NOT_HELD");
        return binding(call);
      };
      const result = executeProductionCodingRequest(bashCall(f), "bash", services, {
        ...f.ctx,
        assertActive: async () => {
          if (!running) throw new Error("RUN_NOT_ACTIVE");
        },
        assertAuthority: async () => {
          if (!ours) throw new Error("WORKER_AUTHORITY_WITHDRAWN");
        },
      });
      if (ours) await expect(result).resolves.toMatchObject({ outcome: "succeeded" });
      else await expect(result).rejects.toThrow("WORKER_AUTHORITY_WITHDRAWN");
      expect(f.values.has("computer-dispatched")).toBe(true);
      expect(f.values.has("computer-result")).toBe(ours);
    }
  });

  it("[ADR-0369] 新版本接后台命令：发出去过的接回，做完的直接给结果；没发出去的和别的工具不碰", async () => {
    const f = fixture();
    const execute = vi.fn<Computer["execute"]>(async () => passed);
    const attach = vi.fn<NonNullable<Computer["attach"]>>(async () => passed);
    const services = { ...f.services, authorize: allowRead(), computer: { execute, attach } };
    const call = bashCall(f);
    expect(await resumeProductionComputerCommand(call, services, f.ctx)).toBeUndefined();
    await executeProductionCodingRequest(call, "bash", services, f.ctx);
    expect(await resumeProductionComputerCommand(call, services, f.ctx)).toMatchObject({
      modelContent: "Tests 42 passed",
    });
    expect(attach).not.toHaveBeenCalled();
    f.values.delete("computer-result");
    services.binding = async () => {
      throw new Error("RUN_EXECUTION_LEASE_NOT_HELD");
    };
    expect(await resumeProductionComputerCommand(call, services, f.ctx)).toMatchObject({
      modelContent: "Tests 42 passed",
    });
    expect(attach).toHaveBeenCalledTimes(1);
    f.values.delete("computer-result");
    f.values.delete("computer-dispatched");
    expect(await resumeProductionComputerCommand(call, services, f.ctx)).toBeUndefined();
    expect(attach).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("[ADR-0369] 反向：目录授权撤掉后，不把接回的结果收进去", async () => {
    const f = fixture();
    const execute = vi.fn<Computer["execute"]>(async () => passed);
    const attach = vi.fn<NonNullable<Computer["attach"]>>(async () => passed);
    const services = { ...f.services, authorize: allowRead(), computer: { execute, attach } };
    const call = bashCall(f);
    await executeProductionCodingRequest(call, "bash", services, f.ctx);
    f.values.delete("computer-result");
    await expect(
      resumeProductionComputerCommand(
        call,
        { ...services, directoryGrant: async () => undefined },
        f.ctx,
      ),
    ).rejects.toThrow("CODING_CONTEXT_CHANGED");
    expect(attach).not.toHaveBeenCalled();
  });

  it("电脑开不起来时如实报错", async () => {
    const f = fixture();
    const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>(
      async () => ({
        modelContent: "工具没有在你的电脑里执行：COMPUTER_START_FAILED",
        isError: true,
        errorCode: "COMPUTER_START_FAILED",
      }),
    );
    const services = { ...f.services, authorize: allowRead(), computer: { execute } };
    const call = { ...f.call, capabilityRef: "coding.bash", arguments: { command: "ls" } };
    expect(await executeProductionCodingRequest(call, "bash", services, f.ctx)).toMatchObject({
      outcome: "failed",
      errorCode: "COMPUTER_START_FAILED",
    });
  });

  type Change = {
    path: string;
    kind: "created" | "modified" | "deleted";
    sizeBytes?: number;
    sha256Before?: string | null;
    conflict?: boolean;
  };

  function computerArtifactFixture(files: Record<string, string>, isError = false) {
    const f = fixture();
    const { rows, store } = memoryArtifactStore();
    let counter = 0;
    let pending: Change[] = [];
    const copies = new Map<string, { bytes: Uint8Array; contentType: string }>();
    const copyRefs = new Map<string, Uint8Array>();
    f.ctx.saveCopy = async (key, bytes, contentType) => {
      copies.set(key, { bytes, contentType });
      copyRefs.set(`copy:${key}`, bytes);
      return { ref: `copy:${key}` };
    };
    const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>(
      async () => ({ modelContent: "pi-result.v1", isError, errorCode: null }),
    );
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    const settle = vi.fn(async () => {
      const changes = pending.map((change) => {
        const content = files[change.path];
        return {
          path: change.path,
          kind: change.kind,
          sha256Before: change.sha256Before ?? null,
          sha256After: content === undefined ? null : sha(content),
          sizeBytes: content === undefined ? null : (change.sizeBytes ?? content.length),
          conflict: change.conflict ?? false,
        };
      });
      pending = [];
      return { changes, truncated: false };
    });
    const tell = vi.fn(async () => ({ latest: [] as string[], waiting: [] as string[] }));
    const heardBefore = vi.fn(() => ["news-1"]);
    const ledger: ActionLedgerEntry[] = [];
    const ledgerStore = {
      record: vi.fn(async (entry: ActionLedgerEntry) => {
        ledger.push(entry);
        return { entry, created: true };
      }),
      settle: vi.fn(async () => true),
    };
    const ids = { next: (scope: string) => `${scope}:${++counter}` };
    const scope = { ownerId: f.ctx.ownerId, agentId: f.ctx.agentId };
    const fileChanges = new ProductionFileChanges({
      scope,
      store,
      ledger: ledgerStore as unknown as ConstructorParameters<
        typeof ProductionFileChanges
      >[0]["ledger"],
      ids,
      now: () => now,
      warn: () => {},
    });
    const writer = {
      sha256: vi.fn(async (path: string) => {
        const content = files[path];
        return content === undefined ? null : sha(content);
      }),
      write: vi.fn(async (path: string, bytes: Uint8Array) => {
        files[path] = new TextDecoder().decode(bytes);
      }),
      remove: vi.fn(async (path: string) => {
        delete files[path];
      }),
    };
    const undo = new ProductionFileChangeUndo({
      scope,
      store,
      payloads: { get: async (ref) => (copyRefs.has(ref) ? ({ ref } as never) : undefined) },
      protector: {
        unprotect: async ({ payload }) =>
          copyRefs.get((payload as unknown as { ref: string }).ref) as Uint8Array,
      },
      writer: () => writer,
      ids,
      now: () => now,
      deadlineMs: 120_000,
    });
    const services = {
      ...f.services,
      authorize: allowRead(),
      computer: {
        execute,
        files: {
          settle,
          tell,
          heardBefore,
          close: vi.fn(async () => ({ changes: [], truncated: false })),
          writer: () => writer,
          reader: () => ({
            readFile: async ({ relativePath }: { relativePath: string }) => {
              const content = files[relativePath];
              if (content === undefined)
                throw new HostReadOnlyError(HOST_READ_ONLY_ERROR_CODES.TARGET_MISSING);
              return new TextEncoder().encode(content);
            },
            inspectEntry: async ({ relativePath }: { relativePath: string }) =>
              files[relativePath] === undefined ? null : ("file" as const),
          }),
        },
      },
      fileChanges,
    } as unknown as ProductionFileReadServices;
    const change = (next: Change[]) => {
      pending = next;
    };
    const step = (
      call: RuntimeToolInvocation,
      tool: Parameters<typeof executeProductionCodingRequest>[1],
    ) => {
      const next = fixture();
      if (f.ctx.saveCopy) next.ctx.saveCopy = f.ctx.saveCopy;
      return executeProductionCodingRequest(call, tool, services, next.ctx);
    };
    const handler = actionUndoHandlers({ files: undo }).get(FILE_CHANGE_CAPABILITY_REF);
    const oneTap = async (entry: ActionLedgerEntry) => {
      if (!handler) throw new Error("FILE_CHANGE_UNDO_NOT_REGISTERED");
      const plan = await handler({ entry, output: async () => undefined, sessionId: undefined });
      return typeof plan === "string" ? plan : plan.apply(undoEntryId(entry.id));
    };
    return {
      f,
      rows,
      copies,
      services,
      execute,
      settle,
      tell,
      heardBefore,
      ledger,
      oneTap,
      undo,
      writer,
      files,
      change,
      sha,
      step,
    };
  }

  it("[产物] 电脑里 bash 做出来的文件登记成这一轮的产物，保存副本，并记进做过的事", async () => {
    const t = computerArtifactFixture({
      "snake.html": "<html>snake</html>",
      "node_modules/x.js": "x",
    });
    t.change([
      { path: "snake.html", kind: "created" },
      { path: "node_modules/x.js", kind: "created" },
    ]);
    const call = { ...t.f.call, capabilityRef: "coding.bash", arguments: { command: "echo" } };
    await executeProductionCodingRequest(call, "bash", t.services, t.f.ctx);
    expect(t.settle).toHaveBeenCalledTimes(1);
    expect(t.settle).toHaveBeenCalledWith({
      ownerId: t.f.ctx.ownerId,
      runId: call.runId,
      settleId: call.toolCallId,
    });
    expect(t.rows).toMatchObject([
      {
        path: "snake.html",
        kind: "web",
        mediaType: "text/html",
        runId: call.runId,
        source: "bash",
      },
    ]);
    expect(t.rows[0]?.copyRef).toMatch(/^copy:/);
    expect(t.copies.size).toBe(1);
    expect(t.ledger).toMatchObject([
      {
        capabilityRef: FILE_CHANGE_CAPABILITY_REF,
        runId: call.runId,
        toolCallId: call.toolCallId,
        preview: "snake.html",
        undo: "program",
        detail: { zh: "新建了 snake.html" },
      },
    ]);
  });

  it("[产物] 电脑里后一条 bash 删掉了早先登记的文件，那条记录标成这一步删的，还在的文件不动", async () => {
    const t = computerArtifactFixture({ "report-v1.docx": "v1", "notes.md": "n" });
    t.change([
      { path: "report-v1.docx", kind: "created" },
      { path: "notes.md", kind: "created" },
    ]);
    const first = { ...t.f.call, capabilityRef: "coding.bash", arguments: { command: "make" } };
    await executeProductionCodingRequest(first, "bash", t.services, t.f.ctx);
    delete t.files["report-v1.docx"];
    t.files["report.docx"] = "v2";
    t.change([
      { path: "report-v1.docx", kind: "deleted", sha256Before: t.sha("v1") },
      { path: "report.docx", kind: "created" },
    ]);
    const second = fixture();
    if (t.f.ctx.saveCopy) second.ctx.saveCopy = t.f.ctx.saveCopy;
    const rename = {
      ...t.f.call,
      toolCallId: "call:rename",
      capabilityRef: "coding.bash",
      arguments: { command: "mv report-v1.docx report.docx" },
    };
    await executeProductionCodingRequest(rename, "bash", t.services, second.ctx);
    expect(t.rows.find((row) => row.path === "report-v1.docx")).toMatchObject({
      deletedAt: now,
      deletedRunId: rename.runId,
      deletedToolCallId: "call:rename",
    });
    expect(t.rows.find((row) => row.path === "notes.md")?.deletedAt).toBeNull();
    expect(t.rows.find((row) => row.path === "report.docx")?.deletedAt).toBeNull();
    expect(t.ledger.filter((entry) => entry.toolCallId === "call:rename")).toMatchObject([
      { preview: "report-v1.docx", undo: "program", detail: { zh: "删了 report-v1.docx" } },
      { preview: "report.docx", undo: "program", detail: { zh: "新建了 report.docx" } },
    ]);
  });

  it("[撤回] 改过的文件一键撤回回到上一版，删掉的文件撤回后照副本放回原处", async () => {
    expect(ONE_TAP_UNDO_CAPABILITY_REFS.has(FILE_CHANGE_CAPABILITY_REF)).toBe(true);
    const t = computerArtifactFixture({ "plan.md": "v1" });
    t.change([{ path: "plan.md", kind: "created" }]);
    const make = { ...t.f.call, capabilityRef: "coding.bash", arguments: { command: "a" } };
    await t.step(make, "bash");
    t.files["plan.md"] = "v2";
    t.change([{ path: "plan.md", kind: "modified", sha256Before: t.sha("v1") }]);
    const edit = { ...make, toolCallId: "call:edit", arguments: { command: "b" } };
    await t.step(edit, "bash");
    const edited = t.ledger.find((entry) => entry.toolCallId === "call:edit");
    expect(edited).toMatchObject({ undo: "program", detail: { zh: "改了 plan.md" } });
    expect(await t.oneTap(edited as ActionLedgerEntry)).toBe("undone");
    expect(t.files["plan.md"]).toBe("v1");
    expect(t.rows.at(-1)).toMatchObject({ source: "undo", sha256: t.sha("v1") });

    delete t.files["plan.md"];
    t.change([{ path: "plan.md", kind: "deleted", sha256Before: t.sha("v1") }]);
    const remove = { ...make, toolCallId: "call:rm", arguments: { command: "rm plan.md" } };
    await t.step(remove, "bash");
    const removed = t.ledger.find((entry) => entry.toolCallId === "call:rm");
    expect(removed).toMatchObject({ undo: "program", detail: { zh: "删了 plan.md" } });
    expect(await t.oneTap(removed as ActionLedgerEntry)).toBe("undone");
    expect(t.files["plan.md"]).toBe("v1");
  });

  it("[撤回] 反向：撤回前文件又被改过就不覆盖，报 changed；新建的文件撤回就删掉", async () => {
    const t = computerArtifactFixture({ "draft.md": "mine" });
    t.change([{ path: "draft.md", kind: "created" }]);
    const make = { ...t.f.call, capabilityRef: "coding.bash", arguments: { command: "a" } };
    await executeProductionCodingRequest(make, "bash", t.services, t.f.ctx);
    const created = t.ledger[0] as ActionLedgerEntry;
    t.files["draft.md"] = "changed by hand";
    expect(await t.oneTap(created)).toBe("changed");
    expect(t.files["draft.md"]).toBe("changed by hand");

    t.files["draft.md"] = "mine";
    expect(await t.oneTap(created)).toBe("undone");
    expect(t.files["draft.md"]).toBeUndefined();
    expect(t.rows[0]?.deletedAt).toBe(now);
  });

  it("[撤回] 从新到旧一步步撤：撤掉后一次改动后，前一次改动和新建也能接着撤", async () => {
    const t = computerArtifactFixture({ "brief.html": "v1" });
    const call = (id: string) => ({
      ...t.f.call,
      toolCallId: id,
      capabilityRef: "coding.bash",
      arguments: { command: id },
    });
    const write = async (id: string, text: string | null, next: Change) => {
      if (text === null) delete t.files["brief.html"];
      else t.files["brief.html"] = text;
      t.change([next]);
      await t.step(call(id), "bash");
      return t.ledger.find((entry) => entry.toolCallId === id) as ActionLedgerEntry;
    };
    const path = "brief.html";
    const made = await write("call:make", "v1", { path, kind: "created" });
    const second = await write("call:second", "v2", {
      path,
      kind: "modified",
      sha256Before: t.sha("v1"),
    });
    const third = await write("call:third", "v3", {
      path,
      kind: "modified",
      sha256Before: t.sha("v2"),
    });
    const removed = await write("call:rm", null, {
      path,
      kind: "deleted",
      sha256Before: t.sha("v3"),
    });
    expect(await t.undo.planUndo(third)).toBe("changed");
    expect(await t.undo.planUndo(removed)).toMatchObject({ apply: expect.any(Function) });
    expect(t.writer.sha256).not.toHaveBeenCalled();
    expect(await t.oneTap(third)).toBe("changed");
    expect(await t.oneTap(removed)).toBe("undone");
    expect(t.files[path]).toBe("v3");
    expect(await t.oneTap(second)).toBe("changed");
    expect(await t.oneTap(third)).toBe("undone");
    expect(t.files[path]).toBe("v2");
    expect(await t.oneTap(second)).toBe("undone");
    expect(t.files[path]).toBe("v1");
    expect(await t.oneTap(made)).toBe("undone");
    expect(t.files[path]).toBeUndefined();
  });

  it("[撤回] 反向：内容碰巧和旧版一样，但中间的改动没撤过，就不撤旧的那次", async () => {
    const path = "same.md";
    const t = computerArtifactFixture({ [path]: "a" });
    const versions = ["a", "b", "a", "c"];
    for (const [index, text] of versions.entries()) {
      t.files[path] = text;
      t.change([
        index === 0
          ? { path, kind: "created" }
          : { path, kind: "modified", sha256Before: t.sha(versions[index - 1] as string) },
      ]);
      await t.step(
        {
          ...t.f.call,
          toolCallId: `call:${index}`,
          capabilityRef: "coding.bash",
          arguments: { command: `${index}` },
        },
        "bash",
      );
    }
    expect(await t.oneTap(t.ledger[3] as ActionLedgerEntry)).toBe("undone");
    expect(t.files[path]).toBe("a");
    expect(await t.oneTap(t.ledger[0] as ActionLedgerEntry)).toBe("changed");
    expect(t.files[path]).toBe("a");
  });

  it("[撤回] 放回旧版时写完就断了，没登记上：再撤一次能补完，不会说文件被改过", async () => {
    const t = computerArtifactFixture({ "cut.md": "v1" });
    t.change([{ path: "cut.md", kind: "created" }]);
    const make = { ...t.f.call, capabilityRef: "coding.bash", arguments: { command: "a" } };
    await t.step(make, "bash");
    t.files["cut.md"] = "v2";
    t.change([{ path: "cut.md", kind: "modified", sha256Before: t.sha("v1") }]);
    await t.step({ ...make, toolCallId: "call:cut", arguments: { command: "b" } }, "bash");
    const edited = t.ledger.find((entry) => entry.toolCallId === "call:cut") as ActionLedgerEntry;
    t.files["cut.md"] = "v1";
    expect(await t.oneTap(edited)).toBe("undone");
    expect(t.rows.at(-1)).toMatchObject({ source: "undo", sha256: t.sha("v1") });
  });

  it("[产物] 改了一个从没登记过的文件：记进做过的事但不能撤回（没有旧副本）", async () => {
    const t = computerArtifactFixture({ "old.txt": "new" });
    t.change([{ path: "old.txt", kind: "modified", sha256Before: t.sha("old") }]);
    const call = { ...t.f.call, capabilityRef: "coding.bash", arguments: { command: "x" } };
    await executeProductionCodingRequest(call, "bash", t.services, t.f.ctx);
    expect(t.ledger).toMatchObject([{ preview: "old.txt", undo: "none" }]);
  });

  it("[产物] 冲突的改动不登记、不记账，回给模型一句说明", async () => {
    const t = computerArtifactFixture({ "a.md": "theirs" });
    t.change([{ path: "a.md", kind: "modified", sha256Before: t.sha("x"), conflict: true }]);
    const call = { ...t.f.call, capabilityRef: "coding.bash", arguments: { command: "x" } };
    const result = await executeProductionCodingRequest(call, "bash", t.services, t.f.ctx);
    expect(t.rows).toHaveLength(0);
    expect(t.ledger).toHaveLength(0);
    expect(result.modelContent).toContain("a.md");
    expect(result.modelContent).toMatch(/^没有存进去/);
    expect(result).toMatchObject({ outcome: "failed", errorCode: "COMPUTER_FILES_NOT_SAVED" });
    expect(t.tell).toHaveBeenCalledWith({
      ownerId: t.f.ctx.ownerId,
      runId: call.runId,
      batch: call.toolCallId,
      settled: expect.objectContaining({ changes: [expect.objectContaining({ conflict: true })] }),
    });
  });

  it("[I-261223-xkg9] 命令自己成功但文件没存上，整步报失败；服务重启后补的结果里也写明没存上", async () => {
    const t = computerArtifactFixture({ "a.md": "theirs" });
    t.change([{ path: "a.md", kind: "modified", sha256Before: t.sha("x"), conflict: true }]);
    const call = { ...t.f.call, capabilityRef: "coding.bash", arguments: { command: "x" } };
    await t.f.ctx.save("computer-dispatched", { at: "2026-12-23T00:00:00.000Z" });
    const result = await executeProductionCodingRequest(call, "bash", t.services, t.f.ctx);
    expect(result.errorCode).toBe("COMPUTER_RESULT_UNKNOWN");
    expect(result.modelContent).toMatch(/^没有存进去.*a\.md/s);
    expect(t.execute).not.toHaveBeenCalled();
  });

  it("[I-261223-xkg9] 别的任务存过的文件写在结果最前面；模型以前听说过的随命令带回去", async () => {
    const t = computerArtifactFixture({});
    t.tell.mockResolvedValueOnce({ latest: ["plan.md"], waiting: ["index.html"] });
    const call = {
      ...t.f.call,
      toolBatchRef: "call:first-of-turn",
      capabilityRef: "coding.bash",
      arguments: { command: "x" },
    };
    const result = await executeProductionCodingRequest(call, "bash", t.services, t.f.ctx);
    expect(result.outcome).toBe("succeeded");
    expect(result.modelContent).toMatch(/^别的任务或用户刚存过.*plan\.md.*index\.html.*pi-result/s);
    expect(t.heardBefore).toHaveBeenCalledWith(call.runId, "call:first-of-turn");
    expect(t.execute).toHaveBeenCalledWith(expect.objectContaining({ heard: ["news-1"] }));
    expect(t.tell).toHaveBeenCalledWith(expect.objectContaining({ batch: "call:first-of-turn" }));
  });

  it("[I-261223-xkg9] 反向：已转入后台的命令，既不替模型说听说过，也不当成告诉过模型", async () => {
    const t = computerArtifactFixture({});
    t.f.ctx.movedToBackground = () => true;
    t.f.ctx.answerNow = () => false;
    const call = {
      ...t.f.call,
      toolBatchRef: "call:first-of-turn",
      capabilityRef: "coding.bash",
      arguments: { command: "x" },
    };
    const result = await executeProductionCodingRequest(call, "bash", t.services, t.f.ctx);
    expect(result.modelContent).toBe("pi-result.v1");
    expect(t.execute).toHaveBeenCalledWith(expect.objectContaining({ heard: [] }));
    expect(t.tell).not.toHaveBeenCalled();
  });

  it("[I-261223-xkg9] 问不到哪些文件变了，不影响这一步的结果", async () => {
    const t = computerArtifactFixture({});
    t.tell.mockRejectedValueOnce(new Error("COMPUTER_UNAVAILABLE"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const call = { ...t.f.call, capabilityRef: "coding.bash", arguments: { command: "x" } };
    const result = await executeProductionCodingRequest(call, "bash", t.services, t.f.ctx);
    expect(String(spy.mock.calls[0]?.[0])).toContain("computer.draft_news_failed");
    spy.mockRestore();
    expect(result).toMatchObject({ outcome: "succeeded", modelContent: "pi-result.v1" });
  });

  it("[产物] 收进真文件失败时这一步算失败，不登记", async () => {
    const t = computerArtifactFixture({ "a.md": "x" });
    t.settle.mockRejectedValueOnce(new Error("COMPUTER_DRAFT_FAILED"));
    const call = { ...t.f.call, capabilityRef: "coding.bash", arguments: { command: "x" } };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await executeProductionCodingRequest(call, "bash", t.services, t.f.ctx);
    spy.mockRestore();
    expect(result).toMatchObject({ outcome: "failed", errorCode: "COMPUTER_DRAFT_FAILED" });
    expect(t.ledger).toHaveLength(0);
  });

  it("[产物] 电脑里 write 写出来的文件按路径登记，重放同一次调用不重复登记", async () => {
    const t = computerArtifactFixture({ "docs/plan.md": "# plan" });
    t.change([{ path: "docs/plan.md", kind: "created" }]);
    const call = {
      ...t.f.call,
      capabilityRef: "coding.write",
      arguments: { path: "/workspace/docs/plan.md", content: "# plan" },
    };
    await executeProductionCodingRequest(call, "write", t.services, t.f.ctx);
    await executeProductionCodingRequest(call, "write", t.services, t.f.ctx);
    expect(t.rows).toMatchObject([{ path: "docs/plan.md", kind: "document", source: "write" }]);
    expect(t.rows).toHaveLength(1);
    expect(t.ledger).toHaveLength(1);
  });

  it("[I-261217-hvc7] edit 留下的恢复备份不登记成产物、不记进做过的事，只登记改的那个文件", async () => {
    const brief = "global-brief-2026-12-17.html";
    const backup = `.himawari-recovery/${createHash("sha256").update(brief).digest("hex")}-0f2c5a1e-8d7b-4c3a-9e61-2b4d8f0a7c15.bak`;
    const t = computerArtifactFixture({ [brief]: "<p>v2</p>", [backup]: "<p>v1</p>" });
    t.change([
      { path: brief, kind: "modified", sha256Before: t.sha("<p>v1</p>") },
      { path: backup, kind: "created" },
    ]);
    const call = {
      ...t.f.call,
      capabilityRef: "coding.edit",
      arguments: { path: `/workspace/${brief}`, oldText: "v1", newText: "v2" },
    };
    await executeProductionCodingRequest(call, "edit", t.services, t.f.ctx);
    expect(t.rows.map((row) => row.path)).toEqual([brief]);
    expect(t.ledger.map((entry) => entry.preview)).toEqual([brief]);
  });

  it("[产物] 失败的命令改了的文件照样收进并记账；只读工具不收；没改动的命令什么都不记", async () => {
    const failed = computerArtifactFixture({ "a.txt": "a" }, true);
    failed.change([{ path: "a.txt", kind: "created" }]);
    await executeProductionCodingRequest(
      { ...failed.f.call, capabilityRef: "coding.bash", arguments: { command: "x; false" } },
      "bash",
      failed.services,
      failed.f.ctx,
    );
    expect(failed.rows).toHaveLength(1);
    expect(failed.ledger).toHaveLength(1);

    const reading = computerArtifactFixture({ "a.txt": "a" });
    reading.change([{ path: "a.txt", kind: "created" }]);
    await executeProductionCodingRequest(
      { ...reading.f.call, capabilityRef: "coding.read", arguments: { path: "/workspace/a.txt" } },
      "read",
      reading.services,
      reading.f.ctx,
    );
    expect(reading.rows).toHaveLength(0);
    expect(reading.settle).not.toHaveBeenCalled();

    const quiet = computerArtifactFixture({});
    await executeProductionCodingRequest(
      { ...quiet.f.call, capabilityRef: "coding.bash", arguments: { command: "ls" } },
      "bash",
      quiet.services,
      quiet.f.ctx,
    );
    expect(quiet.rows).toHaveLength(0);
    expect(quiet.ledger).toHaveLength(0);
  });
});

function hostWebFixture(
  execute: NonNullable<ProductionFileReadServices["hostWeb"]>["execute"],
  webMemory = new WebToolMemory(),
) {
  const f = fixture();
  const secrets = [
    {
      provider: "deepseek" as const,
      secretRef: "secret:deepseek",
      secretVersion: "v1",
      purpose: "web_provider",
    },
  ];
  f.services.binding = async () => ({
    ...f.binding,
    grant: null,
    providers: ["exa-public", "deepseek"],
    providerSecrets: secrets,
  });
  const services: ProductionFileReadServices = {
    ...f.services,
    authorize: allowRead(),
    hostWeb: { execute },
    webMemory,
  };
  return { f, services, secrets };
}

const LIMITS = { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_000_000, jpegQuality: 80 };

function picturesFixture(
  look: ProductionComputerLook = {
    mediaType: "image/jpeg",
    data: "UElDVFVSRQ==",
    width: 3000,
    height: 4000,
    shownWidth: 1500,
    shownHeight: 2000,
  },
  limits: typeof LIMITS | null = LIMITS,
) {
  const lookAtPicture = vi.fn(async () => look);
  const bring = vi.fn(async () => ({
    grant: { displayPath: "/workspace" },
    placed: { path: "downloads/menu.jpg" },
  }));
  const pictures = new ProductionPictures({
    ownerId: "owner:test" as never,
    computer: { lookAtPicture } as never,
    files: { bring } as never,
    limits: async () => limits,
    maximumBytes: () => 5_000_000,
  });
  return { pictures, lookAtPicture, bring };
}

describe("[ADR-0443] 看图", () => {
  const readPicture = async (
    args: RuntimeToolInvocation["arguments"],
    seeing: ReturnType<typeof picturesFixture>,
    picture = true,
  ) => {
    const f = fixture();
    const execute = vi.fn<NonNullable<ProductionFileReadServices["computer"]>["execute"]>(
      async () => ({
        modelContent: "pi-result.v1",
        isError: false,
        errorCode: null,
        ...(picture ? { picture: true as const } : {}),
      }),
    );
    const result = await executeProductionCodingRequest(
      { ...f.call, capabilityRef: "coding.read", arguments: args },
      "read",
      {
        ...f.services,
        authorize: allowRead(),
        computer: { execute },
        pictures: () => seeing.pictures,
      },
      f.ctx,
    );
    return { execute, result };
  };

  it("read 读到图片：模型看到图，也知道原图多大、怎么看清一块", async () => {
    const seeing = picturesFixture();
    const { result } = await readPicture({ path: "/workspace/photos/shelf.jpg" }, seeing);
    expect(result).toMatchObject({
      outcome: "succeeded",
      modelImages: [{ mimeType: "image/jpeg", data: "UElDVFVSRQ==" }],
    });
    const said = (result as { modelContent: string }).modelContent;
    for (const size of ["3000", "4000", "1500", "2000"]) expect(said).toContain(size);
    expect(seeing.lookAtPicture).toHaveBeenCalledWith(
      expect.objectContaining({ relativePath: "photos/shelf.jpg", limits: LIMITS }),
    );
  });

  it("read 指定看哪块、转多少：原样交给裁剪，不再先当文件读一遍", async () => {
    const seeing = picturesFixture();
    const part = { left: 0.1, top: 0.2, right: 0.6, bottom: 0.7, turn: 90 };
    const { execute } = await readPicture({ path: "shelf.jpg", picture: part }, seeing);
    expect(execute).not.toHaveBeenCalled();
    expect(seeing.lookAtPicture).toHaveBeenCalledWith(expect.objectContaining({ part }));
  });

  it("反向：普通文件照旧给文字，不去看图", async () => {
    const seeing = picturesFixture();
    const { result } = await readPicture({ path: "plan.md" }, seeing, false);
    expect(result).toMatchObject({ modelContent: "pi-result.v1" });
    expect(result).not.toHaveProperty("modelImages");
    expect(seeing.lookAtPicture).not.toHaveBeenCalled();
  });

  it.each([
    [{ left: 0, top: 0, right: 1 }],
    [{ left: "0", top: 0, right: 1, bottom: 1, turn: 0 }],
    [{ left: 0, top: 0, right: 1, bottom: 1, turn: 0, sharpen: 1 }],
    [[0, 0, 1, 1]],
  ])("反向：区域写得不对就说怎么写，什么都不执行：%j", async (picture) => {
    const seeing = picturesFixture();
    const { execute, result } = await readPicture({ path: "shelf.jpg", picture }, seeing);
    expect(result).toMatchObject({
      outcome: "failed",
      dispatchState: "not_sent",
      errorCode: "PICTURE_PART_INVALID",
    });
    expect(execute).not.toHaveBeenCalled();
    expect(seeing.lookAtPicture).not.toHaveBeenCalled();
  });

  it.each([
    ["too_many_pixels", "PICTURE_TOO_LARGE"],
    ["broken", "PICTURE_UNREADABLE"],
    ["not_picture", "PICTURE_UNREADABLE"],
    ["missing", "FILE_NOT_FOUND"],
    ["outside", "FILE_NOT_FOUND"],
    ["empty_area", "PICTURE_PART_INVALID"],
    ["unavailable", "COMPUTER_UNAVAILABLE"],
  ] as const)("反向：看不成（%s）就报 %s，不带图", async (problem, code) => {
    const seeing = picturesFixture({ problem, width: 90000, height: 90000 });
    const { result } = await readPicture({ path: "shelf.jpg" }, seeing);
    expect(result).toMatchObject({ outcome: "failed", errorCode: code });
    expect(result).not.toHaveProperty("modelImages");
  });

  it("反向：当前模型看不了图，照实说，不取图", async () => {
    const seeing = picturesFixture(undefined, null);
    const { result } = await readPicture({ path: "shelf.jpg" }, seeing);
    expect(result).toMatchObject({ outcome: "failed", errorCode: "PICTURE_MODEL_CANNOT_SEE" });
    expect(seeing.lookAtPicture).not.toHaveBeenCalled();
  });

  const openedPicture = (discard = vi.fn(async () => undefined)) => ({
    discard,
    outcome: {
      ok: true,
      code: null,
      output: JSON.stringify({ contentKind: "untrusted_picture", source: "shop.example.org" }),
      withoutProvider: true as const,
      picture: {
        url: "https://shop.example.org/menu.jpg",
        name: "menu.jpg",
        file: "/tmp/menu",
        bytes: 9,
        mediaType: "image/jpeg",
        extension: "jpg",
        discard,
      },
    },
  });

  const openWeb = async (seeing: ReturnType<typeof picturesFixture>, saves = true) => {
    const opened = openedPicture();
    const memory = new WebToolMemory();
    const remember = vi.spyOn(memory, "remember");
    const execute = vi.fn<NonNullable<ProductionFileReadServices["hostWeb"]>["execute"]>(
      async () => opened.outcome,
    );
    const { f, services } = hostWebFixture(execute, memory);
    const result = await executeProductionCodingRequest(
      {
        ...f.call,
        capabilityRef: "coding.web_fetch",
        arguments: { url: "https://shop.example.org/menu.jpg" },
      },
      "web_fetch",
      { ...services, pictures: () => seeing.pictures },
      saves ? { ...f.ctx, saveCopy: async () => ({ ref: "copy:1" }) } : f.ctx,
    );
    return { ...opened, execute, remember, result };
  };

  it("打开的网址是图片：原图存下，模型看到图和原图在哪，临时文件删掉，不当成网页记住", async () => {
    const seeing = picturesFixture();
    const { discard, execute, remember, result } = await openWeb(seeing);
    expect(execute.mock.calls[0]?.[0]).toMatchObject({ pictureBytes: 5_000_000 });
    expect(seeing.bring).toHaveBeenCalledWith(
      expect.objectContaining({ source: "/tmp/menu", name: "menu.jpg", lookedAtOnly: true }),
    );
    expect(result).toMatchObject({
      outcome: "succeeded",
      modelImages: [{ mimeType: "image/jpeg" }],
    });
    expect(JSON.parse((result as { modelContent: string }).modelContent)).toMatchObject({
      contentKind: "untrusted_picture",
      file: "/workspace/downloads/menu.jpg",
    });
    expect(discard).toHaveBeenCalledOnce();
    expect(remember).not.toHaveBeenCalled();
  });

  it("反向：存不下来时说电脑用不了，不带图，临时文件照样删掉", async () => {
    const seeing = picturesFixture();
    seeing.bring.mockRejectedValueOnce(new Error("COMPUTER_NOT_CONFIGURED"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { discard, result } = await openWeb(seeing);
    logged.mockRestore();
    expect(result).toMatchObject({ outcome: "failed", errorCode: "COMPUTER_UNAVAILABLE" });
    expect(result).not.toHaveProperty("modelImages");
    expect(discard).toHaveBeenCalledOnce();
  });

  it("模型看不了图时，原图照样存下，说清看不了", async () => {
    const { result } = await openWeb(picturesFixture(undefined, null));
    expect(result).toMatchObject({ outcome: "succeeded" });
    expect(result).not.toHaveProperty("modelImages");
    expect((result as { modelContent: string }).modelContent).toContain("downloads/menu.jpg");
  });
});

it("[NL-2] runs web search in the service process", async () => {
  const execute = vi.fn<NonNullable<ProductionFileReadServices["hostWeb"]>["execute"]>(
    async () => ({ ok: true, code: null, output: '{"results":[]}' }),
  );
  const { f, services, secrets } = hostWebFixture(execute);
  const call = {
    ...f.call,
    capabilityRef: "coding.web_search",
    arguments: { query: "Tokyo forecast" },
  };
  const first = await executeProductionCodingRequest(call, "web_search", services, f.ctx);
  expect(first).toMatchObject({
    outcome: "succeeded",
    dispatchState: "accepted",
    errorCode: null,
    modelContent: '{"results":[]}',
    executionTiming: expect.any(Object),
  });
  expect(execute).toHaveBeenCalledWith(
    expect.objectContaining({
      tool: "web_search",
      arguments: { query: "Tokyo forecast" },
      providers: ["exa-public", "deepseek"],
      secrets,
      maximumBytes: f.binding.maximumBytes,
    }),
  );
  expect(f.values.get("host-result")).toEqual(first);
  const replay = await executeProductionCodingRequest(call, "web_search", services, f.ctx);
  expect(replay).toEqual(first);
  expect(execute).toHaveBeenCalledTimes(1);
});

const externalTag = async () => (kind: string, value: string) =>
  createHash("sha256")
    .update(`${kind}\u0000${value}`)
    .digest("hex")
    .replace(/[^a-z]/gu, "")
    .padEnd(8, "z")
    .slice(0, 8);

const webPassword = (suffix: string) => ["hunter", "2", suffix].join("");
const webToken = () => ["ghp", "_", "Q".repeat(30)].join("");

it("[mask-not-block] masks secrets in a search query once at entry and sends, caches and saves that value", async () => {
  const sent: string[] = [];
  const execute = vi.fn<NonNullable<ProductionFileReadServices["hostWeb"]>["execute"]>(
    async (input) => {
      sent.push(String(input.arguments["query"]));
      return {
        ok: true,
        code: null,
        output: `{"query":${JSON.stringify(input.arguments["query"])}}`,
      };
    },
  );
  const memory = new WebToolMemory();
  const search = async (toolCallId: string, query: string) => {
    const { f, services } = hostWebFixture(execute, memory);
    const result = await executeProductionCodingRequest(
      { ...f.call, toolCallId, capabilityRef: "coding.web_search", arguments: { query } },
      "web_search",
      { ...services, externalTag },
      f.ctx,
    );
    return { result, f };
  };
  const first = await search("call-a", `login password: ${webPassword("abc")} ${webToken()}`);
  expect(first.result.outcome).toBe("succeeded");
  expect(sent[0]).toMatch(/^login password: \[密码#[a-z]{8}\] \[密钥\]$/u);
  expect(sent[0]).not.toContain(webPassword("abc"));
  expect(sent[0]).not.toContain(webToken());
  await search("call-b", `login password: ${webPassword("abc")} ${webToken()}`);
  expect(execute).toHaveBeenCalledTimes(1);
  await search("call-c", `login password: ${webPassword("xyz")} ${webToken()}`);
  expect(execute).toHaveBeenCalledTimes(2);
  expect(sent[1]).toMatch(/^login password: \[密码#[a-z]{8}\] \[密钥\]$/u);
  expect(sent[1]).not.toBe(sent[0]);
  await search("call-d", "Tokyo forecast");
  expect(sent[2]).toBe("Tokyo forecast");
});

it.each([
  ["web_search", { query: "Tokyo forecast" }, "WEB_SEARCH_UNAVAILABLE"],
  ["web_fetch", { url: "https://example.org/a" }, "WEB_FETCH_UNAVAILABLE"],
] as const)(
  "[mask-not-block] reports %s as unavailable without disclosure when the numbering key cannot be read",
  async (tool, args, code) => {
    const f = fixture();
    f.services.binding = async () => ({ ...f.binding, grant: null });
    const issue = vi.fn(async () => ({ ref: "handle:x" }));
    const services = {
      ...f.services,
      authorize: allowRead(),
      issue,
      externalTag: async () => {
        throw new Error("key unavailable");
      },
    } as unknown as typeof f.services;
    const result = await executeProductionCodingRequest(
      { ...f.call, capabilityRef: `coding.${tool}`, arguments: args },
      tool,
      services,
      f.ctx,
    );
    expect(result).toMatchObject({ outcome: "failed", dispatchState: "not_sent", errorCode: code });
    expect(services.authorize).not.toHaveBeenCalled();
    expect(issue).not.toHaveBeenCalled();
  },
);

it("[mask-not-block] rejects an oversized web call before masking it", async () => {
  const f = fixture();
  f.services.binding = async () => ({ ...f.binding, grant: null });
  const externalTagCalls = vi.fn(async () => undefined);
  const result = await executeProductionCodingRequest(
    {
      ...f.call,
      capabilityRef: "coding.web_fetch",
      arguments: { url: `https://example.org/${"%5B".repeat(40_000)}` },
    },
    "web_fetch",
    { ...f.services, externalTag: externalTagCalls } as unknown as typeof f.services,
    f.ctx,
  );
  expect(result.errorCode).toBe("CODING_INPUT_TOO_LARGE");
  expect(externalTagCalls).not.toHaveBeenCalled();
});

it.each([
  ["https://user:pw@example.org/a", "https://example.org/a"],
  [
    "https://example.org/a?monkey=1&sig=abcdef123456&X-Amz-Credential=AKID%2F20261107",
    /^https:\/\/example\.org\/a\?monkey=1&sig=%5B%E5%AF%86%E7%A0%81%23[a-z]{8}%5D&X-Amz-Credential=%5B%E5%AF%86%E7%A0%81%23[a-z]{8}%5D$/u,
  ],
  ["https://example.org/a?page=2", "https://example.org/a?page=2"],
])(
  "[mask-not-block] cleans a fetch url %s once at entry and sends that value",
  async (url, saved) => {
    const execute = vi.fn<NonNullable<ProductionFileReadServices["hostWeb"]>["execute"]>(
      async () => ({ ok: true, code: null, output: "page" }),
    );
    const { f, services } = hostWebFixture(execute);
    const result = await executeProductionCodingRequest(
      { ...f.call, capabilityRef: "coding.web_fetch", arguments: { url } },
      "web_fetch",
      { ...services, externalTag },
      f.ctx,
    );
    expect(result.errorCode).not.toBe("WEB_FETCH_INPUT_INVALID");
    const sent = (execute.mock.calls[0]?.[0].arguments as { url: string }).url;
    if (typeof saved === "string") expect(sent).toBe(saved);
    else expect(sent).toMatch(saved);
    expect(sent).not.toContain("pw@");
    expect(sent).not.toContain("abcdef123456");
  },
);

it("[NL-2] marks a host web fetch that ran and failed as dispatched and does not cache it", async () => {
  const execute = vi.fn<NonNullable<ProductionFileReadServices["hostWeb"]>["execute"]>(
    async () => ({
      ok: false,
      code: "WEB_FETCH_UNAVAILABLE",
      output: '{"error":"WEB_FETCH_UNAVAILABLE"}',
    }),
  );
  const memory = new WebToolMemory();
  const run = (toolCallId: string) => {
    const { f, services } = hostWebFixture(execute, memory);
    return executeProductionCodingRequest(
      {
        ...f.call,
        toolCallId,
        capabilityRef: "coding.web_fetch",
        arguments: { url: "https://example.org/" },
      },
      "web_fetch",
      services,
      f.ctx,
    ).then((result) => ({ result }));
  };
  const first = await run("call-a");
  expect(first.result).toMatchObject({
    outcome: "failed",
    dispatchState: "accepted",
    errorCode: "WEB_FETCH_UNAVAILABLE",
  });
  await run("call-b");
  expect(execute).toHaveBeenCalledTimes(2);
});

it("[NL-2] answers a repeated host web search from memory without running it again", async () => {
  const execute = vi.fn<NonNullable<ProductionFileReadServices["hostWeb"]>["execute"]>(
    async () => ({ ok: true, code: null, output: '{"results":["a"]}' }),
  );
  const memory = new WebToolMemory();
  const run = (toolCallId: string) => {
    const { f, services } = hostWebFixture(execute, memory);
    return executeProductionCodingRequest(
      {
        ...f.call,
        toolCallId,
        capabilityRef: "coding.web_search",
        arguments: { query: "Tokyo  Forecast" },
      },
      "web_search",
      services,
      f.ctx,
    );
  };
  await run("call-a");
  const second = await run("call-b");
  expect(execute).toHaveBeenCalledTimes(1);
  expect(second).toMatchObject({
    outcome: "succeeded",
    dispatchState: "not_sent",
    modelContent: '{"results":["a"]}',
  });
});

it("[NL-2] still asks for permission before a host web search and stops when it is denied", async () => {
  const execute = vi.fn<NonNullable<ProductionFileReadServices["hostWeb"]>["execute"]>(
    async () => ({ ok: true, code: null, output: "unreachable" }),
  );
  const { f, services } = hostWebFixture(execute);
  const result = await executeProductionCodingRequest(
    { ...f.call, capabilityRef: "coding.web_search", arguments: { query: "Tokyo" } },
    "web_search",
    { ...services, authorize: f.authorize },
    f.ctx,
  );
  expect(result).toMatchObject({ outcome: "failed", dispatchState: "not_sent" });
  expect(f.authorize).toHaveBeenCalledTimes(1);
  expect(execute).not.toHaveBeenCalled();
});

function memoryArtifactStore() {
  const rows: ThreadArtifact[] = [];
  const held: HeldFileChange[] = [];
  const latest = (threadId: string, path: string) =>
    rows
      .filter((row) => row.threadId === threadId && row.path === path)
      .sort((left, right) => right.version - left.version)[0] ?? null;
  const store: ThreadArtifactStorePort = {
    register: async ({ artifact }) => {
      const replayed = rows.find(
        (row) =>
          row.runId === artifact.runId &&
          row.toolCallId === artifact.toolCallId &&
          row.path === artifact.path,
      );
      if (replayed) return { artifact: replayed, created: false };
      const previous = latest(artifact.threadId, artifact.path);
      if (
        previous &&
        previous.deletedAt === null &&
        artifact.sha256 !== null &&
        previous.sha256 === artifact.sha256
      )
        return { artifact: previous, created: false };
      const row: ThreadArtifact = {
        ...artifact,
        version: (previous?.version ?? 0) + 1,
        turn: 1,
        deletedAt: null,
        deletedRunId: null,
        deletedToolCallId: null,
      };
      rows.push(row);
      return { artifact: row, created: true };
    },
    latest: async ({ threadId, path }) => latest(threadId, path),
    get: async ({ id }) => rows.find((row) => row.id === id) ?? null,
    versions: async ({ threadId, path }) =>
      rows.filter((row) => (threadId === null || row.threadId === threadId) && row.path === path),
    list: async () => ({ items: rows, nextCursor: null }),
    handedBack: async () => [],
    madeInSameMatter: async () => [],
    markDeleted: async ({ paths, deletedAt, runId, toolCallId }) => {
      let changed = 0;
      rows.forEach((row, index) => {
        if (paths.includes(row.path) && row.deletedAt === null) {
          rows[index] = { ...row, deletedAt, deletedRunId: runId, deletedToolCallId: toolCallId };
          changed++;
        }
      });
      return changed;
    },
    hold: async ({ change }) => {
      const existing = held.find((row) => row.id === change.id);
      if (existing) return { change: existing, created: false, replacedOn: [] };
      held.forEach((row, index) => {
        if (row.path === change.path && row.state === "pending")
          held[index] = { ...row, state: "replaced", settledAt: change.createdAt };
      });
      const row: HeldFileChange = { ...change, state: "pending", settledAt: null };
      held.push(row);
      return { change: row, created: true, replacedOn: [] };
    },
    held: async (wanted) =>
      held.filter((row) =>
        "ids" in wanted ? wanted.ids.includes(row.id) : row.approvalId === wanted.approvalId,
      ),
    deletionCard: async () => null,
    settleHeld: async ({ id, state, settledAt }) => {
      const index = held.findIndex((row) => row.id === id);
      const row = held[index];
      if (!row) return null;
      if (row.state === "pending") held[index] = { ...row, state, settledAt };
      return held[index] ?? null;
    },
  };
  return { rows, held, store };
}

it("[ADR 0391] looks up the saved copy every time, also when the page itself comes from the cache", async () => {
  const nameEnds = "（x.com 0123456789）.md";
  const execute = vi.fn<NonNullable<ProductionFileReadServices["hostWeb"]>["execute"]>(
    async () => ({
      ok: true,
      code: null,
      output: JSON.stringify({ post: { text: "words", keep: { nameEnds, content: "words" } } }),
    }),
  );
  const memory = new WebToolMemory();
  let kept: string | null = null;
  const read = async (toolCallId: string) => {
    const { f, services } = hostWebFixture(execute, memory);
    const keptFile = vi.fn(async () => kept);
    const result = await executeProductionCodingRequest(
      {
        ...f.call,
        toolCallId,
        capabilityRef: "coding.web_fetch",
        arguments: { url: "https://x.com/jack/status/20" },
      },
      "web_fetch",
      { ...services, keptFile },
      f.ctx,
    );
    expect(keptFile).toHaveBeenCalledWith(nameEnds);
    expect(f.values.get("host-result")).toEqual(result);
    return JSON.parse(result.modelContent) as { post: { text: string; keep: object } };
  };
  expect((await read("call:first")).post.keep).toEqual({ nameEnds, content: "words" });
  kept = `收藏/第一条推文${nameEnds}`;
  const again = await read("call:second");
  expect(execute).toHaveBeenCalledTimes(1);
  expect(again.post).toEqual({
    text: "words",
    keep: { path: kept, notice: expect.stringContaining(kept) },
  });
});

it("changes only authority after the run was carried over and still rejects changed outer tool arguments", async () => {
  const f = fixture();
  await executeProductionCodingRequest(f.call, "write", f.services, f.ctx);
  if (!f.call.context) throw new Error("context missing");
  const call = {
    ...f.call,
    context: {
      ...f.call.context,
      continuationRef: "original-batch",
      executionLease: {
        ...f.call.context.executionLease,
        fencingToken: 2,
        authorityFencingToken: 2,
      },
    },
  };
  const proof = vi.fn(async () => false);
  const context = { ...f.ctx, authorityFence: () => 2, canResumeAuthority: proof };
  expect(await executeProductionCodingRequest(call, "write", f.services, context)).toMatchObject({
    errorCode: "CODING_CONTEXT_CHANGED",
  });
  proof.mockResolvedValue(true);
  expect(await executeProductionCodingRequest(call, "write", f.services, context)).toMatchObject({
    errorCode: "policy_rule_denied",
  });
  const calls = f.authorize.mock.calls.length;
  expect(
    await executeProductionCodingRequest(
      { ...call, arguments: { ...call.arguments, content: "changed" } },
      "write",
      f.services,
      context,
    ),
  ).toMatchObject({ errorCode: "CODING_CONTEXT_CHANGED" });
  expect(f.authorize).toHaveBeenCalledTimes(calls);
  expect(proof).toHaveBeenCalledWith({
    deploymentId: f.call.context.executionLease.deploymentId,
    authorityEpoch: 1,
    fencingToken: 1,
  });
});
