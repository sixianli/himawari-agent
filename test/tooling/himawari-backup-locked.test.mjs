import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { pins, put, reported, rows } from "../support/backup-server.mjs";
import {
  locked,
  prepareCloudflare,
  rcloneAtCloudflare,
  removeCloudflare,
  resticAtCloudflare,
  run,
  runOn,
  serverWithCloudflare,
} from "../support/cloudflare-server.mjs";

beforeAll(prepareCloudflare, 240_000);
afterEach(removeCloudflare);

describe("[ADR-0441] a copy at Cloudflare that nobody can delete for 28 days", () => {
  it("puts everything there once a day beside the hourly copy, and it can be restored", async () => {
    const host = await serverWithCloudflare();
    put(path.join(host.computers, "computers/one/home/workspace/plan.txt"), "from a computer");
    const first = await run(host, "run", "--reason", "hourly");
    expect(first.status, first.stderr).toBe(0);
    expect(reported(first, "BACKUP_LOCKED_COPY")).toMatchObject({ result: "passed" });
    const second = await run(host, "run", "--reason", "hourly");
    expect(second.stdout).toContain("BACKUP_PASSED");
    expect(second.stdout).not.toContain("BACKUP_LOCKED_COPY");
    const [repository] = host.repositories();
    const target = path.join(host.root, "restored");
    const back = await resticAtCloudflare(
      host,
      repository,
      "restore",
      "latest",
      "--no-lock",
      "--target",
      target,
    );
    expect(back.status, back.stderr).toBe(0);
    const at = (place) => path.join(target, host.root, place);
    expect(rows(at("var/lib/himawari-backup/replica/state/data/product.sqlite"))).toBe(40);
    expect(existsSync(at("var/lib/himawari/state/secrets/payload-key.v1"))).toBe(true);
    expect(
      readFileSync(at("var/lib/himawari-computers/computers/one/home/workspace/plan.txt"), "utf8"),
    ).toBe("from a computer");
  });

  it("tells the app how many days locked copies stay, only while there can be any", async () => {
    const host = await serverWithCloudflare();
    const note = path.join(host.state, "locked-backups.json");
    expect((await run(host, "run", "--reason", "hourly")).status).toBe(0);
    const { goneWithinDays } = JSON.parse(readFileSync(note, "utf8"));
    expect(goneWithinDays).toBe(pins.retention.maxDays);
    expect(goneWithinDays).toBeGreaterThan(locked.lockDays);
    rmSync(path.join(host.root, "rclone-cloudflare.conf"));
    expect((await run(host, "run", "--reason", "hourly")).status).toBe(0);
    expect(existsSync(note)).toBe(false);
  });

  it("holds nothing readable: neither names nor content", async () => {
    const host = await serverWithCloudflare();
    put(path.join(host.data, "workspace/secret-dinner.txt"), "the secret dinner is on friday");
    await run(host, "run", "--reason", "hourly");
    for (const [key, { content }] of host.store.objects) {
      expect(key).not.toContain("dinner");
      expect(content.includes("secret dinner")).toBe(false);
    }
    expect(host.store.objects.size).toBeGreaterThan(4);
  });

  it("proves with the server's own key that a locked object can be neither deleted nor replaced", async () => {
    const host = await serverWithCloudflare();
    const proved = await run(host, "prove-locked");
    expect(proved.status, proved.stderr).toBe(0);
    expect(reported(proved, "BACKUP_LOCK_PROVED")).toEqual({
      deleteRefused: true,
      overwriteRefused: true,
      readable: true,
    });
    await run(host, "run", "--reason", "hourly");
    const before = [...host.store.objects.keys()].filter((key) => !key.includes("/locks/"));
    const [repository] = host.repositories();
    await rcloneAtCloudflare(
      host,
      repository,
      "purge",
      "--retries",
      "1",
      `himawari-cloudflare:${locked.bucket}/${repository}`,
    );
    expect([...host.store.objects.keys()].sort()).toEqual(before.sort());
  });

  it("REVERSE: says the lock does not work when the bucket has no lock", async () => {
    const host = await serverWithCloudflare({ locks: false });
    const proved = await run(host, "prove-locked");
    expect(proved.status).toBe(1);
    expect(proved.stderr).toContain("BACKUP_LOCK_NOT_WORKING");
  });

  it("uses a spare repository when this week's place was started with another password, as after deleting the account", async () => {
    const host = await serverWithCloudflare();
    await run(host, "run", "--reason", "hourly");
    const [before] = host.repositories();
    writeFileSync(path.join(host.root, "password"), "a new one");
    writeFileSync(
      host.settings,
      JSON.stringify({
        ...JSON.parse(readFileSync(host.settings, "utf8")),
        repository: path.join(host.root, "store-after"),
      }),
    );
    const after = await run(host, "run", "--reason", "hourly");
    const { repository } = reported(after, "BACKUP_LOCKED_COPY");
    expect(repository).not.toBe(before);
    expect(Number(repository)).toBeGreaterThanOrEqual(locked.weeklyRepositories);
  });

  it("keeps the hourly copy going when Cloudflare is away, and still copies there when the first place is away", async () => {
    const host = await serverWithCloudflare();
    host.r2.breakWhen(() => true);
    const without = await run(host, "run", "--reason", "hourly");
    expect(without.status, without.stderr).toBe(0);
    expect(without.stdout).toContain("BACKUP_PASSED");
    expect(without.stderr).toContain("BACKUP_LOCKED_FAILED");
    host.r2.breakWhen(null);
    writeFileSync(
      host.settings,
      JSON.stringify({
        ...JSON.parse(readFileSync(host.settings, "utf8")),
        repository: "/proc/nowhere/store",
      }),
    );
    const other = await run(host, "run", "--reason", "hourly");
    expect(other.status).toBe(1);
    expect(other.stderr).toContain("BACKUP_FAILED");
    expect(reported(other, "BACKUP_LOCKED_COPY")).toMatchObject({ result: "passed" });
  }, 120_000);

  it("tells the owner when the locked copy is more than a day late, and stays quiet when it is not", async () => {
    const host = await serverWithCloudflare();
    await run(host, "run", "--reason", "hourly");
    const fresh = await run(host, "check", "--max-age-hours", "3");
    expect(fresh.status, fresh.stderr).toBe(0);
    expect(fresh.stdout.match(/BACKUP_CHECK_OK/g)).toHaveLength(2);
    const known = reported(await run(host, "status"), "BACKUP_STATUS").locked;
    expect(known).toMatchObject({ state: "read", count: 1 });
    expect(Math.abs(Date.now() - Date.parse(known.newest))).toBeLessThan(120_000);
    host.r2.breakWhen(() => true);
    const away = await run(host, "status");
    expect(away.status, away.stderr).toBe(0);
    expect(reported(away, "BACKUP_STATUS").locked).toEqual({
      state: "BACKUP_REPOSITORY_UNREACHABLE",
    });
    host.r2.breakWhen(null);
    const late = await runOn(host, new Date(Date.now() + 31 * 3_600_000), "check");
    expect(late.status).toBe(1);
    expect(late.stdout).toMatch(/BACKUP_CHECK_STALE \{"copy": "locked"/);
  });
});
