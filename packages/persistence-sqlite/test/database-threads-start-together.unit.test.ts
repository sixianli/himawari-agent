import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteProductStateRepository } from "../src/product-state-repository.ts";
import { SqliteExecutionContext } from "../src/sqlite-execution-context.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function open() {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-database-threads-"));
  roots.push(stateRoot);
  await copyMigratedDatabase(path.join(stateRoot, "product.sqlite"));
  const options = { stateRoot, minimumFreeBytes: 0, now: () => "2026-12-24T00:00:00.000Z" };
  return () => SqliteProductStateRepository.open(options);
}

describe("打开产品库时三个数据库线程一起启动 [ADR-0373]", () => {
  it("写、检查点、读三个线程不再一个等一个，打开只花一个线程的启动时间", async () => {
    const start = SqliteExecutionContext.start.bind(SqliteExecutionContext);
    let starting = 0;
    let together = 0;
    vi.spyOn(SqliteExecutionContext, "start").mockImplementation(async (...input) => {
      starting += 1;
      together = Math.max(together, starting);
      try {
        return await start(...input);
      } finally {
        starting -= 1;
      }
    });
    const repository = await (await open())();
    await repository.close();
    expect(together).toBe(3);
  });

  it.each([1, 2, 3])(
    "第 %i 个线程起不来时报它的错，另外两个都关掉，锁也放开，下次还能打开",
    async (broken) => {
      const start = SqliteExecutionContext.start.bind(SqliteExecutionContext);
      const closed: boolean[] = [];
      let calls = 0;
      const spy = vi.spyOn(SqliteExecutionContext, "start").mockImplementation(async (...input) => {
        calls += 1;
        if (calls === broken) throw new Error(`thread ${broken} did not start`);
        const context = await start(...input);
        const index = closed.push(false) - 1;
        const close = context.close.bind(context);
        context.close = async () => {
          closed[index] = true;
          await close();
        };
        return context;
      });
      const opening = await open();
      await expect(opening()).rejects.toThrow(`thread ${broken} did not start`);
      expect(closed).toEqual([true, true]);
      spy.mockRestore();
      const repository = await opening();
      await repository.close();
    },
  );
});
