// biome-ignore-all lint/complexity/useLiteralKeys: mock repository uses dynamic ports
import { existsSync } from "node:fs";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { EXECUTION_UDS_ERROR_CODES, ExecutionUdsError } from "@himawari-agent/platform-node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  runAgentService,
  type StartTenantRuntimeInput,
  startTenantRuntime,
  TENANT_RUNTIME_ERROR_CODES,
} from "../src/service-main.js";

const boundary = vi.hoisted(() => ({
  load: vi.fn(),
  initialize: vi.fn(),
  authorityFile: vi.fn(),
  accountDeletion: vi.fn(),
  closedAccount: vi.fn(),
  persistedAuthority: vi.fn(),
  database: vi.fn(),
  status: vi.fn(),
  open: vi.fn(),
  token: vi.fn(),
  boot: vi.fn(),
  writeBoot: vi.fn(),
  authority: vi.fn(),
  admissionStart: vi.fn(),
  admissionStop: vi.fn(),
  payloadStart: vi.fn(),
  payloadStop: vi.fn(),
  connect: vi.fn(),
  stopWorker: vi.fn(),
  workerReady: vi.fn(),
  checkWorkerReady: vi.fn(),
  recoverJobs: vi.fn(),
  recoverExecutions: vi.fn(),
  fileRead: vi.fn(),
  sandbox: vi.fn(),
  sandboxHost: vi.fn(),
  key: vi.fn(),
  modelComposition: vi.fn(),
  memoryComposition: vi.fn(),
  localEmbedding: vi.fn(),
  http: vi.fn(),
  runs: vi.fn(),
  memoryWorker: vi.fn(),
  durableMemory: vi.fn(),
  memoryRecall: vi.fn(),
  events: [] as string[],
}));
vi.mock("@himawari-agent/platform-node", async (original) => ({
  ...(await original<object>()),
  JsonFileConfigurationPort: class {
    load = boundary.load;
  },
  SystemdCredentialSecretSource: class {
    kind = "systemd-credential";
    productionSuitable = true;
    resolve = boundary.key;
  },
  MacOsKeychainSecretSource: class {
    kind = "macos-keychain";
    productionSuitable = true;
    resolve = boundary.key;
  },
  initializeStateRoot: boundary.initialize,
  readAuthorityFile: boundary.authorityFile,
  readAccountDeletion: boundary.accountDeletion,
  readRestrictedExecutionTokenFile: boundary.token,
  readWorkerServiceBootBinding: boundary.boot,
  writeAgentServiceBootBinding: boundary.writeBoot,
  ExecutionAdmissionUdsServer: class {
    start = boundary.admissionStart;
    stop = boundary.admissionStop;
  },
  PayloadUdsServer: class {
    start = boundary.payloadStart;
    stop = boundary.payloadStop;
  },
}));
vi.mock("@himawari-agent/persistence-sqlite", async (original) => ({
  ...(await original<object>()),
  inspectDeploymentAuthorityReadOnly: boundary.persistedAuthority,
  openQualifiedDatabase: boundary.database,
  readSqliteRuntimeStatus: boundary.status,
  SqliteProductStateRepository: { open: boundary.open },
}));
vi.mock("@himawari-agent/application", async (original) => {
  const actual = await original<typeof import("@himawari-agent/application")>();
  return {
    ...actual,
    DurableMemoryService: class extends actual.DurableMemoryService {
      constructor(options: ConstructorParameters<typeof actual.DurableMemoryService>[0]) {
        super(options);
        boundary.durableMemory(options);
      }
    },
    recoverSandboxJobsAtStartup: boundary.recoverJobs,
    recoverSandboxExecutionsAtStartup: boundary.recoverExecutions,
  };
});
vi.mock("../src/production-memory-recall.js", async (original) => {
  const actual = await original<typeof import("../src/production-memory-recall.js")>();
  return {
    ...actual,
    ProductionMemoryRecall: class extends actual.ProductionMemoryRecall {
      constructor(options: ConstructorParameters<typeof actual.ProductionMemoryRecall>[0]) {
        super(options);
        boundary.memoryRecall(options);
      }
    },
  };
});
vi.mock("../src/production-model-composition.js", () => ({
  createProductionModelCompositionFromConfiguration: boundary.modelComposition,
}));
vi.mock("../src/production-memory-composition.js", () => ({
  createProductionLocalEmbeddingRuntime: boundary.localEmbedding,
  createProductionMemoryCompositionFromConfiguration: boundary.memoryComposition,
}));
vi.mock("../src/closed-account-runtime.js", () => ({
  startClosedAccountRuntime: boundary.closedAccount,
}));
vi.mock("../src/production-http-composition.js", () => ({
  createProductionHttpComposition: boundary.http,
}));
vi.mock("../src/production-run-composition.js", () => ({
  createProductionRunComposition: boundary.runs,
}));
vi.mock("../src/production-memory-worker.js", () => ({
  ProductionMemoryWorker: class {
    constructor(options: unknown) {
      boundary.memoryWorker(options);
    }
    start = async () => {
      boundary.events.push("memory-worker.start");
    };
    stopAccepting = vi.fn();
    drain = vi.fn();
  },
}));
vi.mock("../src/production-authority-lifecycle.js", () => ({
  createProductionAuthorityLifecycle: boundary.authority,
}));
vi.mock("../src/production-execution-client.js", () => ({
  AgentServiceExecutionClient: class {
    start = boundary.connect;
    stop = boundary.stopWorker;
    isReady = boundary.workerReady;
    checkReadiness = boundary.checkWorkerReady;
  },
}));
vi.mock("../src/production-file-read-services.js", () => ({
  createProductionFileReadServices: boundary.fileRead,
}));
vi.mock("../src/production-sandbox-services.js", () => ({
  createProductionSandboxServices: boundary.sandbox,
  prepareSandboxHost: boundary.sandboxHost,
}));

