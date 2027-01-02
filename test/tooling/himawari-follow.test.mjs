import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { backupDirectory, put, reported, rows } from "../support/backup-server.mjs";
import {
  prepareCloudflare,
  removeCloudflare,
  run,
  runOn,
  serverWithCloudflare,
  systemctlCalls,
  systemctlSays,
} from "../support/cloudflare-server.mjs";

const program = path.join(backupDirectory, "himawari-follow.py");
const followers = [];

beforeAll(prepareCloudflare, 240_000);
afterAll(async () => {
  for (const follower of followers.splice(0)) await follower.kill();
  await removeCloudflare();
});

const thatGivesUpAskingAfterASecond = `import importlib.util, sys
spec = importlib.util.spec_from_file_location("follow", sys.argv.pop(1))
follow = importlib.util.module_from_spec(spec)
spec.loader.exec_module(follow)
follow.ASK_GIVES_UP_SECONDS = 1
sys.exit(follow.main(sys.argv[1:]))`;

function followerOf(host, how = []) {
  const child = spawn("python3", ["-I", ...how, program, "--settings", host.settings, "run"], {
    detached: true,
    env: { PATH: "/usr/bin:/bin" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const follower = { said: "" };
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      follower.said += chunk;
    });
  const closed = new Promise((resolve) => child.on("close", resolve));
  const end = (signal, target) => async () => {
    try {
      process.kill(target, signal);
    } catch {
      return 0;
    }
    return closed;
  };
  follower.stop = end("SIGTERM", child.pid);
  follower.kill = end("SIGKILL", -child.pid);
  followers.push(follower);
  return follower;
}

const home = (host) => path.join(host.root, "var/lib/himawari-follow");
const followedAt = (host) => {
  const file = path.join(home(host), "status.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).followedAt ?? 0) : 0;
};
const caughtUp = (host, follower, since = Date.now(), within = 25_000) =>
  vi.waitFor(() => expect(followedAt(host) * 1000, follower.said).toBeGreaterThan(since), {
    timeout: within,
    interval: 100,
  });
const write = (host, count) => {
  const insert = host.product.prepare("INSERT INTO rows (body) VALUES (randomblob(4000))");
  for (let index = 0; index < count; index += 1) insert.run();
};
const written = (host) => host.product.prepare("SELECT count(*) AS n FROM rows").get().n;

const asAdministrator = (...arguments_) =>
  execFileSync("sudo", ["-n", ...arguments_], { encoding: "utf8" }).trim();

async function restored(host, name = "restored", as = []) {
  const target = path.join(host.root, name);
  const [command, ...arguments_] = [...as, "/usr/bin/python3", "-I", program];
  const child = spawn(
    command,
    [...arguments_, "--settings", host.settings, "restore", "--target", target],
    { env: { PATH: "/usr/bin:/bin" } },
  );
  let said = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      said += chunk;
    });
  expect(await new Promise((resolve) => child.on("close", resolve)), said).toBe(0);
  return target;
}

