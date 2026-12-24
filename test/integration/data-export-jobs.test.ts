import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ApplicationPortError, PORT_ERROR_CODES } from "@himawari-agent/application";
import { gatewayV2MessageSchema } from "@himawari-agent/gateway-contracts";
import { parsePortable, verifyIntegrity } from "@himawari-agent/persistence-sqlite";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { DATA_PACK_ROOT } from "../../apps/agent-service/src/data-pack/build-data-pack.ts";
import {
  DATA_EXPORT_ATTEMPTS,
  DATA_EXPORT_INTERRUPTED,
  DATA_EXPORT_KEY_LIMIT,
  DATA_EXPORT_RETENTION_MS,
  type DataExportJobs,
} from "../../apps/agent-service/src/data-pack/data-export-jobs.ts";
import {
  deviceExportArchive,
  ProductionDataExportControl,
  productionDataExportJobs,
} from "../../apps/agent-service/src/production-data-export.ts";
import {
  openSide,
  SECRET_API_KEY,
  SECRETS,
  type Side,
  seedEverything,
  seedMemory,
} from "./data-export-fixture.ts";
import { storedPayloads } from "./data-pack-fixture.ts";

const START = "2026-11-02T00:00:00.000Z";
const later = (milliseconds: number) => new Date(Date.parse(START) + milliseconds).toISOString();
const opened: Side[] = [];
const started: DataExportJobs[] = [];
afterEach(async () => {
  await Promise.all(started.splice(0).map((jobs) => jobs.close()));
  for (const side of opened.splice(0)) {
    side.database.close();
    rmSync(side.directory, { recursive: true, force: true });
  }
});

async function openExportSide(name: string): Promise<Side> {
  const side = await openSide(name);
  opened.push(side);
  return side;
}

const exportsOf = (side: Side) => path.join(side.directory, "data", "data-exports");
const packFolders = (side: Side) =>
  existsSync(exportsOf(side))
    ? readdirSync(exportsOf(side)).filter((name) => !name.startsWith("job.json"))
    : [];

function packEntries(archive: Uint8Array): Map<string, Uint8Array> {
  return new Map(
    Object.entries(unzipSync(new Uint8Array(archive))).map(([name, content]) => {
      expect(name.startsWith(`${DATA_PACK_ROOT}/`)).toBe(true);
      return [name.slice(DATA_PACK_ROOT.length + 1), content];
    }),
  );
}

function memoryPart(files: ReadonlyMap<string, Uint8Array>): Map<string, Uint8Array> {
  return new Map(
    [...files]
      .filter(([name]) => name.startsWith("记忆和规则/"))
      .map(([name, content]) => [name.slice("记忆和规则/".length), content]),
  );
}

function pausedAt(side: Side, ref: string) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached = () => {};
  const arrived = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let calls = 0;
  const protector = new Proxy(side.protector, {
    get(target, property, receiver) {
      if (property === "unprotect")
        return async (...arguments_: Parameters<Side["protector"]["unprotect"]>) => {
          calls += 1;
          if (arguments_[0].payload.ref === ref) {
            reached();
            await gate;
          }
          return target.unprotect(...arguments_);
        };
      return Reflect.get(target, property, receiver);
    },
  });
  return { protector, arrived, release, calls: () => calls };
}