const authority = {
  id: "deployment-entry",
  ownerId: "owner-entry",
  agentId: "agent-entry",
  status: "active",
  transferId: null,
  authorityEpoch: 1,
  fencingToken: 1,
};
let configuration: ReturnType<typeof config>;
let mockListenPort = 43117;
let repository: {
  close: ReturnType<typeof vi.fn>;
  promote: ReturnType<typeof vi.fn>;
  startupRecovery: ReturnType<typeof vi.fn>;
  [key: string]: unknown;
};
let lease: {
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  startAutomaticRenewal: ReturnType<typeof vi.fn>;
  assertActive: ReturnType<typeof vi.fn>;
  isAccepting: ReturnType<typeof vi.fn>;
  authorityFence: ReturnType<typeof vi.fn>;
  authorityLease: ReturnType<typeof vi.fn>;
};
let output: PassThrough, errors: PassThrough, stdout: string, stderr: string;
let signal: (() => void) | undefined;
let exit: Promise<number> | undefined;
function config() {
  const modelDescriptors: Array<{
    ref: string;
    role: string;
    provider: string;
    model?: string;
    version?: string;
    dimensions?: number;
  }> = [
    { ref: "primary", role: "primary", provider: "deterministic" },
    {
      ref: "embedding",
      role: "embedding",
      provider: "deterministic",
      model: "embedding",
      version: "v1",
      dimensions: 16,
    },
  ];
  return {
    deploymentId: authority.id,
    ownerId: authority.ownerId,
    agentId: authority.agentId,
    stateRoot: "/fixture-state",
    runtimeDirectory: "/fixture-state/runtime",
    cacheDirectory: "/fixture-state/cache",
    publicMode: false,
    http: undefined as unknown,
    identity: undefined as unknown,
    runPolicy: undefined as unknown,
    modelDescriptors,
    memory: {
      version: "fixture",
      storagePath: "/fixture-state/memory",
      dimensions: 16,
    },
    secretReferences: [{ ref: "payload-kek", version: "v1", purpose: "payload-encryption" }],
    deadlines: { runMs: 1000, workerRequestMs: 150, providerRequestMs: 1000 },
    concurrency: { totalRuns: 2, foregroundReserved: 1, perCategory: {} },
  };
}
function start() {
  exit = runAgentService(
    [
      "--config",
      "/fixture-config.json",
      "--worker-token-file",
      "/fixture-token.json",
      "--profile",
      "production",
    ],
    output,
    errors,
  );
  return exit;
}
const waitOnTheRealClock = globalThis.setTimeout;
async function until(reached: () => boolean) {
  while (!reached()) {
    await vi.advanceTimersByTimeAsync(50);
    await new Promise<void>((resolve) => waitOnTheRealClock(resolve, 1));
  }
}
async function settle() {
  await vi.advanceTimersByTimeAsync(0);
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  signal = undefined;
  exit = undefined;
  boundary.events = [];
  mockListenPort = 43117;
  configuration = config();
  boundary.load.mockImplementation(async () => configuration);
  output = new PassThrough();
  errors = new PassThrough();
  stdout = "";
  stderr = "";
  output.on("data", (data) => {
    stdout += data.toString();
  });
  errors.on("data", (data) => {
    stderr += data.toString();
  });
  const once = process.once.bind(process);
  vi.spyOn(process, "once").mockImplementation((event, listener) => {
    if (event === "SIGTERM" || event === "SIGINT") {
      signal = listener as () => void;
      return process;
    }
    return once(event, listener);
  });
  boundary.initialize.mockResolvedValue({
    data: "/fixture-state/data",
    runtime: "/fixture-state/runtime",
  });
  boundary.authorityFile.mockResolvedValue(authority);
  boundary.accountDeletion.mockResolvedValue({ closing: null, erasedAt: null });
  boundary.persistedAuthority.mockReturnValue(authority);
  boundary.database.mockReturnValue({ close: vi.fn() });
  boundary.status.mockReturnValue({ quickCheck: "ok", sqliteVersion: "fixture" });
  repository = {
    promote: vi.fn(async () => {
      boundary.events.push("repository.promote");
    }),
    close: vi.fn(async () => {
      boundary.events.push("repository.close");
    }),
    startupRecovery: vi.fn(async () => ({
      unfinishedRunKeys: [],
      pendingApprovalRequestIds: [],
      retryableJobOccurrenceIds: [],
      expiredWorkLeaseOccurrenceIds: [],
      blockedOccurrenceIds: [],
      pendingDeliveryRequestIds: [],
    })),
  };
  for (const key of [
    "deploymentAuthorityPort",
    "authorityLeasePort",
    "sandboxJobJournal",
    "sandboxExecutionJournal",
    "sandboxExecutionPreparations",
    "capabilityInvocationReceiptPort",
    "capabilityInvocationResultPort",
    "memoryIndex",
    "memoryEpisodes",
    "conversationTurns",
    "externalMemoryProposals",
    "mcpMemorySync",
    "mcpOAuth",
    "mcpConnections",
    "proactive",
    "memoryBasis",
    "threadRepository",
    "sensitiveInterceptions",
    "developerMetrics",
    "owed",
  ])
    repository[key] = vi.fn(() => ({}));
  repository["runLogRetention"] = vi.fn(() => ({
    expire: vi.fn(async () => ({
      runs: 0,
      traceEvents: 0,
      artifacts: 0,
      payloads: 0,
      payloadsStillReferenced: 0,
      unregisteredArtifacts: 0,
      more: false,
    })),
    purgeLegacy: vi.fn(async () => ({
      runs: 0,
      artifacts: 0,
      payloads: 0,
      payloadsStillReferenced: 0,
      nextRunId: null,
    })),
  }));
  repository["legacyRunStorage"] = vi.fn(() => ({
    unrecordedSnapshots: vi.fn(async () => []),
    openContinuations: vi.fn(async () => []),
    legacyForkPins: vi.fn(async () => []),
    repointForkPin: vi.fn(async () => false),
  }));
  repository["reclaimFreePages"] = vi.fn(async () => ({ reclaimed: 0, remaining: 0 }));
  repository["modelJobEvents"] = vi.fn(() => ({
    list: vi.fn(async () => []),
    append: vi.fn(async () => undefined),
  }));
  repository["modelAvailability"] = vi.fn(() => ({
    list: vi.fn(async () => []),
    record: vi.fn(async () => undefined),
    clear: vi.fn(async () => false),
  }));
  repository["ownerTimeZones"] = vi.fn(() => ({
    changes: vi.fn(async () => []),
    seed: vi.fn(async () => null),
    report: vi.fn(async () => ({ change: null, previous: null })),
  }));
  boundary.open.mockResolvedValue(repository);
  lease = {
    start: vi.fn(async () => {
      boundary.events.push("authority.start");
    }),
    stop: vi.fn(async () => {
      boundary.events.push("authority.stop");
    }),
    startAutomaticRenewal: vi.fn(),
    assertActive: vi.fn(),
    isAccepting: vi.fn(() => true),
    authorityFence: vi.fn(() => ({
      deploymentId: authority.id,
      authorityEpoch: 1,
      fencingToken: 1,
    })),
    authorityLease: vi.fn(() => ({ leaseId: "lease-entry", fencingToken: 1 })),
  };
  boundary.authority.mockReturnValue(lease);
  boundary.token.mockResolvedValue({
    tokenRef: "worker-credential",
    tokenValue: "synthetic-component-value",
  });
  boundary.boot.mockResolvedValue({
    ...authority,
    deploymentId: authority.id,
    workerInstanceId: `execution-worker:${authority.id}`,
    workerBootId: "worker-boot",
  });
  boundary.admissionStart.mockImplementation(async () => {
    boundary.events.push("admission.start");
  });
  boundary.payloadStart.mockImplementation(async () => {
    boundary.events.push("payload.start");
  });
  boundary.admissionStop.mockImplementation(async () => {
    boundary.events.push("admission.stop");
  });
  boundary.payloadStop.mockImplementation(async () => {
    boundary.events.push("payload.stop");
  });
  boundary.stopWorker.mockImplementation(() => {
    boundary.events.push("worker.stop");
  });
  boundary.connect.mockResolvedValue({
    payload: { ready: true, selectedSchemaVersion: "execution.v2" },
  });
  boundary.workerReady.mockReturnValue(true);
  boundary.checkWorkerReady.mockResolvedValue(true);
  boundary.key.mockResolvedValue(new Uint8Array(32).fill(3));
  boundary.fileRead.mockReturnValue({});
  boundary.sandbox.mockResolvedValue(undefined);
  boundary.sandboxHost.mockImplementation(async () => {
    boundary.events.push("sandbox-host.prepared");
    return undefined;
  });
});
afterEach(async () => {
  signal?.();
  await settle();
  if (exit) await exit;
  output.destroy();
  errors.destroy();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a deleted account that can still be restored", () => {
  const closing = {
    requestedAt: "2026-12-22T00:00:00.000Z",
    eraseAt: "2026-12-29T00:00:00.000Z",
    erasingSince: null,
    appsDisconnectedAt: null,
  };
  const stopClosed = vi.fn(async () => undefined);
  beforeEach(() => {
    boundary.accountDeletion.mockResolvedValue({ closing, erasedAt: null });
    boundary.closedAccount.mockResolvedValue({ listenAddress: "", stop: stopClosed });
  });

  it("starts only the sign-in door: no repository, worker, model or run", async () => {
    web();
    const ended = start();
    await settle();
    expect(boundary.accountDeletion).toHaveBeenCalledWith(configuration.stateRoot);
    expect(boundary.closedAccount).toHaveBeenCalledOnce();
    for (const started of [boundary.open, boundary.connect, boundary.modelComposition])
      expect(started).not.toHaveBeenCalled();
    signal?.();
    await settle();
    expect(await ended).toBe(0);
    expect(stopClosed).toHaveBeenCalledOnce();
  });

  it("leaves with an error code after a restore so the supervisor starts the normal service", async () => {
    const ended = start();
    await settle();
    boundary.closedAccount.mock.calls[0]?.[0].onRestored();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await ended).toBe(1);
    expect(stopClosed).toHaveBeenCalledOnce();
    expect(stdout).toContain('"signal":"ACCOUNT_RESTORED"');
  });

  it("leaves with an error code after the owner deletes the account so it comes back closed", async () => {
    boundary.accountDeletion.mockResolvedValue({ closing: null, erasedAt: null });
    const stateRoot = await mkdtemp(path.join(tmpdir(), "account-close-"));
    configuration = { ...configuration, stateRoot };
    try {
      web();
      const ended = start();
      await settle();
      expect(boundary.closedAccount).not.toHaveBeenCalled();
      await boundary.http.mock.calls[0]?.[0].account.close();
      await vi.advanceTimersByTimeAsync(1000);
      expect(await ended).toBe(1);
      expect(stdout).toContain('"signal":"ACCOUNT_CLOSED"');
    } finally {
      await rm(stateRoot, { recursive: true, force: true });
    }
  });
});

