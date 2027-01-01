import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  backupDirectory,
  backupProgram,
  server as backupServer,
  buildSqliteRsync,
  commandMeanwhile,
  pins,
  realLitestream,
  realRclone,
  removeServers,
  resticWithCheapKeys,
} from "./backup-server.mjs";
import { startFakeR2 } from "./fake-r2.mjs";

export const { locked, follow } = JSON.parse(
  readFileSync(path.join(backupDirectory, "cloudflare-storage.json"), "utf8"),
);
export const DAY = 86_400_000;
const stores = [];
let restic;
let rclone;
let litestream;

export function prepareCloudflare() {
  buildSqliteRsync();
  restic = resticWithCheapKeys();
  rclone = realRclone();
  litestream = realLitestream();
}

export async function removeCloudflare() {
  removeServers();
  for (const store of stores.splice(0)) await store.close();
}

export async function serverWithCloudflare({ locks = true } = {}) {
  const r2 = await startFakeR2();
  stores.push(r2);
  const store = r2.bucket(locked.bucket);
  const seconds = locked.lockDays * 86_400;
  if (locks)
    store.locks = Array.from({ length: locked.repositories }, (_, name) =>
      locked.lockedParts.map((part) => ({ prefix: `${name}/${part}`, seconds })),
    ).flat();
  store.expiry = [{ prefix: "", seconds }];
  const followed = r2.bucket(follow.bucket);
  const host = backupServer({
    restic,
    extra: (root) => ({
      rclonePath: rclone,
      retention: pins.retention,
      locked: {
        bucket: locked.bucket,
        repositories: locked.repositories,
        weeklyRepositories: locked.weeklyRepositories,
        everyHours: locked.everyHours,
        staleAfterHours: locked.staleAfterHours,
        rcloneConfig: path.join(root, "rclone-cloudflare.conf"),
      },
      systemctlPath: path.join(root, "systemctl"),
      follow: {
        ...follow,
        everySeconds: 1,
        askEverySeconds: 1,
        rcloneConfig: path.join(root, "rclone-cloudflare.conf"),
        stateDirectory: path.join(root, "var/lib/himawari-follow"),
        litestreamPath: litestream,
      },
    }),
  });
  systemctlSays(host, "active");
  writeFileSync(
    path.join(host.root, "rclone-cloudflare.conf"),
    `[himawari-cloudflare]\ntype = s3\nprovider = Cloudflare\naccess_key_id = id\nsecret_access_key = secret\nendpoint = ${r2.endpoint}\nregion = auto\nno_check_bucket = true\n`,
  );
  const repositories = () =>
    [
      ...new Set(
        [...store.objects.keys()].filter((key) => key.endsWith("/config")).map((key) => key[0]),
      ),
    ].sort();
  return { ...host, r2, store, followed, repositories };
}

export const systemctlCalls = (host) =>
  readFileSync(path.join(host.root, "systemctl-calls"), "utf8");

export function systemctlSays(host, state, since = new Date(0)) {
  const program = path.join(host.root, "systemctl");
  const shown = `ActiveState=${state}\nActiveEnterTimestamp=@${Math.floor(since.getTime() / 1000)}`;
  writeFileSync(
    program,
    `#!/bin/sh\n[ "$1" = show ] && echo "${shown}" || echo "$*" >> "$0-calls"\n`,
    { mode: 0o755 },
  );
}

export const run = (host, ...arguments_) => commandMeanwhile(host, arguments_);

export function runOn(host, date, ...arguments_) {
  host.r2.at(() => date.getTime());
  const program = `import datetime, importlib.util, sys
spec = importlib.util.spec_from_file_location("backup", sys.argv.pop(1))
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)
moment = datetime.datetime.fromtimestamp(float(sys.argv.pop(1)), datetime.timezone.utc)
sys.exit(backup.main(sys.argv[1:], clock=lambda: moment))`;
  return commandMeanwhile(host, arguments_, [
    "-c",
    program,
    backupProgram,
    String(date.getTime() / 1000),
  ]);
}

const environment = (host, repository) => ({
  PATH: `${path.dirname(rclone)}:/usr/bin:/bin`,
  HOME: host.root,
  RCLONE_CONFIG: path.join(host.root, "rclone-cloudflare.conf"),
  RESTIC_REPOSITORY: `rclone:himawari-cloudflare:${locked.bucket}/${repository}`,
  RESTIC_PASSWORD_FILE: path.join(host.root, "password"),
});

const asked = (program, arguments_, env) =>
  new Promise((resolve) => {
    const child = spawn(program, arguments_, { env });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.stdout.resume();
    child.on("close", (status) => resolve({ status, stderr }));
  });

export const resticAtCloudflare = (host, repository, ...arguments_) =>
  asked(restic, arguments_, environment(host, repository));
export const rcloneAtCloudflare = (host, repository, ...arguments_) =>
  asked(rclone, arguments_, environment(host, repository));
