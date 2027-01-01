import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HostDirectoryGrant } from "@himawari-agent/application";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConstrainedHostFileSystem } from "../src/files/constrained-file-system.js";

const layered = vi.hoisted(() => ({ entries: new Set<string>() }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    lstat: async (target: string) => {
      const info = await real.lstat(target);
      if (layered.entries.has(target)) info.dev += 1;
      return info;
    },
  };
});

describe("[I-270101-zb76] the scratch directory of the owner's computer is a layered file system", () => {
  let root: string;
  let grant: HostDirectoryGrant;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "layered-")));
    await mkdir(path.join(root, "page-check"));
    await writeFile(path.join(root, "page-check", "phone.png"), "picture");
    const { device, inode } = await new ConstrainedHostFileSystem().inspectRoot(root);
    grant = {
      id: "scratch",
      revision: 1,
      hostId: "host",
      canonicalRootId: `${device}:${inode}`,
      displayPath: root,
      operations: ["read"],
      authorizationRef: "authorization",
      expiresAt: "2999-01-01T00:00:00.000Z",
      revokedAt: null,
      dataClassification: "private",
      disclosure: "worker",
      pathPolicy: "same_filesystem_no_links",
      mountPolicy: "fixed_device",
    };
  });
  afterEach(async () => {
    layered.entries.clear();
    await rm(root, { recursive: true, force: true });
  });

  it("opens a file that reports its own layer's device only where that is expected", async () => {
    layered.entries.add(path.join(root, "page-check", "phone.png"));
    const scratch = new ConstrainedHostFileSystem({ filesReportTheirOwnLayer: true });
    expect(await scratch.inspect(grant, "page-check/phone.png")).toMatchObject({ sizeBytes: 7 });
    await expect(
      new ConstrainedHostFileSystem().inspect(grant, "page-check/phone.png"),
    ).rejects.toThrow("HOST_PATH_ESCAPE_BLOCKED");
  });

  it("REVERSE: still refuses a directory mounted from another device", async () => {
    layered.entries.add(path.join(root, "page-check"));
    const scratch = new ConstrainedHostFileSystem({ filesReportTheirOwnLayer: true });
    await expect(scratch.inspect(grant, "page-check/phone.png")).rejects.toThrow(
      "HOST_PATH_ESCAPE_BLOCKED",
    );
  });
});