describe("agent service startup ownership", () => {
  it("[R2-T6] reports the actual bound listen port in service.ready", async () => {
    web();
    start();
    await settle();
    const line = stdout
      .split("\n")
      .find((candidate) => candidate.includes('"event":"service.ready"'));
    if (!line) throw new Error("SERVICE_READY_MISSING");
    expect(JSON.parse(line).listenPort).toBe(mockListenPort);
  });
  it("[R2-T6] reports port 80 as 80 instead of the URL default", async () => {
    mockListenPort = 80;
    web();
    start();
    await settle();
    const line = stdout
      .split("\n")
      .find((candidate) => candidate.includes('"event":"service.ready"'));
    if (!line) throw new Error("SERVICE_READY_MISSING");
    expect(JSON.parse(line).listenPort).toBe(80);
  });
  it("leaves the whole-database check to the repository so one startup scans the database once", async () => {
    start();
    await settle();
    expect(boundary.open).toHaveBeenCalledOnce();
    expect(boundary.database).not.toHaveBeenCalled();
    expect(boundary.status).not.toHaveBeenCalled();
  });

  it("reports each startup step in order with the time since the process started", async () => {
    start();
    await settle();
    const lines = stdout
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const steps = lines.filter((line) => line["event"] === "startup.step");
    expect(steps.map((line) => line["step"])).toEqual([
      "sandbox-host-prepared",
      "state-opened",
      "authority-claimed",
      "worker-binding-read",
      "sandbox-recovered",
      "coding-network-resolved",
      "workspace-synced",
      "sandbox-services-created",
      "agent-binding-written",
      "worker-connected",
    ]);
    const elapsed = steps.map((line) => line["elapsedMs"] as number);
    expect(elapsed.every((value) => Number.isInteger(value) && value >= 0)).toBe(true);
    expect([...elapsed].sort((left, right) => left - right)).toEqual(elapsed);
    expect(lines.findIndex((line) => line["event"] === "service.ready")).toBeGreaterThan(
      lines.indexOf(steps.at(-1) as Record<string, unknown>),
    );
  });
  it("[ADR 0351] stands by while the running release holds the state root, then takes over and claims authority once it lets go", async () => {
    vi.stubEnv("HIMAWARI_AGENT_STANDBY", "1");
    const runtime = await mkdtemp(path.join(tmpdir(), "himawari-standby-"));
    try {
      boundary.initialize.mockResolvedValue({ data: "/fixture-state/data", runtime });
      const marker = path.join(runtime, "agent-service.standby");
      const markerSeen: boolean[] = [];
      const locked = Object.assign(new Error("held"), { code: "SQLITE_STATE_ROOT_LOCKED" });
      repository.promote
        .mockImplementationOnce(async () => {
          throw locked;
        })
        .mockImplementationOnce(async () => {
          markerSeen.push((await lstat(marker).catch(() => undefined))?.isFile() === true);
          throw locked;
        });
      const leaseHeld = Object.assign(new Error("live lease"), { code: "PORT_CONFLICT" });
      lease.start.mockRejectedValueOnce(leaseHeld);
      start();
      await until(() => stdout.includes('"service.ready"'));
      expect(boundary.open.mock.calls[0]?.[0]).toMatchObject({ standby: true });
      expect(repository.promote).toHaveBeenCalledTimes(3);
      expect(markerSeen).toEqual([true]);
      expect(await lstat(marker).catch(() => undefined)).toBeUndefined();
      expect(lease.start).toHaveBeenCalledTimes(2);
      const steps = stdout
        .split("\n")
        .filter((line) => line.includes('"startup.step"'))
        .map((line) => (JSON.parse(line) as Record<string, unknown>)["step"]);
      expect(steps.filter((step) => step !== "sandbox-host-prepared").slice(0, 4)).toEqual([
        "memory-embedding-warm",
        "standby",
        "state-opened",
        "authority-claimed",
      ]);
      expect(steps.indexOf("sandbox-host-prepared")).toBeLessThan(steps.indexOf("state-opened"));
      expect(stdout).toContain('"service.ready"');
    } finally {
      await rm(runtime, { recursive: true, force: true });
    }
  });

  const startupSteps = () =>
    stdout
      .split("\n")
      .filter((line) => line.includes('"startup.step"'))
      .map((line) => (JSON.parse(line) as { step: string }).step);

  const standbyRuntimes: string[] = [];
  afterEach(async () => {
    await Promise.all(
      standbyRuntimes
        .splice(0)
        .map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 3 })),
    );
  });

  async function standbyWithLocalEmbedding() {
    vi.stubEnv("HIMAWARI_AGENT_STANDBY", "1");
    const f = web();
    const runtime = await mkdtemp(path.join(tmpdir(), "himawari-standby-"));
    standbyRuntimes.push(runtime);
    boundary.initialize.mockResolvedValue({ data: "/fixture-state/data", runtime });
    let warmed: () => void = () => {};
    let refused: (error: Error) => void = () => {};
    const warmUp = new Promise<void>((resolve, reject) => {
      warmed = resolve;
      refused = reject;
    });
    const embedding = { warmUp: vi.fn(() => warmUp), close: vi.fn(async () => {}) };
    boundary.localEmbedding.mockReturnValue(embedding);
    let held = true;
    repository.promote.mockImplementation(async () => {
      if (held) throw Object.assign(new Error("held"), { code: "SQLITE_STATE_ROOT_LOCKED" });
    });
    const letGo = () => {
      held = false;
    };
    const attemptsAgain = () => {
      const before = repository.promote.mock.calls.length;
      return until(() => repository.promote.mock.calls.length > before + 1);
    };
    const serving = () => stdout.includes('"service.ready"');
    return { ...f, embedding, warmed, refused, letGo, attemptsAgain, serving };
  }

  it("[I-261213-lj31] the next release loads its embedding model while the running one still serves, says so only once a vector came out, and serves with that same model", async () => {
    const f = await standbyWithLocalEmbedding();
    start();
    await until(() => startupSteps().includes("standby"));
    await f.attemptsAgain();
    expect(f.embedding.warmUp).toHaveBeenCalledOnce();
    expect(startupSteps()).not.toContain("memory-embedding-warm");
    f.warmed();
    await until(() => startupSteps().includes("memory-embedding-warm"));
    await f.attemptsAgain();
    expect(startupSteps()).not.toContain("state-opened");
    expect(boundary.memoryComposition).not.toHaveBeenCalled();
    f.letGo();
    await until(f.serving);
    expect(boundary.localEmbedding).toHaveBeenCalledOnce();
    expect(boundary.memoryComposition.mock.calls[0]?.[0].localRuntime).toBe(f.embedding);
  });

  it("[I-261222-pt1s] still sees the next release stand by when the disk takes its time", async () => {
    const f = await standbyWithLocalEmbedding();
    repository.promote.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => waitOnTheRealClock(resolve, 300));
      throw Object.assign(new Error("held"), { code: "SQLITE_STATE_ROOT_LOCKED" });
    });
    start();
    await until(() => startupSteps().includes("standby"));
    f.letGo();
    f.warmed();
    await until(f.serving);
  });

  it("[I-261213-lj31] REVERSE: when the running release goes away before the model is loaded, the next one takes over at once instead of waiting for it", async () => {
    const f = await standbyWithLocalEmbedding();
    start();
    await until(() => startupSteps().includes("standby"));
    f.letGo();
    await until(f.serving);
    expect(startupSteps()).not.toContain("memory-embedding-warm");
    f.warmed();
    await settle();
  });

  it("[I-261213-lj31] REVERSE: a model that cannot compute a vector is reported and never called warm", async () => {
    const f = await standbyWithLocalEmbedding();
    start();
    await until(() => startupSteps().includes("standby"));
    f.refused(
      Object.assign(new Error("EMBEDDING_ARTIFACT_DIGEST_MISMATCH"), {
        code: "EMBEDDING_ARTIFACT_DIGEST_MISMATCH",
      }),
    );
    await until(() => stderr.includes("memory.embedding_warm_up_failed"));
    expect(stderr).toContain("EMBEDDING_ARTIFACT_DIGEST_MISMATCH");
    await f.attemptsAgain();
    expect(startupSteps()).not.toContain("memory-embedding-warm");
    expect(startupSteps()).not.toContain("state-opened");
    f.letGo();
    await until(f.serving);
  });

  it("[I-261213-lj31] a model loaded while standing by is closed when the release fails before memory takes it over", async () => {
    const f = await standbyWithLocalEmbedding();
    f.warmed();
    f.letGo();
    boundary.modelComposition.mockRejectedValue(new Error("MODEL_FIXTURE_FAILURE"));
    start();
    await until(() => stderr.includes('"service.failed"'));
    expect(await exit).toBe(1);
    expect(boundary.memoryComposition).not.toHaveBeenCalled();
    expect(f.embedding.close).toHaveBeenCalledOnce();
  });

  it("[ADR 0351] does not wait on a state root it cannot open for another reason", async () => {
    vi.stubEnv("HIMAWARI_AGENT_STANDBY", "1");
    repository.promote.mockRejectedValueOnce(
      Object.assign(new Error("corrupt"), { code: "SQLITE_STATE_ROOT_LOCK_CORRUPT" }),
    );
    start();
    await settle();
    expect(repository.promote).toHaveBeenCalledOnce();
    expect(lease.start).not.toHaveBeenCalled();
    expect(stdout).not.toContain('"standby"');
  });

  it("[ADR 0351] opens the state root directly and never stands by unless the supervisor started it as the next release", async () => {
    start();
    await settle();
    expect(boundary.open.mock.calls[0]?.[0]).toMatchObject({ standby: false });
    expect(repository.promote).not.toHaveBeenCalled();
    expect(stdout).not.toContain('"standby"');
    expect(stdout).toContain('"service.ready"');
  });

  it("[ADR 0351] hands the state root the deploy's rehearsal and reports the migrations it ran", async () => {
    const runtime = await mkdtemp(path.join(tmpdir(), "himawari-rehearsed-"));
    try {
      boundary.initialize.mockResolvedValue({ data: "/fixture-state/data", runtime });
      const rehearsal = { migrationIds: ["20261221000000_add"], schemaFingerprint: "abc" };
      await writeFile(
        path.join(runtime, "agent-service.migration-rehearsal.json"),
        JSON.stringify(rehearsal),
        { mode: 0o600 },
      );
      start();
      await until(() => stdout.includes('"service.ready"'));
      const options = boundary.open.mock.calls[0]?.[0] as {
        readonly migrationRehearsal: () => Promise<unknown>;
        readonly onMigrated: (applied: readonly object[]) => void;
      };
      await expect(options.migrationRehearsal()).resolves.toEqual(rehearsal);
      options.onMigrated([
        { id: "20261221000000_add", milliseconds: 12.4, retires: [], olderReleaseBreaks: [] },
        { id: "20261221000001_fill", milliseconds: 30.2, retires: [], olderReleaseBreaks: [] },
      ]);
      const line = stdout.split("\n").find((entry) => entry.includes('"startup.migrated"'));
      expect(JSON.parse(line ?? "{}")).toMatchObject({
        component: "agent-service",
        event: "startup.migrated",
        migrations: ["20261221000000_add", "20261221000001_fill"],
        runMs: 43,
      });
    } finally {
      await rm(runtime, { recursive: true, force: true });
    }
  });

  it("recovers before publishing boot, connects the worker, then drains in dependency order", async () => {
    start();
    await settle();
    expect(stdout).toContain('"event":"service.ready"');
    expect(stderr).toBe("");
    expect(boundary.recoverJobs).toHaveBeenCalledOnce();
    expect(boundary.recoverExecutions).toHaveBeenCalledOnce();
    expect(boundary.writeBoot).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ workerBootId: "worker-boot", authorityLeaseId: "lease-entry" }),
    );
    expect(boundary.events.slice(0, 4)).toEqual([
      "sandbox-host.prepared",
      "authority.start",
      "admission.start",
      "payload.start",
    ]);
    expect(boundary.sandbox).toHaveBeenCalledWith(
      expect.objectContaining({ host: expect.any(Promise) }),
    );
    expect(stdout).toContain('"step":"sandbox-host-prepared"');
    signal?.();
    await settle();
    expect(await exit).toBe(0);
    expect(stdout).toContain('"event":"service.stopped"');
    expect(boundary.events.slice(-5)).toEqual([
      "admission.stop",
      "payload.stop",
      "worker.stop",
      "authority.stop",
      "repository.close",
    ]);
    expect(repository.close).toHaveBeenCalledOnce();
  });
  it.each([
    "public-incomplete",
    "payload-key",
    "inactive",
    "wrong-owner",
    "persisted-mismatch",
    "open",
    "claim",
    "claimed-fence",
    "missing-embedding",
    "boot",
    "worker",
  ])("fails closed and releases owned resources for %s", async (kind) => {
    if (kind === "public-incomplete") configuration.publicMode = true;
    if (kind === "payload-key") configuration.secretReferences = [];
    if (kind === "inactive")
      boundary.authorityFile.mockResolvedValue({ ...authority, status: "inactive" });
    if (kind === "wrong-owner")
      boundary.authorityFile.mockResolvedValue({ ...authority, ownerId: "other" });
    if (kind === "persisted-mismatch")
      boundary.persistedAuthority.mockReturnValue({ ...authority, transferId: "transfer" });
    if (kind === "open") boundary.open.mockRejectedValue(new Error("SQLITE_STATE_ROOT_LOCKED"));
    if (kind === "claim") lease.start.mockRejectedValue(new Error("AGENT_AUTHORITY_INACTIVE"));
    if (kind === "claimed-fence")
      boundary.authorityFile
        .mockResolvedValueOnce(authority)
        .mockResolvedValue({ ...authority, fencingToken: 2 });
    if (kind === "missing-embedding")
      configuration.modelDescriptors = configuration.modelDescriptors.filter(
        (item) => item.role !== "embedding",
      );
    if (kind === "boot") boundary.boot.mockResolvedValue(undefined);
    if (kind === "worker") boundary.connect.mockResolvedValue({ payload: { ready: false } });
    start();
    await vi.advanceTimersByTimeAsync(200);
    expect(await exit).toBe(1);
    expect(stdout).not.toContain('"event":"service.ready"');
    expect(stderr).toContain('"event":"service.failed"');
    if (["claim", "claimed-fence", "missing-embedding", "boot", "worker"].includes(kind))
      expect(repository.close).toHaveBeenCalledOnce();
  });
  it("shuts down the first reverse socket if the second socket cannot start", async () => {
    boundary.payloadStart.mockRejectedValue(new Error("payload bind failed"));
    start();
    await settle();
    expect(await exit).toBe(1);
    expect(boundary.admissionStop).toHaveBeenCalledOnce();
    expect(boundary.connect).not.toHaveBeenCalled();
    expect(repository.close).toHaveBeenCalledOnce();
  });
  it("retries a transient transport failure within the declared startup budget", async () => {
    boundary.connect.mockRejectedValueOnce(
      new ExecutionUdsError(EXECUTION_UDS_ERROR_CODES.TRANSPORT_UNAVAILABLE, 503),
    );
    start();
    await vi.advanceTimersByTimeAsync(60);
    expect(boundary.connect).toHaveBeenCalledTimes(2);
    expect(stdout).toContain('"event":"service.ready"');
  });
  it("loses readiness and stops reverse services when its authority is revoked", async () => {
    start();
    await settle();
    expect(stdout).toContain('"event":"service.ready"');
    boundary.authority.mock.calls[0]?.[0].onLost(new Error("AGENT_AUTHORITY_LOST"), {
      msSinceLastRenewal: 12_000,
    });
    await settle();
    expect(await exit).toBe(1);
    expect(stdout).toContain('"signal":"AUTHORITY_LOST"');
    expect(stdout).toMatch(/"event":"service.draining"[^\n]*"code":"AGENT_AUTHORITY_LOST"/);
    expect(stderr).toContain('"event":"authority.lost"');
    expect(stderr).toContain('"code":"AGENT_AUTHORITY_LOST"');
    expect(stderr).toContain('"msSinceLastRenewal":12000');
    expect(boundary.admissionStop).toHaveBeenCalledOnce();
    expect(boundary.stopWorker).toHaveBeenCalledOnce();
  });
});

