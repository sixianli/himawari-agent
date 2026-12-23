import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  allocatedBytes,
  decideDiskRoom,
  fastestGrowing,
  isMountpoint,
} from "../src/user-computer/disk-room.ts";

const GIB = 1024 ** 3;
const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

const opening = {
  freeBytes: 89 * GIB,
  reserveBytes: 20 * GIB,
  startBytes: 4 * GIB,
  ownBytes: 0,
  copyBytes: 0,
  runningLineBytes: [],
};

describe("[I-261223-ff65] 开项目电脑要不要等磁盘", () => {
  it("生产机真剩 89 GB 就开得出来；反向：真的只剩预留那些就等", () => {
    expect(decideDiskRoom(opening)).toEqual({
      neededBytes: 4 * GIB,
      roomBytes: 69 * GIB,
      enough: true,
    });
    expect(decideDiskRoom({ ...opening, freeBytes: 23 * GIB }).enough).toBe(false);
  });

  it("只替开着的项目电脑留还没用到的起步空间；用过了的不重复留", () => {
    const running = { ...opening, freeBytes: 30 * GIB };
    expect(decideDiskRoom({ ...running, runningLineBytes: [GIB, 9 * GIB] })).toEqual({
      neededBytes: 4 * GIB,
      roomBytes: 7 * GIB,
      enough: true,
    });
    expect(decideDiskRoom({ ...running, runningLineBytes: [0, 0] }).enough).toBe(false);
  });

  it("从留好的起点开要放得下那份拷贝；停过的线再开只算还差的；反向：剩的比预留还少时，用得再多也得等", () => {
    expect(decideDiskRoom({ ...opening, copyBytes: 12 * GIB }).neededBytes).toBe(12 * GIB);
    expect(decideDiskRoom({ ...opening, ownBytes: 3 * GIB }).neededBytes).toBe(GIB);
    const large = { ...opening, ownBytes: 9 * GIB };
    expect(decideDiskRoom({ ...large, freeBytes: 20 * GIB }).enough).toBe(true);
    expect(decideDiskRoom({ ...large, freeBytes: 19 * GIB }).enough).toBe(false);
  });

  it("磁盘文件按真占的算，不按上限算；没有的文件算 0", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "himawari-disk-room-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const image = path.join(root, "disk.img");
    await writeFile(image, Buffer.alloc(1024 * 1024, 1));
    const handle = await open(image, "r+");
    await handle.truncate(10 * GIB);
    await handle.sync();
    await handle.close();
    expect(await allocatedBytes(image)).toBeGreaterThanOrEqual(1024 * 1024);
    expect(await allocatedBytes(image)).toBeLessThan(16 * 1024 * 1024);
    expect(await allocatedBytes(path.join(root, "missing.img"))).toBe(0);
    expect(await isMountpoint(root)).toBe(false);
    expect(await isMountpoint(path.join(root, "missing"))).toBe(false);
  });
});

describe("磁盘快满时停哪一台", () => {
  it("停涨得最多的；反向：谁都没涨就谁也不停", () => {
    const before = new Map([
      ["a", 9 * GIB],
      ["b", GIB],
    ]);
    const now = new Map([
      ["a", 9 * GIB],
      ["b", 3 * GIB],
      ["c", GIB],
    ]);
    expect(fastestGrowing(before, now)).toBe("b");
    expect(fastestGrowing(now, now)).toBeNull();
    expect(fastestGrowing(now, new Map([["a", GIB]]))).toBeNull();
  });
});
