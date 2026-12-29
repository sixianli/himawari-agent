import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  lineMemoryNeeded,
  ProjectMemory,
  readLineMemory,
} from "../src/user-computer/line-memory.ts";

const GIB = 1024 ** 3;
const BOUNDS = { usualBytes: 4 * GIB, mostBytes: 10 * GIB };

describe("[ADR-0414-D11] 按真用掉的内存定项目电脑多大", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "line-memory-"));
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  const needed = (usedBytes: number, ranOut = false) =>
    lineMemoryNeeded({ usedBytes, ranOut }, 4 * GIB, BOUNDS) / GIB;

  it("用得多的给一倍半，被系统杀过的至少翻倍；反向：用得少的还是平常那么大，再多也不超过这台机器给得出的", () => {
    expect(needed(3 * GIB)).toBe(4.5);
    expect(needed(1 * GIB, true)).toBe(8);
    expect(needed(1 * GIB)).toBe(4);
    expect(needed(9 * GIB)).toBe(10);
  });

  it("读的是程序自己占的，文件缓存不算；反向：读不到就是不知道，不当成 0", async () => {
    const group = path.join(directory, "group");
    await mkdir(group);
    await writeFile(
      path.join(group, "memory.stat"),
      `anon ${GIB}\nfile ${3 * GIB}\nkernel 4096\nshmem ${GIB}\n`,
    );
    await writeFile(path.join(group, "memory.events"), "low 0\noom 2\noom_kill 1\n");
    const missing = path.join(directory, "missing");
    expect(await readLineMemory("one", [missing, group])).toEqual({
      usedBytes: 2 * GIB,
      ranOut: true,
    });
    expect(await readLineMemory("one", [missing])).toBeNull();
    expect(await readLineMemory("no-such-container")).toBeNull();
  });

  it("一条线量到的，这个项目后面开的都照着来，换了程序也还记得；反向：后来用得少不会缩回去", async () => {
    const file = path.join(directory, "projects", "shop", "memory.json");
    const memory = new ProjectMemory(file, BOUNDS);
    expect(await memory.bytes()).toBe(4 * GIB);
    expect(await memory.learn({ usedBytes: 4 * GIB, ranOut: false }, 4 * GIB)).toBe(6 * GIB);
    await memory.learn({ usedBytes: GIB, ranOut: false }, 6 * GIB);
    expect(await new ProjectMemory(file, BOUNDS).bytes()).toBe(6 * GIB);
    expect(await new ProjectMemory(`${file}.other`, BOUNDS).bytes()).toBe(4 * GIB);
  });
});