describe("signal exit diagnostics", () => {
  it("does not report an authority loss or an error code when stopped by a signal", async () => {
    start();
    await settle();
    expect(stdout).toContain('"event":"service.ready"');
    signal?.();
    await settle();
    expect(await exit).toBe(0);
    expect(stdout).toMatch(/"event":"service.draining"[^\n]*"signal":"SIGTERM"/);
    expect(stdout).not.toMatch(/"event":"service.draining"[^\n]*"code"/);
    expect(stderr).not.toContain('"event":"authority.lost"');
  });

  it("names an unknown loss cause instead of calling it a startup failure", async () => {
    start();
    await settle();
    boundary.authority.mock.calls[0]?.[0].onLost(new Error("plain failure"), {
      msSinceLastRenewal: null,
    });
    await settle();
    expect(await exit).toBe(1);
    expect(stdout).toMatch(/"event":"service.draining"[^\n]*"code":"AUTHORITY_LOSS_CODE_UNKNOWN"/);
    expect(stderr).toContain('"code":"AUTHORITY_LOSS_CODE_UNKNOWN"');
    expect(stderr).not.toContain('"msSinceLastRenewal"');
  });
});

describe("resource recovery without web Run dispatch", () => {
  it("starts after recovery and worker readiness, then drains before its dependencies close", async () => {
    let recoverySignal: AbortSignal | undefined;
    let finish: (() => void) | undefined;
    const recoverPending = vi.fn(async (signal_: AbortSignal) => {
      recoverySignal = signal_;
      boundary.events.push("resource-recovery.start");
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      boundary.events.push("resource-recovery.finished");
    });
    boundary.recoverExecutions.mockImplementation(async () => {
      boundary.events.push("recovery.register");
    });
    boundary.connect.mockImplementation(async () => {
      boundary.events.push("worker.ready");
      return { payload: { ready: true, selectedSchemaVersion: "execution.v2" } };
    });
    boundary.sandbox.mockResolvedValue({ resources: { recoverPending } });
    start();
    await settle();
    expect(stdout).toContain('"event":"service.ready"');
    expect(recoverPending).toHaveBeenCalledWith(expect.any(AbortSignal), 2);
    expect(boundary.events.indexOf("resource-recovery.start")).toBeGreaterThan(
      boundary.events.indexOf("recovery.register"),
    );
    expect(boundary.events.indexOf("resource-recovery.start")).toBeGreaterThan(
      boundary.events.indexOf("worker.ready"),
    );
    expect(boundary.runs).not.toHaveBeenCalled();
    expect(boundary.modelComposition).not.toHaveBeenCalled();
    expect(boundary.http).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(recoverPending).toHaveBeenCalledOnce();
    signal?.();
    await settle();
    expect(recoverySignal?.aborted).toBe(true);
    expect(repository.close).not.toHaveBeenCalled();
    finish?.();
    await settle();
    expect(await exit).toBe(0);
    expect(boundary.events.indexOf("resource-recovery.finished")).toBeLessThan(
      boundary.events.indexOf("repository.close"),
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(recoverPending).toHaveBeenCalledOnce();
  });

  it.each(["worker", "payload", "authority"])(
    "does not start resource scans after %s startup failure",
    async (stage) => {
      const recoverPending = vi.fn(async () => {});
      boundary.sandbox.mockResolvedValue({ resources: { recoverPending } });
      if (stage === "worker")
        boundary.connect.mockRejectedValue(new Error("WORKER_STARTUP_FAILED"));
      if (stage === "payload")
        boundary.payloadStart.mockRejectedValue(new Error("PAYLOAD_STARTUP_FAILED"));
      if (stage === "authority")
        boundary.connect.mockImplementation(async () => {
          boundary.authority.mock.calls[0]?.[0].onLost(new Error("AGENT_AUTHORITY_LOST"), {
            msSinceLastRenewal: 12_000,
          });
          return { payload: { ready: true, selectedSchemaVersion: "execution.v2" } };
        });
      start();
      await settle();
      expect(await exit).toBe(1);
      expect(recoverPending).not.toHaveBeenCalled();
      expect(stdout).not.toContain('"event":"service.ready"');
      expect(repository.close).toHaveBeenCalledOnce();
    },
  );

  it.each(["signal", "authority"])("cancels a running recovery on %s shutdown", async (cause) => {
    let received: AbortSignal | undefined;
    const recoverPending = vi.fn(async (input: AbortSignal) => {
      received = input;
      await new Promise<void>((resolve) =>
        input.addEventListener("abort", () => resolve(), { once: true }),
      );
    });
    boundary.sandbox.mockResolvedValue({ resources: { recoverPending } });
    start();
    await settle();
    expect(recoverPending).toHaveBeenCalledOnce();
    if (cause === "signal") signal?.();
    else
      boundary.authority.mock.calls[0]?.[0].onLost(new Error("AGENT_AUTHORITY_LOST"), {
        msSinceLastRenewal: 12_000,
      });
    await settle();
    expect(received?.aborted).toBe(true);
    expect(await exit).toBe(cause === "signal" ? 0 : 1);
    expect(repository.close).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(recoverPending).toHaveBeenCalledOnce();
  });

  it("ends startup/runtime on recovery storage failure without retrying or exposing diagnostics", async () => {
    const recoverPending = vi.fn(async () => {
      throw new Error("private database failure");
    });
    boundary.sandbox.mockResolvedValue({ resources: { recoverPending } });
    start();
    await settle();
    expect(recoverPending).toHaveBeenCalledOnce();
    expect(await exit).toBe(1);
    expect(stderr).toContain('"event":"runtime.failed"');
    expect(stderr).not.toContain("private database failure");
    expect(repository.close).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5000);
    expect(recoverPending).toHaveBeenCalledOnce();
  });

  it("checks current authority before every fallback scan", async () => {
    const recoverPending = vi.fn(async () => {});
    boundary.sandbox.mockResolvedValue({ resources: { recoverPending } });
    start();
    await settle();
    expect(recoverPending).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(recoverPending).toHaveBeenCalledTimes(2);
    lease.assertActive.mockRejectedValue(new Error("AGENT_AUTHORITY_LOST"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await exit).toBe(1);
    expect(recoverPending).toHaveBeenCalledTimes(2);
  });

  it("bounds shutdown even when a faulty recovery port ignores cancellation", async () => {
    let release: (() => void) | undefined;
    const recoverPending = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    boundary.sandbox.mockResolvedValue({ resources: { recoverPending } });
    start();
    await settle();
    expect(recoverPending).toHaveBeenCalledOnce();
    signal?.();
    await settle();
    expect(repository.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(configuration.deadlines.providerRequestMs + 30000);
    expect(repository.close).toHaveBeenCalledOnce();
    expect(await exit).toBe(1);
    expect(stderr).toContain('"event":"service.failed"');
    release?.();
    await settle();
    expect(recoverPending).toHaveBeenCalledOnce();
  });

  it.each(["public", "built-in"])(
    "leaves %s resource recovery on its existing Run loop without a second scanner",
    async (mode) => {
      const f = web();
      if (mode === "built-in") {
        configuration.publicMode = false;
        configuration.identity = { kind: "built-in" };
      }
      const resources = {
        recoverPending: vi.fn(async () => {}),
        stopRun: vi.fn(async () => ({ released: true })),
      };
      boundary.sandbox.mockResolvedValue({ resources });
      start();
      await settle();
      expect(stdout).toContain('"event":"service.ready"');
      expect(boundary.runs.mock.calls[0]?.[0].resources).toBe(resources);
      expect(f.runs.loop.start).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(2000);
      expect(resources.recoverPending).not.toHaveBeenCalled();
    },
  );
});

function web() {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const primary = {
    ref: "primary",
    role: "primary",
    provider: "openrouter",
    model: "fixture",
    version: "1",
    name: "Fixture",
    routingClass: "primary",
    priority: 1,
    disclosure: "external_remote",
    capabilities: ["text"],
    secretRequirement: null,
    contextWindow: 8192,
    maxTokens: 1024,
    cost,
    api: "openai-completions",
    reasoning: false,
    input: ["text"],
  };
  configuration.publicMode = true;
  configuration.http = {};
  configuration.identity = {};
  configuration.runPolicy = {};
  configuration.modelDescriptors = [
    primary,
    { ...primary, ref: "embedding", role: "embedding", dimensions: 16 },
  ];
  const port = { get: vi.fn(), listRunExecutionHandles: vi.fn() };
  for (const key of [
    "payloadStore",
    "productMemoryState",
    "memoryBook",
    "ownerSkills",
    "memoryReminders",
    "ownerRules",
    "ruleReviews",
    "memoryReviews",
    "memoryProjectionJobs",
    "runPayloadArtifactPort",
    "capabilityStore",
    "authorizationStore",
    "traceStore",
    "auditLedger",
    "runExecutionSource",
    "modelBudgetPort",
    "modelUsage",
    "runObservations",
    "decisionLedger",
    "perception",
    "pairedDevices",
    "deviceActions",
    "vault",
    "subthreads",
    "threadArtifacts",
    "chatDeletions",
    "appConnections",
    "actionLedger",
    "owed",
  ])
    repository[key] = vi.fn(() => port);
  repository["memoryReminders"] = vi.fn(() => ({ ...port, listFloating: vi.fn(async () => []) }));
  repository["subthreads"] = vi.fn(() => ({ ...port, listActiveTimers: vi.fn(async () => []) }));
  repository["trials"] = vi.fn(() => ({
    ...port,
    listUnfinished: vi.fn(async () => []),
    expire: vi.fn(async () => 0),
  }));
  repository["modelRouteAlerts"] = vi.fn(() => ({
    read: vi.fn(async () => ({ lastSuccessAt: null, outage: null })),
    alert: vi.fn(async () => null),
    recordAlert: vi.fn(),
  }));
  repository["modelJobEvents"] = vi.fn(() => ({
    list: vi.fn(async () => []),
    append: vi.fn(async () => undefined),
  }));
  repository["modelAvailability"] = vi.fn(() => ({
    list: vi.fn(async () => []),
    record: vi.fn(async () => undefined),
    clear: vi.fn(async () => false),
  }));
  repository["pendingAuthorizations"] = vi.fn(() => ({
    ...port,
    removeExpired: vi.fn(async () => []),
    list: vi.fn(async () => []),
    save: vi.fn(async () => []),
    remove: vi.fn(async () => []),
  }));
  const memory = {
    projection: {},
    profile: { queryChunkChars: 320 },
    dedupeSameSource: false,
    bindEmbeddingBoundary: vi.fn(),
    descriptor: configuration.modelDescriptors[1],
    localRuntime: { observe: vi.fn(), start: vi.fn(async () => undefined) },
    close: vi.fn(async () => {
      boundary.events.push("memory.close");
    }),
  };
  const model = {
    descriptors: { generation: [primary], embedding: configuration.modelDescriptors[1] },
    composition: {
      generateTitle: vi.fn(),
      piModels: {
        resolve: vi.fn(async () => ({
          descriptor: primary,
          model: { ...primary, id: primary.model, baseUrl: "https://fixture.invalid" },
        })),
      },
      close: vi.fn(async () => {
        boundary.events.push("model.close");
      }),
    },
  };
  boundary.modelComposition.mockResolvedValue(model);
  boundary.memoryComposition.mockResolvedValue(memory);
  const runs = {
    admission: vi.fn(),
    dispatcher: { stopAccepting: vi.fn() },
    coordinator: {
      cancel: vi.fn(),
      interruptAllExecutions: vi.fn(),
      pauseAllForHandover: vi.fn(async (_limitMs: number) => {
        boundary.events.push("runs.pause");
        return { paused: 0, unsettled: 0 };
      }),
    },
    loop: {
      state: "running",
      start: vi.fn(async () => {
        boundary.events.push("runs.start");
      }),
      stop: vi.fn(async () => ({ drained: true })),
    },
    titles: { stop: vi.fn() },
    cacheKeepalive: { start: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) },
  };
  boundary.runs.mockReturnValue(runs);
  const http = {
    app: { addHook: vi.fn(), server: { address: () => ({ port: mockListenPort }) } },
    perception: { reserveModelCost: vi.fn(), prune: vi.fn(async () => undefined) },
    listen: vi.fn(async () => {
      boundary.events.push("http.listen");
      return `http://127.0.0.1:${mockListenPort}`;
    }),
    stopInbox: vi.fn(async () => {
      boundary.events.push("inbox.stop");
    }),
    close: vi.fn(async () => {
      boundary.events.push("http.close");
    }),
  };
  boundary.http.mockResolvedValue(http);
  return { model, memory, runs, http, port };
}
describe("web service composition and readiness", () => {
  it("offers every configured chat model with its own pricing", async () => {
    const f = web();
    const primary = f.model.descriptors.generation[0];
    if (!primary) throw new Error("PRIMARY_FIXTURE_MISSING");
    start();
    await settle();
    expect(boundary.runs.mock.calls[0]?.[0].modelRegistry).toContainEqual(
      expect.objectContaining({ ref: "primary", pricing: primary.cost }),
    );
    expect(boundary.http.mock.calls[0]?.[0].modelCatalog?.entries()).toMatchObject([
      { ref: "primary" },
    ]);
    expect(f.model.composition.piModels.resolve).toHaveBeenCalledWith("primary");
    signal?.();
    await settle();
    expect(await exit).toBe(0);
  });
  it("[ADR-0396] writes down which models can sit an exam, for the daily look at the catalog", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-exam-candidates-"));
    try {
      configuration.stateRoot = stateRoot;
      repository["developerMetrics"] = vi.fn(() => ({
        readFacts: vi.fn(async () => ({ spend: [], calls: [] })),
        recordReleaseStart: vi.fn(async () => {}),
      }));
      web();
      start();
      const candidates = path.join(stateRoot, "evals", "candidates.json");
      await until(() => existsSync(candidates));
      expect(JSON.parse(await readFile(candidates, "utf8"))).toMatchObject({
        schema: "himawari-exam-candidates.v1",
        answering: null,
        models: [{ fitsMonthlyCap: false }],
      });
      signal?.();
      await settle();
      expect(await exit).toBe(0);
    } finally {
      await rm(stateRoot, { recursive: true, force: true });
    }
  });
  it("[ADR-0396] asks the conversation's model for a title while no model has sat the title exam", async () => {
    const f = web();
    const answered = '{"title":"周末去镰仓"}';
    f.model.composition.generateTitle.mockResolvedValue(answered);
    start();
    await settle();
    const request = { runId: "run:titled", modelRef: "primary" } as never;
    const gate = {} as never;
    const generateTitle = boundary.runs.mock.calls[0]?.[0].generateTitle;
    await expect(generateTitle?.(request, "起个标题", gate)).resolves.toBe(answered);
    expect(f.model.composition.generateTitle.mock.calls).toEqual([
      [request, "起个标题", gate, false],
    ]);
    signal?.();
    await settle();
    expect(await exit).toBe(0);
  });
  it("binds the default model admission to the Run boot lease consumer", async () => {
    const f = web();
    const gate = {
      context: { ownerId: authority.ownerId, agentId: authority.agentId, runId: "run-fixture" },
      begin: vi.fn(),
    };
    f.runs.admission.mockReturnValue(gate);
    repository["runDispatch"] = vi.fn((_ownerId, _agentId, _fence, _lease, consumerId) => ({
      currentExecutionLease: vi.fn(async () => ({
        executionLeaseId: "execution-fixture",
        revision: 1,
        authorityLeaseId: "lease-entry",
        deploymentId: authority.id,
        authorityEpoch: 1,
        fencingToken: 1,
        consumerId,
        releasedAt: null,
      })),
    }));
    start();
    await settle();
    const runOptions = boundary.runs.mock.calls[0]?.[0];
    const modelOptions = boundary.modelComposition.mock.calls[0]?.[0];
    expect(boundary.durableMemory).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeSameSource: false }),
    );
    expect(boundary.memoryRecall).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeSameSource: false }),
    );
    expect(modelOptions.admission).toEqual(expect.any(Function));
    expect(
      await modelOptions.admission({
        ownerId: authority.ownerId,
        agentId: authority.agentId,
        runId: "run-fixture",
      }),
    ).toBe(gate);
    expect(repository["runDispatch"]).toHaveBeenCalledWith(
      authority.ownerId,
      authority.agentId,
      expect.anything(),
      expect.anything(),
      runOptions.instanceId,
    );
    expect(f.runs.admission).toHaveBeenCalledWith(
      expect.objectContaining({
        executionLease: expect.objectContaining({ consumerId: runOptions.instanceId }),
      }),
    );
    signal?.();
    await settle();
    expect(await exit).toBe(0);
  });
  it("closes title consumers even when the Run loop drain rejects", async () => {
    const f = web();
    f.runs.loop.stop.mockRejectedValue(new Error("RUN_DRAIN_FAILED"));
    start();
    await settle();
    signal?.();
    await settle();
    expect(await exit).toBe(1);
    expect(f.runs.titles.stop).toHaveBeenCalledOnce();
    expect(f.runs.cacheKeepalive.start).toHaveBeenCalledOnce();
    expect(f.runs.cacheKeepalive.stop).toHaveBeenCalled();
    expect(repository.close).toHaveBeenCalledOnce();
    expect(f.model.composition.close).toHaveBeenCalledOnce();
  });

  it.each([[false], [true]])(
    "[ADR 0351] pauses Runs for the step-time P99 before it stops serving, only when the supervisor marked a handover stop (handover %s)",
    async (handingOver) => {
      {
        const runtime = await mkdtemp(path.join(tmpdir(), "himawari-handover-stop-"));
        try {
          boundary.initialize.mockResolvedValue({ data: "/fixture-state/data", runtime });
          const readStepDuration = vi.fn(async () => ({ samples: 40, quantileMs: 4_000 }));
          repository["developerMetrics"] = vi.fn(() => ({
            readStepDuration,
            recordReleaseStart: vi.fn(async () => {}),
          }));
          const f = web();
          start();
          await until(() => stdout.includes('"service.ready"'));
          expect(stdout).toContain('"service.ready"');
          if (handingOver)
            await writeFile(path.join(runtime, "agent-service.handover-stop"), "r2\n");
          signal?.();
          let stopped = false;
          void exit?.finally(() => {
            stopped = true;
          });
          let plan: Record<string, unknown> | undefined;
          while (!stopped || (handingOver && plan === undefined)) {
            await vi.advanceTimersByTimeAsync(50);
            plan = await readFile(path.join(runtime, "agent-service.stop-plan.json"), "utf8")
              .then((text) => JSON.parse(text) as Record<string, unknown>)
              .catch(() => undefined);
          }
          if (handingOver) {
            expect(f.runs.coordinator.pauseAllForHandover).toHaveBeenCalledWith(4_000);
            expect(plan).toMatchObject({ waitMs: 4_000 });
            expect(readStepDuration).toHaveBeenCalledWith(
              expect.objectContaining({ quantile: 0.99 }),
            );
          } else {
            expect(f.runs.coordinator.pauseAllForHandover).not.toHaveBeenCalled();
            expect(readStepDuration).not.toHaveBeenCalled();
            expect(plan).toBeUndefined();
          }
          expect(f.runs.coordinator.interruptAllExecutions).toHaveBeenCalled();
          expect(
            boundary.events.filter((event) =>
              ["inbox.stop", "runs.pause", "http.close"].includes(event),
            ),
          ).toEqual(handingOver ? ["inbox.stop", "runs.pause", "http.close"] : ["http.close"]);
          expect(await exit).toBe(0);
        } finally {
          await rm(runtime, { recursive: true, force: true });
        }
      }
    },
  );

  it("stops background scans while Run interruption is still draining", async () => {
    const f = web();
    let finish = () => {};
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    f.runs.coordinator.interruptAllExecutions.mockImplementation(() => pending);
    start();
    await settle();
    try {
      signal?.();
      await settle();
      expect(f.runs.loop.stop).toHaveBeenCalledOnce();
      expect(repository.close).not.toHaveBeenCalled();
    } finally {
      finish();
    }
    await settle();
    expect(await exit).toBe(0);
    expect(f.runs.loop.stop).toHaveBeenCalledOnce();
    expect(repository.close).toHaveBeenCalledOnce();
  });

  it("[ADR 0380] clears expired health copies at start and every hour, survives a failed clear, and stops with the service", async () => {
    const f = web();
    f.http.perception.prune.mockRejectedValueOnce(new Error("PRUNE_FIXTURE_FAILED"));
    start();
    await settle();
    expect(stdout).toContain('"event":"service.ready"');
    expect(f.http.perception.prune).toHaveBeenCalledTimes(1);
    expect(stderr).toContain('"event":"perception.prune_failed"');
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(f.http.perception.prune).toHaveBeenCalledTimes(2);
    signal?.();
    await settle();
    expect(await exit).toBe(0);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(f.http.perception.prune).toHaveBeenCalledTimes(2);
  });

  it.each(["linux", "darwin"])(
    "opens HTTP only after memory and dispatch are ready on %s, then closes models after consumers",
    async (platform) => {
      vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
      const f = web();
      start();
      await settle();
      expect(stderr).toBe("");
      expect(stdout).toContain('"event":"service.ready"');
      expect(boundary.events.slice(-3)).toEqual([
        "memory-worker.start",
        "runs.start",
        "http.listen",
      ]);
      const options = boundary.http.mock.calls[0]?.[0];
      expect(options.modelCatalog.entries()).toMatchObject([{ ref: "primary", name: "Fixture" }]);
      await options.cancelRun({ runId: "run-fixture", command: { commandId: "cancel-fixture" } });
      expect(f.runs.coordinator.cancel).toHaveBeenCalledWith(
        expect.objectContaining({ runId: "run-fixture", reasonCode: "OWNER_REQUESTED_STOP" }),
      );
      signal?.();
      await settle();
      expect(await exit).toBe(0);
      expect(f.runs.dispatcher.stopAccepting).toHaveBeenCalledOnce();
      expect(f.runs.titles.stop).toHaveBeenCalledOnce();
      expect(boundary.events.indexOf("http.close")).toBeLessThan(
        boundary.events.indexOf("memory.close"),
      );
      expect(boundary.events.indexOf("memory.close")).toBeLessThan(
        boundary.events.indexOf("model.close"),
      );
      expect(boundary.events.at(-1)).toBe("repository.close");
    },
  );
  it.each(["models", "memory", "key", "dispatch", "listen", "interrupt", "drain", "model-close"])(
    "cleans up acquired resources after %s failure",
    async (kind) => {
      const f = web();
      if (kind === "models")
        boundary.modelComposition.mockRejectedValue(new Error("MODEL_FIXTURE_FAILURE"));
      if (kind === "memory")
        boundary.memoryComposition.mockRejectedValue(new Error("MEMORY_FIXTURE_FAILURE"));
      if (kind === "key") boundary.key.mockRejectedValue(new Error("HOST_SECRET_NOT_FOUND"));
      if (kind === "dispatch") f.runs.loop.start.mockRejectedValue(new Error("RUN_START_FAILURE"));
      if (kind === "listen") f.http.listen.mockRejectedValue(new Error("EADDRINUSE"));
      if (kind === "interrupt")
        f.runs.coordinator.interruptAllExecutions.mockRejectedValue(
          new Error("RUN_INTERRUPT_FAILURE"),
        );
      if (kind === "drain") f.runs.loop.stop.mockResolvedValue({ drained: false });
      if (kind === "model-close")
        f.model.composition.close.mockRejectedValue(new Error("MODEL_CLOSE_FAILURE"));
      start();
      await settle();
      if (kind === "interrupt" || kind === "drain" || kind === "model-close") {
        signal?.();
        await settle();
      }
      expect(await exit).toBe(1);
      expect(stderr).toContain('"event":"service.failed"');
      expect(repository.close).toHaveBeenCalledOnce();
      expect(lease.stop).toHaveBeenCalledOnce();
      const failedSteps = stderr
        .split("\n")
        .filter((line) => line.includes('"service.stop_step_failed"'))
        .map((line) => {
          const { resource, phase, code } = JSON.parse(line);
          return { resource, phase, code };
        });
      expect(failedSteps).toEqual(
        {
          interrupt: [{ resource: "runs", phase: "drain", code: "RUN_INTERRUPT_FAILURE" }],
          drain: [{ resource: "runs", phase: "drain", code: "RUN_DRAIN_DEADLINE_EXCEEDED" }],
          "model-close": [{ resource: "model", phase: "close", code: "MODEL_CLOSE_FAILURE" }],
        }[kind] ?? [],
      );
      if (kind !== "models") expect(f.model.composition.close).toHaveBeenCalledOnce();
      if (!["models", "memory"].includes(kind)) expect(f.memory.close).toHaveBeenCalledOnce();
    },
  );
  it.each(["run", "memory"])("withdraws readiness when the %s consumer fails", async (kind) => {
    web();
    start();
    await settle();
    expect(stdout).toContain('"event":"service.ready"');
    const failure = new Error("FIXTURE_RUNTIME_LOST");
    if (kind === "run") boundary.runs.mock.calls[0]?.[0].onFailure({ error: failure });
    else boundary.memoryWorker.mock.calls[0]?.[0].onFailure(failure);
    await settle();
    expect(await exit).toBe(1);
    expect(stdout).toContain('"signal":"AUTHORITY_LOST"');
    expect(repository.close).toHaveBeenCalledOnce();
  });
});

