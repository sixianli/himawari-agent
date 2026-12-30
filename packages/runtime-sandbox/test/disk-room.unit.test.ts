import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  allocatedBytes,
  decideDiskRoom,
  fillingTheDisk,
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

describe("[I-261223-ff65] 磁盘快满时停哪一台", () => {
  const KIB = 1024;
  const MIB = 1024 * KIB;
  const sampledEveryMs = 60_000;
  const grew = (
    bytes: Record<string, readonly [number | undefined, number]>,
    { freeBytes = 19 * GIB, elapsedMs = sampledEveryMs } = {},
  ) => {
    const taken = Object.entries(bytes);
    return fillingTheDisk({
      before: {
        atMs: 0,
        bytes: new Map(
          taken.flatMap(([key, [before]]) =>
            before === undefined ? [] : [[key, before] as const],
          ),
        ),
      },
      now: { atMs: elapsedMs, bytes: new Map(taken.map(([key, [, now]]) => [key, now])) },
      freeBytes,
      sampledEveryMs,
    });
  };

  it("停涨得最多的；反向：谁都没涨、变小了，就谁也不停", () => {
    expect(grew({ a: [9 * GIB, 9 * GIB], b: [GIB, 3 * GIB], c: [GIB, 2 * GIB] })).toBe("b");
    expect(grew({ a: [9 * GIB, 9 * GIB], b: [3 * GIB, GIB] })).toBeNull();
  });

  it("反向：安静的那台只晚落盘了一个 4 KiB 的块，不停；真 ext4 磁盘上量到的就是这样", () => {
    expect(grew({ quiet: [69_868 * KIB, 69_872 * KIB] })).toBeNull();
    expect(
      grew({ quiet: [69_868 * KIB, 69_872 * KIB] }, { freeBytes: 1023 * MIB, elapsedMs: 400 }),
    ).toBeNull();
  });

  it("反向：刚开起来的那台，磁盘里原来就有的东西不算涨；下一次看才知道它涨没涨", () => {
    expect(grew({ reopened: [undefined, 9 * GIB] })).toBeNull();
    expect(grew({ reopened: [undefined, 9 * GIB], b: [GIB, 2 * GIB] })).toBe("b");
  });

  it("照这个速度一天之内会写满就停；剩得越少，涨得慢的也停", () => {
    expect(grew({ slow: [GIB, GIB + 5 * MIB] })).toBeNull();
    expect(grew({ slow: [GIB, GIB + 5 * MIB] }, { freeBytes: 5 * GIB })).toBe("slow");
    expect(
      grew({ slow: [GIB, GIB + 5 * MIB] }, { freeBytes: 5 * GIB, elapsedMs: 10 * sampledEveryMs }),
    ).toBeNull();
  });

  it("一点不剩时，在涨的就停；反向：没涨的还是不停", () => {
    expect(grew({ slow: [GIB, GIB + 4 * KIB] }, { freeBytes: 0 })).toBe("slow");
    expect(grew({ quiet: [GIB, GIB] }, { freeBytes: 0 })).toBeNull();
  });
});
