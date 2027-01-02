import { spawn } from "node:child_process";
import { chmod, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const REPOSITORY = path.resolve(import.meta.dirname, "../..");
const NEEDED = [
  "scripts/operations/browser-walk.sh",
  "scripts/operations/browser-walk.mjs",
  "scripts/operations/browser-walk-beside.mjs",
  "scripts/operations/browser-walk",
  "scripts/operations/eval-export.pub.pem",
  "packages/testing/src/device-test-client.ts",
  "packages/testing/src/passkey-authenticator.ts",
];
const SYSTEMD_RUN = `printf '%s\\n' "$@" >> "$0.asked"
while [ "$1" != -- ]; do
  case "$1" in BindReadOnlyPaths=*) pair="\${1#*=}"; mkdir -p "$(dirname "\${pair#*:}")"; ln -sfn "\${pair%%:*}" "\${pair#*:}";; esac
  shift
done
shift
exec "$@"`;

export async function copyWalk(
  directory: string,
  changes: Readonly<Record<string, unknown>>,
): Promise<string> {
  const code = path.join(directory, "code");
  for (const part of NEEDED)
    await cp(path.join(REPOSITORY, part), path.join(code, part), { recursive: true });
  const operations = path.join(code, "scripts/operations");
  const settingsPath = path.join(operations, "browser-walk", "settings.json");
  const settings = JSON.parse(await readFile(settingsPath, "utf8"));
  await writeFile(settingsPath, JSON.stringify({ ...settings, ...changes }));
  return operations;
}

export async function walkOnTheHost(options: {
  readonly directory: string;
  readonly config: object;
  readonly uses: readonly object[];
  readonly answeredBy?: string;
  readonly popularList: string;
  readonly journal?: string;
  readonly arguments?: readonly string[];
  readonly release?: string;
  readonly walkWithinMs?: number;
  readonly plans?: Readonly<Record<string, string>>;
  readonly examKey?: string;
}) {
  const { directory } = options;
  const { popularList, walkWithinMs, plans, examKey } = options;
  const operations = await copyWalk(directory, {
    popularList,
    ...(walkWithinMs ? { walkWithinMs } : {}),
    ...(plans ? { plans } : {}),
  });
  const serving = path.join(directory, "opt", "releases", "2026-12-22-abcdef0");
  await rm(serving, { recursive: true, force: true });
  await mkdir(path.join(serving, "bin"), { recursive: true });
  if (options.release)
    await cp(options.release, serving, { recursive: true, verbatimSymlinks: true });
  const programs = {
    [path.join(serving, "bin/himawari")]:
      `[ "$1" = data ] || exec "${options.release}/bin/himawari" "$@"; while [ "$1" != --out ]; do shift; done; mkdir -p "$2"; cat > "$2/browser-use.json" <<'USE'\n${JSON.stringify({ answeredBy: options.answeredBy ?? null, uses: options.uses })}\nUSE\necho '{"counts":{"uses":${options.uses.length}}}'`,
    [path.join(directory, "runuser")]: 'while [ "$1" != -- ]; do shift; done; shift; exec "$@"',
    [path.join(directory, "journalctl")]: `cat <<'LOG'\n${options.journal ?? ""}\nLOG`,
    [path.join(directory, "systemd-run")]: SYSTEMD_RUN,
  };
  for (const [file, body] of Object.entries(programs)) {
    await writeFile(file, `#!/bin/bash\n${body}\n`);
    await chmod(file, 0o755);
  }
  const unit = path.join(directory, "unit");
  await writeFile(
    unit,
    `ExecStart=${serving}/bin/himawari\nEnvironment=PATH=${process.env["PATH"]}\n`,
  );
  const config = path.join(directory, "config.json");
  await writeFile(config, JSON.stringify(options.config));
  return new Promise<{ status: number | null; output: string }>((resolve) => {
    const child = spawn(
      "bash",
      [path.join(operations, "browser-walk.sh"), ...(options.arguments ?? [])],
      {
        env: {
          PATH: process.env["PATH"],
          HIMAWARI_OPS_NODE: process.execPath,
          HIMAWARI_OPS_CONFIG: config,
          HIMAWARI_OPS_UNIT_PATH: unit,
          HIMAWARI_OPS_INSTALL_ROOT: path.join(directory, "opt"),
          HIMAWARI_OPS_STATE_ROOT: path.join(directory, "var"),
          HIMAWARI_OPS_RUNUSER: path.join(directory, "runuser"),
          HIMAWARI_OPS_JOURNALCTL: path.join(directory, "journalctl"),
          HIMAWARI_OPS_SYSTEMD_RUN: path.join(directory, "systemd-run"),
          HIMAWARI_OPS_WALK_ROOM: path.join(directory, "room"),
          HIMAWARI_OPS_WALK_KEPT: path.join(directory, "kept"),
          HIMAWARI_OPS_COMPUTERS_SOCKET: path.join(directory, "computers.sock"),
        },
      },
    );
    child.stdin.on("error", () => {});
    child.stdin.end(examKey === undefined ? "" : `${examKey}\n`);
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        output += String(chunk);
      });
    child.once("close", (status) => resolve({ status, output }));
  });
}