describe("service request readiness and runtime callbacks", () => {
  it.each([
    "ready",
    "worker-unready",
    "dispatcher-stopped",
    "authority-inactive",
    "authority-lost",
  ])("admits product requests only while all dependencies are ready (%s)", async (state) => {
    const f = web();
    start();
    await settle();
    const hook = f.http.app.addHook.mock.calls.find(([event]) => event === "onRequest")?.[1];
    expect(hook).toBeTypeOf("function");
    if (state === "worker-unready") boundary.workerReady.mockReturnValue(false);
    if (state === "dispatcher-stopped") f.runs.loop.state = "stopped";
    if (state === "authority-inactive") lease.isAccepting.mockReturnValue(false);
    if (state === "authority-lost") lease.assertActive.mockRejectedValue(new Error("lease lost"));
    const reply = { code: vi.fn(), send: vi.fn() };
    reply.code.mockReturnValue(reply);
    await hook({ url: "/api/device/v1/config" }, reply);
    if (state === "ready") expect(reply.send).not.toHaveBeenCalled();
    else {
      expect(reply.code).toHaveBeenCalledWith(503);
      expect(reply.send).toHaveBeenCalledWith({
        error: state === "authority-lost" ? "AUTHORITY_UNAVAILABLE" : "SERVICE_NOT_READY",
      });
    }
  });
  it.each([
    "/api/device/v1/gateway",
    "/c/thread-1",
    "/files/new-route",
    "/",
    "/assets/index-abc.js",
    "/sw.js",
  ])("checks database authority before %s", async (url) => {
    const f = web();
    start();
    await settle();
    const hook = f.http.app.addHook.mock.calls.find(([event]) => event === "onRequest")?.[1];
    lease.assertActive.mockClear();
    const reply = { code: vi.fn(), send: vi.fn() };
    reply.code.mockReturnValue(reply);
    await hook({ url }, reply);
    expect(lease.assertActive).toHaveBeenCalledOnce();
  });
  it.each(["healthy", "false", "throws", "authority"])(
    "checks the live worker for readiness probes (%s)",
    async (state) => {
      const f = web();
      start();
      await settle();
      const hook = f.http.app.addHook.mock.calls.find(([event]) => event === "onRequest")?.[1];
      if (state === "false") boundary.checkWorkerReady.mockResolvedValue(false);
      if (state === "throws")
        boundary.checkWorkerReady.mockRejectedValue(new Error("worker disconnected"));
      if (state === "authority")
        lease.assertActive.mockRejectedValue(new Error("authority revoked"));
      const health = boundary.http.mock.calls[0]?.[0].health;
      const observe = vi.spyOn(health, "observe");
      const reply = { code: vi.fn(), send: vi.fn() };
      await hook({ url: "/health/ready?probe=1" }, reply);
      expect(observe).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "worker",
          required: true,
          status: state === "healthy" ? "healthy" : "unavailable",
          reasonCode: state === "healthy" ? null : "WORKER_OR_AUTHORITY_UNAVAILABLE",
        }),
      );
      expect(reply.send).not.toHaveBeenCalled();
      if (state === "authority") expect(boundary.checkWorkerReady).not.toHaveBeenCalled();
    },
  );
  it("keeps liveness reachable while dependencies are unavailable", async () => {
    const f = web();
    start();
    await settle();
    lease.isAccepting.mockReturnValue(false);
    const hook = f.http.app.addHook.mock.calls.find(([event]) => event === "onRequest")?.[1];
    const reply = { code: vi.fn(), send: vi.fn() };
    await hook({ url: "/health/live" }, reply);
    expect(reply.code).not.toHaveBeenCalled();
    expect(boundary.checkWorkerReady).not.toHaveBeenCalled();
  });
  it("logs title-generation failure without exposing its message or stopping chat", async () => {
    web();
    start();
    await settle();
    boundary.runs.mock.calls[0]?.[0].onTitleFailure(new Error("private provider exception"));
    expect(stderr).toContain('"event":"thread-title.failed"');
    expect(stderr).not.toContain("private provider exception");
    expect(stdout).toContain('"event":"service.ready"');
    expect(repository.close).not.toHaveBeenCalled();
  });
  it("[I-94] names the refusing check in a model-call failure log only for port errors", async () => {
    web();
    start();
    await settle();
    const options = boundary.runs.mock.calls[0]?.[0];
    options.onTitleFailure(
      Object.assign(new Error("Budget account classification is immutable"), {
        code: "PORT_CONFLICT",
      }),
    );
    const line = stderr.split("\n").find((item: string) => item.includes('"code":"PORT_CONFLICT"'));
    expect(JSON.parse(line ?? "").site).toBe("Budget account classification is immutable");
    options.onTitleFailure(new Error("private provider exception"));
    expect(stderr).not.toContain("private provider exception");
  });
  it("[I-94] gives every model-call failure log the site field", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/service-main.ts", import.meta.url), "utf8");
    for (const event of [
      "thread-title.failed",
      "memory-dream.failed",
      "memory-episode.failed",
      "memory-cascade.failed",
      "conversation-turn.failed",
      "conversation-embedding.skipped",
    ]) {
      const start = source.indexOf(`event: "${event}"`);
      expect(start).toBeGreaterThan(-1);
      expect(source.slice(start, start + 200)).toContain("...siteField(error)");
    }
  });
  it("[ADR-0389] logs a conversation lookup that ran out of embedding time as skipped, not as a failed turn", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/service-main.ts", import.meta.url), "utf8");
    const reporter = /onEmbeddingFailure: (\w+),/u.exec(source)?.[1] ?? "";
    const start = source.indexOf(`const ${reporter} = (error: unknown)`);
    expect(start).toBeGreaterThan(-1);
    expect(source.slice(start, start + 200)).toContain('event: "conversation-embedding.skipped"');
  });
  it("rechecks the memory worker authority at execution time", async () => {
    web();
    start();
    await settle();
    const check = boundary.memoryWorker.mock.calls[0]?.[0].assertActive;
    await expect(check()).resolves.toBeUndefined();
    lease.assertActive.mockRejectedValue(new Error("revoked before projection"));
    await expect(check()).rejects.toThrow("revoked before projection");
  });
  it.each(["before-reverse", "after-reverse", "after-handshake"])(
    "does not publish readiness after authority becomes unavailable %s",
    async (stage) => {
      if (stage === "before-reverse")
        boundary.sandbox.mockImplementation(async () => {
          lease.isAccepting.mockReturnValue(false);
          return undefined;
        });
      if (stage === "after-reverse")
        boundary.payloadStart.mockImplementation(async () => {
          lease.isAccepting.mockReturnValue(false);
        });
      if (stage === "after-handshake")
        boundary.connect.mockImplementation(async () => {
          lease.isAccepting.mockReturnValue(false);
          return { payload: { ready: true, selectedSchemaVersion: "execution.v2" } };
        });
      start();
      await settle();
      expect(await exit).toBe(1);
      expect(stdout).not.toContain('"event":"service.ready"');
      expect(repository.close).toHaveBeenCalledOnce();
    },
  );
});