describe.concurrent("[ADR-0441] a copy of the database at Cloudflare a few seconds behind", () => {
  it("has every message that was written, the list of deleted chats, and nothing readable", async () => {
    const host = await serverWithCloudflare();
    put(path.join(host.data, "state/data/chat-deletions.json"), '{"deleted":["dinner"]}');
    host.product.exec("CREATE TABLE said (words TEXT)");
    host.product.exec("INSERT INTO said VALUES ('the secret dinner is on friday')");
    const follower = followerOf(host);
    await caughtUp(host, follower);
    write(host, 25);
    await caughtUp(host, follower);
    expect(await follower.stop()).toBe(0);
    const target = await restored(host);
    expect(rows(path.join(target, "product.sqlite"))).toBe(written(host));
    expect(readFileSync(path.join(target, "chat-deletions.json"), "utf8")).toContain("dinner");
    for (const [key, { content }] of host.followed.objects) {
      expect(key).not.toMatch(/ltx|database|chat/u);
      expect(content.includes("dinner")).toBe(false);
    }
    expect(existsSync(path.join(target, ".follow"))).toBe(false);
  }, 60_000);

  it("can be fetched into a folder that only the administrator may enter, and ends up with the service account", async () => {
    const host = await serverWithCloudflare();
    const follower = followerOf(host);
    await caughtUp(host, follower);
    await follower.stop();
    const settings = JSON.parse(readFileSync(host.settings, "utf8"));
    writeFileSync(host.settings, JSON.stringify({ ...settings, serviceAccount: "nobody" }));
    expect(statSync(host.root).mode & 0o077).toBe(0);
    const { uid, gid } = os.userInfo();
    try {
      const target = await restored(host, "restored", ["sudo", "-n"]);
      const copy = path.join(target, "product.sqlite");
      expect(asAdministrator("stat", "--format=%U %a", target, copy)).toBe(
        "nobody 700\nnobody 600",
      );
      asAdministrator("chown", "-R", `${uid}:${gid}`, target);
      expect(rows(copy)).toBe(written(host));
    } finally {
      asAdministrator("chown", "-R", `${uid}:${gid}`, host.root);
    }
  }, 60_000);

  it("can be fetched into a folder however long its name is", async () => {
    const host = await serverWithCloudflare();
    write(host, 3);
    const follower = followerOf(host);
    await caughtUp(host, follower);
    await follower.stop();
    const target = await restored(host, "a-long-name-".repeat(15));
    expect(rows(path.join(target, "product.sqlite"))).toBe(written(host));
  }, 60_000);

  it("lets the service account reach its own files however strict the administrator's session is", async () => {
    const host = await serverWithCloudflare();
    const usual = process.umask(0o077);
    const follower = followerOf(host);
    process.umask(usual);
    await caughtUp(host, follower);
    expect(statSync(home(host)).mode & 0o777).toBe(0o711);
  }, 40_000);

  it("never leaves half a file behind when it is cut off in the middle of sending one", async () => {
    const host = await serverWithCloudflare();
    const follower = followerOf(host);
    await caughtUp(host, follower);
    const { dbs } = JSON.parse(
      readFileSync(path.join(home(host), "scratch/litestream.yml"), "utf8"),
    );
    const { "webdav-url": url, "webdav-password": password } = dbs[0].replica;
    const before = host.followed.objects.size;
    const place = `${url}/database/ltx/0/0000000000000fff-0000000000000fff.ltx`;
    const authorization = `Basic ${Buffer.from(`himawari:${password}`).toString("base64")}`;
    await new Promise((resolve) => {
      const cut = http.request(place, {
        method: "PUT",
        headers: { authorization, "content-length": 9_000_000 },
      });
      cut.on("error", resolve);
      cut.write(Buffer.alloc(6_000_000, 1), () => setTimeout(() => cut.destroy(), 300));
      cut.on("close", resolve);
    });
    await caughtUp(host, follower);
    const asked = await fetch(place, { headers: { authorization } });
    expect(asked.status).toBe(404);
    expect(host.followed.objects.size).toBeLessThanOrEqual(before + 1);
    expect((await fetch(place)).status).toBe(401);
  }, 60_000);

  it("loses at most a few seconds when everything is killed while messages are being written", async () => {
    const host = await serverWithCloudflare();
    host.product.exec("CREATE TABLE ticks (at INTEGER)");
    const tick = host.product.prepare("INSERT INTO ticks VALUES (?)");
    const follower = followerOf(host);
    await caughtUp(host, follower);
    const ticking = setInterval(() => {
      tick.run(Date.now());
      write(host, 20);
    }, 40);
    await caughtUp(host, follower);
    await caughtUp(host, follower);
    await follower.kill();
    clearInterval(ticking);
    const killed = Date.now();
    const target = await restored(host);
    const copy = new DatabaseSync(path.join(target, "product.sqlite"));
    const { newest } = copy.prepare("SELECT max(at) AS newest FROM ticks").get();
    copy.close();
    expect(killed - newest).toBeLessThan(5_000);

    const again = followerOf(host);
    write(host, 5);
    await caughtUp(host, again);
    await again.stop();
    expect(rows(path.join(await restored(host, "later"), "product.sqlite"))).toBe(written(host));
  }, 90_000);

  it("lets writing go on while Cloudflare is away, says it is behind once, and catches up by itself", async () => {
    const host = await serverWithCloudflare();
    const follower = followerOf(host, ["-c", thatGivesUpAskingAfterASecond]);
    await caughtUp(host, follower);
    let refused = 0;
    host.r2.breakWhen(() => {
      refused += 1;
      return true;
    });
    write(host, 200);
    const unsentSince = Date.now() + 1;
    refused = 0;
    await vi.waitFor(() => expect(refused, follower.said).toBeGreaterThan(0), 25_000);
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    const later = new Date(Date.now() + 301_000);
    for (const told of [true, false]) {
      const late = await runOn(host, later, "check-follow");
      expect(late.status).toBe(1);
      expect(late.stdout, late.stderr).toContain("BACKUP_FOLLOW_BEHIND");
      expect(late.stderr.includes("BACKUP_ALERT")).toBe(told);
      put(path.join(home(host), "told.json"), "{}");
    }
    expect(followedAt(host) * 1000).toBeLessThan(unsentSince);
    host.r2.at(() => Date.now());
    host.r2.breakWhen(null);
    await caughtUp(host, follower);
    const fine = await run(host, "check-follow");
    expect(fine.status, fine.stderr).toBe(0);
    expect(fine.stderr).not.toContain("BACKUP_ALERT");
    expect(existsSync(path.join(home(host), "told.json"))).toBe(true);
    expect(reported(fine, "BACKUP_FOLLOW_OK").behindSeconds).toBeLessThan(30);
    await follower.stop();
    expect(rows(path.join(await restored(host), "product.sqlite"))).toBe(written(host));
  }, 90_000);

  it("sends a file that takes Cloudflare longer than half a minute, in one go", async () => {
    const host = await serverWithCloudflare();
    const started = Date.now();
    let files = 0;
    host.r2.slowWhen(({ copying }) => {
      if (!copying) return 0;
      files += 1;
      return 32_000;
    });
    const follower = followerOf(host);
    await caughtUp(host, follower, started, 60_000);
    host.r2.slowWhen(null);
    expect(files).toBe(1);
    expect(follower.said).not.toContain("error");
    await follower.stop();
    expect(rows(path.join(await restored(host), "product.sqlite"))).toBe(written(host));
  }, 110_000);

  it("keeps sending after the storage program has read its folders again in the middle of an upload", async () => {
    const host = await serverWithCloudflare();
    const settings = JSON.parse(readFileSync(host.settings, "utf8"));
    const forgetful = path.join(host.root, "rclone-that-reads-folders-again-every-second");
    writeFileSync(
      forgetful,
      `#!/bin/bash\n[ "$1" = serve ] && set -- "$@" --dir-cache-time 1s\nexec ${settings.rclonePath} "$@"\n`,
      { mode: 0o755 },
    );
    writeFileSync(host.settings, JSON.stringify({ ...settings, rclonePath: forgetful }));
    host.r2.slowWhen(({ method }) => (method === "PUT" ? 1200 : 0));
    const follower = followerOf(host);
    await caughtUp(host, follower);
    for (let time = 0; time < 3; time += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      write(host, 1);
      await caughtUp(host, follower);
    }
    expect(follower.said).not.toContain("409");
    await follower.stop();
    host.r2.slowWhen(null);
    expect(rows(path.join(await restored(host), "product.sqlite"))).toBe(written(host));
  }, 120_000);

  it("clears away what was sent but not yet put in its place when it was cut off", async () => {
    const host = await serverWithCloudflare();
    const atTheTop = () => [...host.followed.objects.keys()].filter((key) => !key.includes("/"));
    host.r2.slowWhen(({ copying }) => (copying ? 60_000 : 0));
    const first = followerOf(host);
    await vi.waitFor(() => expect(atTheTop(), first.said).toHaveLength(1), 25_000);
    await first.kill();
    host.r2.slowWhen(null);
    const again = followerOf(host);
    await caughtUp(host, again);
    await again.stop();
    expect(atTheTop()).toEqual([]);
  }, 90_000);

  it("does not call a deploy's pause late until an hour has passed", async () => {
    const host = await serverWithCloudflare();
    const follower = followerOf(host);
    await caughtUp(host, follower);
    await follower.stop();
    systemctlSays(host, "inactive");
    expect((await runOn(host, new Date(Date.now() + 50 * 60_000), "check-follow")).status).toBe(0);
    const late = await runOn(host, new Date(Date.now() + 61 * 60_000), "check-follow");
    expect(late.stdout, late.stderr).toContain("BACKUP_FOLLOW_BEHIND");
  }, 60_000);

  it("starts even when other programs take every port the moment it is free", async () => {
    const host = await serverWithCloudflare();
    const settings = JSON.parse(readFileSync(host.settings, "utf8"));
    const program = path.join(host.root, "rclone-that-comes-second");
    writeFileSync(
      program,
      `#!/usr/bin/python3
import os, re, socket, sys
port = re.search(r"127\\.0\\.0\\.1:([0-9]+)", " ".join(sys.argv))
if port:
    other = socket.create_server(("127.0.0.1", int(port[1])))
    os.set_inheritable(other.fileno(), True)
os.execv(${JSON.stringify(settings.rclonePath)}, ["rclone", *sys.argv[1:]])
`,
      { mode: 0o755 },
    );
    writeFileSync(host.settings, JSON.stringify({ ...settings, rclonePath: program }));
    write(host, 1);
    await caughtUp(host, followerOf(host));
  }, 60_000);

  it("gives it time to catch up once a deploy has started it again, and still says so when it never does", async () => {
    const host = await serverWithCloudflare();
    const follower = followerOf(host);
    await caughtUp(host, follower);
    await follower.stop();
    const stopped = followedAt(host) * 1000;
    const minutesIn = (minutes) => new Date(stopped + minutes * 60_000);
    systemctlSays(host, "active", minutesIn(8));
    for (const minutes of [8.2, 9, 12.9]) {
      const early = await runOn(host, minutesIn(minutes), "check-follow");
      expect(early.stdout, early.stderr).toContain("BACKUP_FOLLOW_OK");
      expect(early.stderr).not.toContain("BACKUP_ALERT");
    }
    const never = await runOn(host, minutesIn(13.2), "check-follow");
    expect(never.stdout, never.stderr).toContain("BACKUP_FOLLOW_BEHIND");
    expect(never.stderr).toContain("BACKUP_ALERT");
  }, 60_000);

  it.each([["while it runs"], ["while it is stopped"]])(
    "takes a full copy when an older database is put back %s, as after a failed deploy",
    async (when) => {
      const host = await serverWithCloudflare();
      const place = path.join(host.state, "data/product.sqlite");
      const older = path.join(host.root, "older.sqlite");
      host.product.exec(`VACUUM INTO '${older}'`);
      let follower = followerOf(host);
      write(host, 60);
      await caughtUp(host, follower);
      if (when === "while it is stopped") await follower.stop();
      host.product.close();
      for (const part of ["", "-wal", "-shm"])
        if (existsSync(place + part)) renameSync(place + part, `${place}.failed${part}`);
      renameSync(older, place);
      host.product = new DatabaseSync(place);
      host.product.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000");
      write(host, 3);
      if (when === "while it is stopped") follower = followerOf(host);
      await vi.waitFor(() => expect(follower.said).toContain("BACKUP_FOLLOW_DATABASE_REPLACED"), {
        timeout: 25_000,
      });
      write(host, 2);
      await caughtUp(host, follower);
      await follower.stop();
      expect(written(host)).toBe(45);
      expect(rows(path.join(await restored(host), "product.sqlite"))).toBe(45);
    },
    60_000,
  );

  it("is stopped and emptied when an account is erased, and starts again afterwards", async () => {
    const host = await serverWithCloudflare();
    const follower = followerOf(host);
    await caughtUp(host, follower);
    await follower.stop();
    const settings = JSON.parse(readFileSync(host.settings, "utf8"));
    writeFileSync(path.join(host.root, "oracle.conf"), "[himawari-oci]\ntype = memory\n");
    writeFileSync(
      host.settings,
      JSON.stringify({
        ...settings,
        repository: "rclone:himawari-oci:bucket/restic",
        rcloneConfig: path.join(host.root, "oracle.conf"),
      }),
    );
    expect(host.followed.objects.size).toBeGreaterThan(0);
    const erased = await run(host, "erase");
    expect(erased.status, erased.stderr).toBe(0);
    expect(host.followed.objects.size).toBe(0);
    expect(existsSync(home(host))).toBe(false);
    expect(systemctlCalls(host)).toBe(
      "stop himawari-restore-drill.service himawari-restore-sandbox.service\nstop himawari-follow.service\n",
    );
    expect((await run(host, "resume")).status).toBe(0);
    expect(systemctlCalls(host)).toContain("start himawari-follow.service");
  }, 60_000);

  it("proves on a server what is lost when it is cut off, with its own rows, and leaves nothing behind", async () => {
    const host = await serverWithCloudflare();
    const follower = followerOf(host);
    await caughtUp(host, follower);
    write(host, 5);
    await caughtUp(host, follower);
    const before = [...host.followed.objects.keys()].sort();
    host.r2.slowWhen(({ bucket, key, copying }) =>
      bucket.endsWith("follow") && key.startsWith("proof-") && !copying ? 20 : 0,
    );
    const quick = `import importlib.util, sys
spec = importlib.util.spec_from_file_location("follow", sys.argv.pop(1))
follow = importlib.util.module_from_spec(spec)
spec.loader.exec_module(follow)
follow.PROOF_DATABASE_MEGABYTES = 5
follow.PROOF_QUIET_SECONDS = 3
sys.exit(follow.main(sys.argv[1:]))`;
    const child = spawn(
      "python3",
      ["-I", "-c", quick, program, "--settings", host.settings, "prove"],
      { env: { PATH: "/usr/bin:/bin" } },
    );
    let [said, trouble] = ["", ""];
    child.stdout.on("data", (chunk) => {
      said += chunk;
    });
    child.stderr.on("data", (chunk) => {
      trouble += chunk;
    });
    expect(await new Promise((resolve) => child.on("close", resolve)), trouble).toBe(0);
    const proof = JSON.parse(/BACKUP_FOLLOW_PROOF (.*)/u.exec(said)[1]);
    expect(proof.lostSeconds).toBeLessThan(15);
    expect(proof.cutWhileSending).toBe(true);
    expect(proof.quiet.writes).toBeGreaterThan(20);
    expect(proof.following.writes).toBeGreaterThan(20);
    expect(existsSync(path.join(home(host), "proof"))).toBe(false);
    const after = [...host.followed.objects.keys()].sort();
    expect(after.filter((key) => key.startsWith("proof-"))).toEqual([]);
    expect(after).toEqual(expect.arrayContaining(before));
    await follower.stop();
    expect(rows(path.join(await restored(host), "product.sqlite"))).toBe(written(host));
  }, 110_000);

  it("never forces the database's log empty", async () => {
    const host = await serverWithCloudflare();
    const follower = followerOf(host);
    await caughtUp(host, follower);
    const { dbs } = JSON.parse(
      readFileSync(path.join(home(host), "scratch/litestream.yml"), "utf8"),
    );
    expect(dbs[0]["truncate-page-n"]).toBeLessThan(0);
  }, 60_000);
});