async function gateway(
  side: Side,
  protector: Side["protector"] = side.protector,
  now: () => string = () => START,
) {
  side.database.pragma("wal_checkpoint(TRUNCATE)");
  const announced: { readonly exportId: string; readonly state: string }[] = [];
  const jobs = productionDataExportJobs({
    ownerId: side.ownerId,
    agentId: side.agentId,
    stateRoot: side.directory,
    databasePath: path.join(side.directory, "product.sqlite"),
    protector,
    payloads: () => storedPayloads(side),
    now,
    onFinished: (outcome) => announced.push(outcome),
  });
  started.push(jobs);
  jobs.resume();
  const control = new ProductionDataExportControl({
    configuration: { ownerId: side.ownerId, agentId: side.agentId },
    jobs,
    clock: { now },
  });
  const message = (
    kind: "command" | "query",
    type: string,
    payload: unknown,
    actorType = "owner",
    key = `key-${randomUUID()}`,
  ) =>
    gatewayV2MessageSchema.parse({
      schemaVersion: "gateway.v2",
      kind,
      type,
      messageId: `message-${type}`,
      correlationId: `correlation-${type}`,
      causationId: null,
      dataClassification: "private",
      risk: kind === "command" ? "high" : "low",
      authorizationRef: kind === "command" ? "authorization-export" : null,
      scope: { ownerId: side.ownerId, agentId: side.agentId },
      authority: { deploymentId: "deployment-01", authorityEpoch: 1, fencingToken: 1 },
      actor: { actorType, actorId: actorType === "owner" ? side.ownerId : "agent-service" },
      ...(kind === "command" ? { idempotencyKey: key } : {}),
      payload,
    });
  const cancel = (exportId: string) =>
    control.execute(message("command", "data.export.cancel", { exportId }) as never);
  const startWith = (key: string) =>
    control.execute(message("command", "data.export.start", {}, "owner", key) as never);
  const start = async (actorType = "owner") =>
    (await control.execute(message("command", "data.export.start", {}, actorType) as never))
      .resultRef;
  const status = async (exportId: string | null) => {
    const snapshot = await control.query(
      message("query", "data.export.status.read", { exportId }) as never,
    );
    const parsed = gatewayV2MessageSchema.parse(snapshot);
    if (parsed.type !== "data.export.status.snapshot") throw new Error("snapshot");
    return parsed.payload;
  };
  const settled = async (exportId: string) => {
    for (let attempt = 0; attempt < 1_000; attempt += 1) {
      const payload = await status(exportId);
      if (payload.state !== "running") return payload;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("export did not settle");
  };
  const archive = deviceExportArchive({ ownerId: side.ownerId, jobs });
  const download = (exportId: string, ownerId: string = side.ownerId) =>
    archive({ authentication: { ownerId }, exportId });
  const exported = async () => {
    const exportId = await start();
    const ready = await settled(exportId);
    const file = download(exportId);
    if (ready.state !== "ready" || !ready.result || !file) throw new Error("export");
    return { result: ready.result, archive: readFileSync(file.filePath) };
  };
  return { announced, jobs, start, startWith, cancel, status, settled, download, exported };
}

describe("[P1-6] 导出任务", () => {
  it("导出 zip：清单校验通过，条目数与进度结果一致，且不含任何机密明文", async () => {
    const side = await openExportSide("http-positive");
    await seedEverything(side);
    const { result, archive } = await (await gateway(side)).exported();
    expect(result.fileName).toBe("himawari-export-2026-11-02.zip");
    const everything = packEntries(archive);
    const files = memoryPart(everything);
    const manifest = verifyIntegrity(files, side.migrationSequence);
    parsePortable(files, side.migrationSequence);
    expect(result.memories).toBe(manifest.counts.memories);
    expect(manifest.counts.memories).toBeGreaterThan(0);
    expect(manifest.withheld.memories).toBe(3);
    expect(manifest.withheld.texts).toBe(8);
    expect(manifest.withheld.rules).toBe(1);
    expect(result.withheld).toBe(8);
    expect(result.rules).toBe(4);
    expect(manifest.counts.enforcedRules).toBe(4);
    expect(files.has("RULES.md")).toBe(true);
    expect(files.has("sealed/sealed.enc")).toBe(false);
    const text = Buffer.concat([...everything.values()].map((file) => Buffer.from(file))).toString(
      "utf8",
    );
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it("含机密的短文字（实体名等）换成占位符后，也计入扣留处数", async () => {
    const side = await openExportSide("http-short");
    await seedEverything(side);
    side.database
      .prepare("INSERT INTO memory_entities (memory_id, name) VALUES ('m-plain', ?)")
      .run(`密钥 ${SECRET_API_KEY}`);
    const { result, archive } = await (await gateway(side)).exported();
    expect(result.withheld).toBe(9);
    const text = Object.values(unzipSync(new Uint8Array(archive)))
      .map((file) => Buffer.from(file).toString("utf8"))
      .join("\n");
    expect(text).not.toContain(SECRET_API_KEY);
    expect(text).toContain("[已扣留:");
  });

  it("反向：没有任何规则时，规则条数是 0，压缩包照常带 RULES.md", async () => {
    const side = await openExportSide("http-no-rules");
    await seedMemory(side, { id: "m-only", text: "喜欢喝茶" });
    const { result, archive } = await (await gateway(side)).exported();
    expect(result.rules).toBe(0);
    expect(
      Buffer.from(memoryPart(packEntries(archive)).get("RULES.md") ?? []).toString("utf8"),
    ).toContain("共 0 条存下来的规则");
  });

  it("[iOS] 经网关开始导出、查进度、取结果：取到的文件和进度结果里的大小、摘要一致", async () => {
    const side = await openExportSide("gateway-positive");
    await seedEverything(side);
    const { announced, start, status, settled, download } = await gateway(side);
    expect(await status(null)).toMatchObject({ exportId: null, state: "none", result: null });
    const exportId = await start();
    expect(exportId).toMatch(/^data-export:[A-Za-z0-9_-]{22}$/u);
    const ready = await settled(exportId);
    expect(ready).toMatchObject({
      exportId,
      state: "ready",
      startedAt: "2026-11-02T00:00:00.000Z",
      finishedAt: "2026-11-02T00:00:00.000Z",
      failureCode: null,
    });
    if (!ready.result) throw new Error("result");
    expect(ready.result.fileName).toBe("himawari-export-2026-11-02.zip");
    expect(ready.result.expiresAt).toBe(later(DATA_EXPORT_RETENTION_MS));
    const prepared = download(exportId);
    if (!prepared) throw new Error("download");
    expect(prepared.mediaType).toBe("application/zip");
    expect(prepared.fileName).toBe(ready.result.fileName);
    const bytes = readFileSync(prepared.filePath);
    expect(prepared.sizeBytes).toBe(ready.result.sizeBytes);
    expect(bytes.byteLength).toBe(ready.result.sizeBytes);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(ready.result.sha256);
    expect(await status(null)).toEqual(await status(exportId));
    expect(announced).toEqual([{ exportId, state: "ready" }]);
    expect((await status(exportId)).state).toBe("ready");
  });

  it("[iOS] 反向：不认识的编号是 expired 且没有结果；换了主人、编号不对都拿不到文件", async () => {
    const side = await openExportSide("gateway-negative");
    await seedEverything(side);
    const { start, status, settled, download } = await gateway(side);
    const unknown = "data-export:AAAAAAAAAAAAAAAAAAAAAA";
    expect(await status(unknown)).toMatchObject({
      exportId: unknown,
      state: "expired",
      startedAt: null,
      result: null,
    });
    const exportId = await start();
    expect((await settled(exportId)).state).toBe("ready");
    expect(download(exportId)).toBeDefined();
    expect(download(exportId, "someone-else")).toBeUndefined();
    expect(download(unknown)).toBeUndefined();
    await expect(start("system")).rejects.toThrow("DATA_EXPORT_OWNER_REQUIRED");
  });

  it("[iOS] 生成失败时进度是 failed 并带原因，取不到文件；再开始一次可以成功", async () => {
    const side = await openExportSide("gateway-failed");
    await seedEverything(side);
    let failures = 1;
    const flaky = new Proxy(side.protector, {
      get(target, property, receiver) {
        if (property === "unprotect")
          return async (...arguments_: Parameters<Side["protector"]["unprotect"]>) => {
            if (failures-- > 0) throw new Error("DATA_EXPORT_PAYLOAD_UNAVAILABLE");
            return target.unprotect(...arguments_);
          };
        return Reflect.get(target, property, receiver);
      },
    });
    const { start, settled, download } = await gateway(side, flaky);
    const failedId = await start();
    const failed = await settled(failedId);
    expect(failed).toMatchObject({
      state: "failed",
      failureCode: "DATA_EXPORT_PAYLOAD_UNAVAILABLE",
      result: null,
    });
    expect(download(failedId)).toBeUndefined();
    expect(packFolders(side)).toEqual([]);
    const retryId = await start();
    expect(retryId).not.toBe(failedId);
    expect((await settled(retryId)).state).toBe("ready");
    expect((await settled(failedId)).state).toBe("expired");
  });

  it("[iOS] 生成中再点开始得到同一个编号；过了保留时间结果作废", async () => {
    const side = await openExportSide("gateway-running");
    await seedEverything(side);
    let now = "2026-11-02T00:00:00.000Z";
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = new Proxy(side.protector, {
      get(target, property, receiver) {
        if (property === "unprotect")
          return async (...arguments_: Parameters<Side["protector"]["unprotect"]>) => {
            await gate;
            return target.unprotect(...arguments_);
          };
        return Reflect.get(target, property, receiver);
      },
    });
    const { start, status, settled, download } = await gateway(side, held, () => now);
    const first = await start();
    expect((await status(first)).state).toBe("running");
    expect(await start()).toBe(first);
    expect(download(first)).toBeUndefined();
    release();
    expect((await settled(first)).state).toBe("ready");
    now = later(DATA_EXPORT_RETENTION_MS - 1);
    expect((await status(first)).state).toBe("ready");
    now = later(DATA_EXPORT_RETENTION_MS);
    expect(await status(first)).toMatchObject({ state: "expired", result: null });
    expect(download(first)).toBeUndefined();
    expect(readdirSync(exportsOf(side))).toEqual([]);
  });

  it("[iOS] 同一个确认键重发开始，得到同一个编号且不作废已生成的结果；换一个键才重新生成", async () => {
    const side = await openExportSide("gateway-idempotent");
    await seedEverything(side);
    const { startWith, settled } = await gateway(side);
    const first = await startWith("export-key-1");
    expect(first.replayed).toBe(false);
    expect((await settled(first.resultRef)).state).toBe("ready");
    expect(await startWith("export-key-1")).toEqual({
      resultRef: first.resultRef,
      replayed: true,
    });
    expect((await settled(first.resultRef)).state).toBe("ready");
    const second = await startWith("export-key-2");
    expect(second.resultRef).not.toBe(first.resultRef);
    expect((await settled(second.resultRef)).state).toBe("ready");
    expect((await settled(first.resultRef)).state).toBe("expired");
  });

  it("[iOS] 生成中另一个确认键拿到同一个编号，之后用这个键重发仍是它；失败或过期后同一个键能重新生成", async () => {
    const side = await openExportSide("gateway-keys");
    await seedEverything(side);
    let now = "2026-11-02T00:00:00.000Z";
    let release = () => {};
    let gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let failures = 0;
    const held = new Proxy(side.protector, {
      get(target, property, receiver) {
        if (property === "unprotect")
          return async (...arguments_: Parameters<Side["protector"]["unprotect"]>) => {
            await gate;
            if (failures > 0) {
              failures -= 1;
              throw new Error("DATA_EXPORT_PAYLOAD_UNAVAILABLE");
            }
            return target.unprotect(...arguments_);
          };
        return Reflect.get(target, property, receiver);
      },
    });
    const { startWith, settled, status } = await gateway(side, held, () => now);
    const first = await startWith("key-a");
    expect(await startWith("key-b")).toEqual({ resultRef: first.resultRef, replayed: false });
    release();
    expect((await settled(first.resultRef)).state).toBe("ready");
    expect(await startWith("key-b")).toEqual({ resultRef: first.resultRef, replayed: true });
    now = later(DATA_EXPORT_RETENTION_MS);
    expect((await status(first.resultRef)).state).toBe("expired");
    const afterExpiry = await startWith("key-a");
    expect(afterExpiry.replayed).toBe(false);
    expect(afterExpiry.resultRef).not.toBe(first.resultRef);
    expect((await settled(afterExpiry.resultRef)).state).toBe("ready");
    failures = 1;
    gate = Promise.resolve();
    const failing = await startWith("key-c");
    expect((await settled(failing.resultRef)).state).toBe("failed");
    const retried = await startWith("key-c");
    expect(retried.replayed).toBe(false);
    expect(retried.resultRef).not.toBe(failing.resultRef);
    expect((await settled(retried.resultRef)).state).toBe("ready");
  });

  it("[iOS] 生成中确认键满了得到冲突，已用过的键重发仍是同一个编号", async () => {
    const side = await openExportSide("gateway-conflict");
    await seedEverything(side);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = new Proxy(side.protector, {
      get(target, property, receiver) {
        if (property === "unprotect")
          return async (...arguments_: Parameters<Side["protector"]["unprotect"]>) => {
            await gate;
            return target.unprotect(...arguments_);
          };
        return Reflect.get(target, property, receiver);
      },
    });
    const { startWith, settled } = await gateway(side, held);
    const first = await startWith("key-0");
    for (let index = 1; index < DATA_EXPORT_KEY_LIMIT; index += 1)
      expect((await startWith(`key-${index}`)).resultRef).toBe(first.resultRef);
    const full = await startWith("key-full").catch((error: unknown) => error);
    expect(full).toBeInstanceOf(ApplicationPortError);
    expect(full).toMatchObject({ code: PORT_ERROR_CODES.CONFLICT });
    expect(await startWith("key-1")).toEqual({ resultRef: first.resultRef, replayed: true });
    release();
    expect((await settled(first.resultRef)).state).toBe("ready");
  });

  it("[iOS] 生成中的进度是真实计数：已读出几段文字、一共几段，结束后不再给进度", async () => {
    const side = await openExportSide("gateway-progress");
    await seedEverything(side);
    const paused = pausedAt(side, "payload-m-plain");
    const { start, status, settled } = await gateway(side, paused.protector);
    const exportId = await start();
    await paused.arrived;
    await expect
      .poll(async () => (await status(exportId)).progress)
      .toMatchObject({ stage: "memory", textsRead: paused.calls() - 1 });
    const running = await status(exportId);
    expect(running.state).toBe("running");
    expect(running.result).toBeNull();
    expect(running.progress?.textsTotal).toBeGreaterThan(running.progress?.textsRead ?? 0);
    paused.release();
    const ready = await settled(exportId);
    expect(ready.state).toBe("ready");
    expect(ready.progress).toBeNull();
  });

  it("[iOS] 取消正在生成的导出：状态变成 cancelled，不再解密，放开后也不会变回 ready；重发取消是 replayed，之后能重新开始", async () => {
    const side = await openExportSide("gateway-cancel");
    await seedEverything(side);
    const paused = pausedAt(side, "payload-m-plain");
    const { start, cancel, status, settled, download } = await gateway(side, paused.protector);
    const exportId = await start();
    await paused.arrived;
    expect(await cancel(exportId)).toEqual({ resultRef: exportId, replayed: false });
    const callsAtCancel = paused.calls();
    expect(await status(exportId)).toMatchObject({
      state: "cancelled",
      progress: null,
      result: null,
      finishedAt: "2026-11-02T00:00:00.000Z",
    });
    paused.release();
    for (let attempt = 0; attempt < 200 && packFolders(side).length > 0; attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(packFolders(side)).toEqual([]);
    expect(paused.calls()).toBe(callsAtCancel);
    expect((await status(exportId)).state).toBe("cancelled");
    expect(await cancel(exportId)).toEqual({ resultRef: exportId, replayed: true });
    expect(download(exportId)).toBeUndefined();
    const again = await start();
    expect(again).not.toBe(exportId);
    expect((await settled(again)).state).toBe("ready");
    expect(download(again)).toBeDefined();
    expect(await cancel(again)).toEqual({ resultRef: again, replayed: false });
    expect(await status(again)).toMatchObject({ state: "cancelled", result: null });
    expect(await status(null)).toMatchObject({ exportId: null, state: "none" });
    expect(download(again)).toBeUndefined();
    expect(packFolders(side)).toEqual([]);
  });

  it("[iOS] 反向：取消不认识的编号是 404，取消已失败的是冲突", async () => {
    const side = await openExportSide("gateway-cancel-negative");
    await seedEverything(side);
    const broken = new Proxy(side.protector, {
      get(target, property, receiver) {
        if (property === "unprotect")
          return async () => {
            throw new Error("DATA_EXPORT_PAYLOAD_UNAVAILABLE");
          };
        return Reflect.get(target, property, receiver);
      },
    });
    const { start, cancel, settled } = await gateway(side, broken);
    await expect(cancel("data-export:AAAAAAAAAAAAAAAAAAAAAA")).rejects.toMatchObject({
      code: PORT_ERROR_CODES.NOT_FOUND,
    });
    const failed = await start();
    expect((await settled(failed)).state).toBe("failed");
    await expect(cancel(failed)).rejects.toMatchObject({ code: PORT_ERROR_CODES.CONFLICT });
    expect((await settled(failed)).state).toBe("failed");
  });

  it("[iOS] 服务重启：没打完的包接着用同一个编号重新打，打好的包还能下载，到点照样删", async () => {
    const side = await openExportSide("gateway-restart");
    await seedEverything(side);
    const paused = pausedAt(side, "payload-m-plain");
    const before = await gateway(side, paused.protector);
    const exportId = await before.start();
    await paused.arrived;
    await before.jobs.close();
    paused.release();
    expect(before.announced).toEqual([]);

    let now = START;
    const after = await gateway(side, side.protector, () => now);
    expect((await after.status(null)).exportId).toBe(exportId);
    expect((await after.settled(exportId)).state).toBe("ready");
    expect(after.announced).toEqual([{ exportId, state: "ready" }]);
    await after.jobs.close();

    const again = await gateway(side, side.protector, () => now);
    expect((await again.status(exportId)).state).toBe("ready");
    expect(existsSync(again.download(exportId)?.filePath ?? "")).toBe(true);
    expect(again.announced).toEqual([]);
    await again.jobs.close();

    now = later(DATA_EXPORT_RETENTION_MS);
    const expired = await gateway(side, side.protector, () => now);
    expect((await expired.status(null)).state).toBe("none");
    expect(readdirSync(exportsOf(side))).toEqual([]);
  });

  it("[iOS] 反向：每次重启都没打完，到上限就写明失败，不会一直重来；坏掉的任务记录当作没有导出过", async () => {
    const side = await openExportSide("gateway-restart-limit");
    await seedEverything(side);
    const paused = pausedAt(side, "payload-m-plain");
    let last = await gateway(side, paused.protector);
    const exportId = await last.start();
    for (let restart = 1; restart < DATA_EXPORT_ATTEMPTS; restart += 1) {
      await last.jobs.close();
      last = await gateway(side, paused.protector);
      expect((await last.status(exportId)).state).toBe("running");
    }
    await last.jobs.close();
    const limited = await gateway(side, paused.protector);
    expect(await limited.status(exportId)).toMatchObject({
      state: "failed",
      failureCode: DATA_EXPORT_INTERRUPTED,
    });
    expect(limited.announced).toEqual([{ exportId, state: "failed" }]);
    expect(packFolders(side)).toEqual([]);
    paused.release();
    await limited.jobs.close();

    writeFileSync(path.join(exportsOf(side), "job.json"), "{");
    const broken = await gateway(side);
    expect((await broken.status(null)).state).toBe("none");
    expect((await broken.settled(await broken.start())).state).toBe("ready");
  });
});