describe("[MU-A] one tenant runtime started and stopped as a handle", () => {
  function tenantInput(extra: Partial<StartTenantRuntimeInput> = {}): StartTenantRuntimeInput {
    const sources = {
      provider: { resolve: boundary.key },
      keys: { kind: "systemd-credential", productionSuitable: true, resolve: boundary.key },
    } as unknown as StartTenantRuntimeInput["sources"];
    return {
      tenantId: "tenant-a",
      configuration: configuration as never,
      magpieModels: {
        configuration,
        prices: new Map(),
        automaticRefs: new Set(),
      } as never,
      sources,
      workerTokenPath: "/fixture-token.json",
      output,
      errorOutput: errors,
      ...extra,
    };
  }
  it("returns a ready handle without touching process signals and stops idempotently", async () => {
    const handle = await Promise.all([startTenantRuntime(tenantInput()), settle()]).then(
      ([started]) => started,
    );
    expect(handle.tenantId).toBe("tenant-a");
    expect(handle.listenPath).toBeUndefined();
    expect(handle.listenPort).toBeUndefined();
    expect(stdout).toContain('"event":"service.ready"');
    expect(signal).toBeUndefined();
    await handle.stop();
    await handle.stop();
    expect(repository.close).toHaveBeenCalledOnce();
    expect(boundary.stopWorker).toHaveBeenCalledOnce();
    expect(stdout).not.toContain('"event":"service.stopped"');
  });
  it("reports authority loss to every handler, including one registered after the loss", async () => {
    const handle = await startTenantRuntime(tenantInput());
    const early = vi.fn();
    handle.onAuthorityLost(early);
    const error = new Error("AGENT_AUTHORITY_LOST");
    boundary.authority.mock.calls[0]?.[0].onLost(error, { msSinceLastRenewal: 12_000 });
    await settle();
    expect(early).toHaveBeenCalledWith(error);
    const late = vi.fn();
    handle.onAuthorityLost(late);
    await settle();
    expect(late).toHaveBeenCalledWith(error);
    expect(boundary.stopWorker).toHaveBeenCalledOnce();
    await handle.stop();
    expect(process.exitCode).not.toBe(1);
  });
  it("logs and survives an authority-lost handler that throws, and still tells the other handlers", async () => {
    const handle = await startTenantRuntime(tenantInput());
    const other = vi.fn();
    handle.onAuthorityLost(() => {
      throw new Error("HANDLER_FAILED");
    });
    handle.onAuthorityLost(other);
    boundary.authority.mock.calls[0]?.[0].onLost(new Error("AGENT_AUTHORITY_LOST"), {
      msSinceLastRenewal: 12_000,
    });
    await settle();
    expect(other).toHaveBeenCalledOnce();
    expect(stderr).toContain('"event":"authority.lost_handler_failed"');
    await handle.stop();
  });
  it("asks the injected execution worker launcher to start before reading the worker binding", async () => {
    const ensureStarted = vi.fn(async () => {
      boundary.events.push("worker.ensure-started");
    });
    boundary.boot.mockImplementation(async () => {
      boundary.events.push("worker.binding-read");
      return {
        ...authority,
        deploymentId: authority.id,
        workerInstanceId: `execution-worker:${authority.id}`,
        workerBootId: "worker-boot",
      };
    });
    const handle = await startTenantRuntime(tenantInput({ executionWorker: { ensureStarted } }));
    expect(ensureStarted).toHaveBeenCalledOnce();
    expect(boundary.events.indexOf("worker.ensure-started")).toBeLessThan(
      boundary.events.indexOf("worker.binding-read"),
    );
    await handle.stop();
  });
  it("passes the shared read-thread budget to the repository and borrows the shared Pi pool without closing it", async () => {
    const budget = { tryAcquire: vi.fn(() => true), release: vi.fn() };
    const shared = { prepare: vi.fn(), close: vi.fn() };
    const handle = await startTenantRuntime(
      tenantInput({
        shared: { extraReadThreadBudget: budget, piFilePreparationPool: shared as never },
      }),
    );
    expect(boundary.open.mock.calls[0]?.[0]).toMatchObject({ extraReadThreadBudget: budget });
    expect(boundary.sandbox.mock.calls.length).toBe(1);
    const prepare = boundary.sandbox.mock.calls[0]?.[0].createPiFilePreparation();
    expect(prepare).toBe(shared.prepare);
    await handle.stop();
    expect(shared.close).not.toHaveBeenCalled();
  });
  it("listens on the requested unix socket and reports it as the listen path", async () => {
    const f = web();
    const handle = await startTenantRuntime(
      tenantInput({ listen: { kind: "unix", path: "/fixture-state/web/tenant-a.sock" } }),
    );
    expect(boundary.http.mock.calls[0]?.[0]).toMatchObject({
      listenUnixSocketPath: "/fixture-state/web/tenant-a.sock",
    });
    expect(handle.listenPath).toBe("/fixture-state/web/tenant-a.sock");
    expect(handle.listenPort).toBeUndefined();
    expect(handle.health).toBeDefined();
    expect(stdout).toContain('"listenPath":"/fixture-state/web/tenant-a.sock"');
    expect(stdout).not.toContain('"listenPort"');
    await handle.stop();
    expect(f.http.close).toHaveBeenCalledOnce();
  });
  it("keeps tcp listening and the port report when no unix socket is asked for", async () => {
    web();
    const handle = await startTenantRuntime(tenantInput());
    expect(boundary.http.mock.calls[0]?.[0]).not.toHaveProperty("listenUnixSocketPath");
    expect(handle.listenPort).toBe(mockListenPort);
    expect(handle.listenPath).toBeUndefined();
    await handle.stop();
  });
  it("rejects with the startup error and releases owned resources when startup fails", async () => {
    boundary.connect.mockResolvedValue({ payload: { ready: false } });
    const pending = startTenantRuntime(tenantInput());
    const outcome = expect(pending).rejects.toBeInstanceOf(Error);
    await vi.advanceTimersByTimeAsync(400);
    await outcome;
    expect(repository.close).toHaveBeenCalledOnce();
    expect(stdout).not.toContain('"event":"service.ready"');
  });
  it("bounds stop() with the given timeout, and a later stop() waits for the same shutdown without closing twice", async () => {
    let release: () => void = () => undefined;
    boundary.admissionStop.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const handle = await startTenantRuntime(tenantInput());
    const stopping = handle.stop(500);
    const outcome = expect(stopping).rejects.toMatchObject({
      code: TENANT_RUNTIME_ERROR_CODES.STOP_TIMEOUT,
    });
    await vi.advanceTimersByTimeAsync(600);
    await outcome;
    let finished = false;
    const again = handle.stop().then(() => {
      finished = true;
    });
    await settle();
    expect(finished).toBe(false);
    release();
    await again;
    expect(finished).toBe(true);
    expect(boundary.admissionStop).toHaveBeenCalledOnce();
    expect(repository.close).toHaveBeenCalledOnce();
  });
  it("starts, stops and starts again without leaving the first runtime's resources behind", async () => {
    for (let round = 0; round < 3; round += 1) {
      const handle = await startTenantRuntime(tenantInput());
      await handle.stop();
    }
    expect(boundary.open).toHaveBeenCalledTimes(3);
    expect(repository.close).toHaveBeenCalledTimes(3);
    expect(boundary.admissionStop).toHaveBeenCalledTimes(3);
    expect(boundary.payloadStop).toHaveBeenCalledTimes(3);
    expect(boundary.stopWorker).toHaveBeenCalledTimes(3);
    expect(lease.stop).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });
});
