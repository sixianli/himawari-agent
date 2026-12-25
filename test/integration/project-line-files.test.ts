import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectLineFiles } from "../../apps/agent-service/src/production-line-files.js";
import { localComputers, prepareLocalComputer } from "../support/local-project-computers.js";

describe("[ADR-0376] files in and out of a project line's computer", () => {
  let root: string;
  let files: ProjectLineFiles;
  const line = { projectId: "project-1", threadId: "line-1" };
  const work = (...parts: string[]) => path.join(root, "line-1", "work", ...parts);

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "line-files-"));
    await prepareLocalComputer(path.join(root, "line-1"));
    files = new ProjectLineFiles({
      ownerId: "owner-1",
      computers: localComputers(async ({ line: name }) => ({
        home: path.join(root, name),
        proxyPort: 1,
      })),
      now: () => new Date().toISOString(),
    });
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  it("puts a file larger than one message and takes the same bytes back", async () => {
    const bytes = new Uint8Array(9 * 1024 * 1024).map((_, index) => (index * 31) % 251);
    await files.put(line, "received/报告 1.bin", bytes);
    expect(Buffer.from(await readFile(work("received/报告 1.bin"))).equals(bytes)).toBe(true);
    expect(await readdir(work("received"))).toEqual(["报告 1.bin"]);
    const taken = await files.take(line, "received/报告 1.bin", bytes.byteLength);
    expect(Buffer.from(taken).equals(bytes)).toBe(true);
  });

  it("replaces an earlier file and keeps an empty one empty", async () => {
    await files.put(line, "a.txt", new TextEncoder().encode("first"));
    await files.put(line, "a.txt", new Uint8Array());
    expect(await readFile(work("a.txt"), "utf8")).toBe("");
    expect(await files.take(line, "a.txt", 10)).toHaveLength(0);
  });

  it("lists what a folder holds, names with spaces and new lines included, and never a link", async () => {
    await mkdir(work("deliver/charts"), { recursive: true });
    await writeFile(work("deliver/rent table.csv"), "a,b");
    await writeFile(work("deliver/charts/tokyo\nrent.png"), "png!");
    await symlink("/etc/passwd", work("deliver/passwd"));
    expect(await files.list(line, "deliver")).toEqual({
      files: [
        { path: "deliver/charts/tokyo\nrent.png", sizeBytes: 4 },
        { path: "deliver/rent table.csv", sizeBytes: 3 },
      ],
      more: false,
    });
    expect(await files.list(line, "nothing-here")).toEqual({ files: [], more: false });
  });

  it("refuses a file over the limit, a missing file, a link and a path outside the work folder", async () => {
    await files.put(line, "big.bin", new Uint8Array(11));
    await symlink("/etc/passwd", work("passwd"));
    await expect(files.take(line, "big.bin", 10)).rejects.toThrow("LINE_FILE_TOO_LARGE");
    await expect(files.take(line, "missing.txt", 10)).rejects.toThrow("LINE_FILE_NOT_FOUND");
    await expect(files.take(line, "passwd", 10_000)).rejects.toThrow("LINE_FILE_NOT_FOUND");
    for (const outside of ["../secret", "/etc/passwd", "a/../../b", "", ".", "a\0b"]) {
      await expect(files.take(line, outside, 10)).rejects.toThrow("LINE_FILE_PATH_INVALID");
      await expect(files.put(line, outside, new Uint8Array())).rejects.toThrow(
        "LINE_FILE_PATH_INVALID",
      );
    }
  });
});
