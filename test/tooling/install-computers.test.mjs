import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseUserComputerConfig } from "../../packages/runtime-sandbox/src/user-computer/config.ts";

const root = path.resolve(import.meta.dirname, "../..");
const installer = path.join(root, "scripts/operations/computers/install-computers.sh");
const settings = JSON.parse(
  readFileSync(path.join(root, "scripts/operations/computers/settings.json"), "utf8"),
);
const directories = [];
const digest = `sha256:${"b".repeat(64)}`;
const projectDigest = `sha256:${"c".repeat(64)}`;

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function render(release, imageDigest = digest, projectImageDigest = projectDigest) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "install-computers-"));
  directories.push(directory);
  const config = path.join(directory, "config.json");
  const unit = path.join(directory, "himawari-computers.service");
  const child = spawnSync(
    "bash",
    [
      installer,
      "render",
      "--release",
      release,
      "--image-digest",
      imageDigest,
      "--project-image-digest",
      projectImageDigest,
      "--group-id",
      "998",
      "--config",
      config,
      "--unit",
      unit,
    ],
    { encoding: "utf8" },
  );
  return { child, config, unit };
}

describe("每人一台电脑的生产安装", () => {
  it("写出的电脑配置能被电脑管理读进去，数值来自 settings.json", () => {
    const release = "/opt/himawari/releases/2026-11-27-0123abc";
    const { child, config, unit } = render(release);
    expect(child.status, child.stderr).toBe(0);
    const parsed = parseUserComputerConfig(JSON.parse(readFileSync(config, "utf8")));
    expect(parsed.image).toEqual({ reference: null, digest });
    expect(parsed.socket).toEqual({ path: settings.paths.socket, groupId: 998 });
    expect(parsed.disk).toEqual(settings.computer.disk);
    expect(parsed.idle).toEqual(settings.computer.idle);
    expect(parsed.resources).toEqual(settings.computer.resources);
    expect(parsed.hostPaths).toEqual({
      runtimeRoots: settings.paths.runtimeRoots,
      seedRoots: settings.paths.seedRoots,
    });
    expect(parsed.projects).toEqual({
      image: { reference: null, digest: projectDigest },
      relaySocket: settings.paths.projectRelaySocket,
      ...settings.computer.projects,
    });
    const hostMain = `${release}/lib/himawari-agent/node_modules/@himawari-agent/runtime-sandbox/dist/user-computer/host-main.js`;
    expect(child.stdout.trim()).toBe(hostMain);
    expect(readFileSync(unit, "utf8")).toContain(
      `ExecStart=${settings.paths.node} --no-global-search-paths ${hostMain} --config ${settings.paths.config}`,
    );
  });

  it("REVERSE: 不在程序目录白名单下的版本、坏摘要都拒绝，什么也不写", () => {
    const outside = render("/tmp/releases/2026-11-27-0123abc");
    expect(outside.child.status).not.toBe(0);
    expect(outside.child.stderr).toContain("COMPUTERS_RELEASE_OUTSIDE_RUNTIME_ROOTS");
    const escaped = render("/opt/himawari/releases/../etc");
    expect(escaped.child.stderr).toContain("COMPUTERS_RELEASE_INVALID");
    const badDigest = render("/opt/himawari/releases/2026-11-27-0123abc", "latest");
    expect(badDigest.child.stderr).toContain("COMPUTERS_IMAGE_DIGEST_INVALID");
    const badProject = render("/opt/himawari/releases/2026-11-27-0123abc", digest, "latest");
    expect(badProject.child.stderr).toContain("COMPUTERS_IMAGE_DIGEST_INVALID");
    for (const result of [outside, escaped, badDigest, badProject])
      expect(() => readFileSync(result.config)).toThrow();
  });

  it("生产装的 gVisor 和 CI 资格测试用的是同一个锁定版本", () => {
    const workflow = readFileSync(path.join(root, ".github/workflows/user-computer.yml"), "utf8");
    expect(workflow).toContain(`GVISOR_RELEASE: ${settings.gvisor.release}`);
    expect(workflow).toContain(`GVISOR_SHA512: ${settings.gvisor.sha512.aarch64}`);
  });

  it("不是 root 时 ensure 直接拒绝", () => {
    if (process.getuid?.() === 0) return;
    const child = spawnSync(
      "bash",
      [installer, "ensure", "--release", "/opt/himawari/releases/x"],
      {
        encoding: "utf8",
      },
    );
    expect(child.status).toBe(77);
    expect(child.stderr).toContain("NEEDS_ROOT");
  });

  it("[I-120] 电脑镜像不靠只有 BuildKit 才给的构建参数认架构，生产机的旧构建器也能构建", () => {
    const dockerfile = readFileSync(
      path.join(root, "packages/runtime-sandbox/computer-image/Dockerfile"),
      "utf8",
    );
    expect(dockerfile).not.toMatch(/\b(TARGET|BUILD)(ARCH|OS|PLATFORM|VARIANT)\b/);
    expect(dockerfile).not.toMatch(/^# *syntax=|--mount=|<<[A-Z]/m);
    expect(dockerfile).toContain('arch="$(dpkg --print-architecture)"');
    const builds = readFileSync(installer, "utf8")
      .split("\n")
      .filter((line) => line.includes('"$docker_bin" build '));
    expect(builds.map((line) => /--target (\w+)/.exec(line)?.[1])).toEqual(["computer", "project"]);
    for (const build of builds) {
      expect(build).not.toContain("--build-arg");
      expect(build).not.toContain("--platform");
    }
  });

  it("[I-120] 演练用的 prepare 只把 docker、gVisor 和电脑镜像备好，在写配置和动服务之前就结束", () => {
    const source = readFileSync(installer, "utf8");
    const prepared = source.indexOf(
      'if [[ "$mode" == prepare ]]; then\n  echo "COMPUTERS_PREPARED image=$digest"\n  echo "COMPUTERS_PREPARED_PROJECT image=$project_digest"\n  exit 0\nfi',
    );
    expect(prepared).toBeGreaterThan(source.indexOf("--runtime=runsc --network none"));
    expect(prepared).toBeLessThan(source.indexOf("step config"));
    expect(prepared).toBeLessThan(
      source.indexOf("himawari-computers.service", source.indexOf("step config")),
    );
    const withRelease = spawnSync(
      "bash",
      [installer, "prepare", "--release", "/opt/himawari/releases/x"],
      { encoding: "utf8" },
    );
    expect(withRelease.status).toBe(64);
    if (process.getuid?.() === 0) return;
    const child = spawnSync("bash", [installer, "prepare"], { encoding: "utf8" });
    expect(child.status).toBe(77);
    expect(child.stderr).toContain("NEEDS_ROOT");
  });

  const PROJECT = `sha256:${"c".repeat(64)}`;

  async function host(previous) {
    const directory = mkdtempSync(path.join(os.tmpdir(), "computers-host-"));
    directories.push(directory);
    const here = path.join(directory, "repo/scripts/operations/computers");
    cpSync(path.dirname(installer), here, { recursive: true });
    const at = (name) => path.join(directory, name);
    const release = at("releases/2026-12-22-new");
    const main = path.join(
      release,
      "lib/himawari-agent/node_modules/@himawari-agent/runtime-sandbox/dist/user-computer/host-main.js",
    );
    mkdirSync(path.dirname(main), { recursive: true });
    writeFileSync(main, "");
    const program = (name, body) => {
      mkdirSync(at("bin"), { recursive: true });
      writeFileSync(at(`bin/${name}`), `#!/bin/bash\n${body}\n`);
      chmodSync(at(`bin/${name}`), 0o755);
      return at(`bin/${name}`);
    };
    const group = spawnSync("id", ["-gn"], { encoding: "utf8" }).stdout.trim();
    program("id", "echo 0");
    program("systemctl", `echo "$*" >> '${at("systemctl.log")}'`);
    program("install", `/usr/bin/install -m "$2" "\${@: -2}"`);
    const paths = {
      ...settings.paths,
      config: at("config.json"),
      unit: at("unit"),
      socket: at("computers.sock"),
      stateDirectory: at("state"),
      runtimeRoots: [at("releases")],
      node: process.execPath,
      docker: program("docker", `[ "$1 $2" = "image inspect" ] && [ ! -e '${at("gone")}' ]`),
    };
    writeFileSync(
      path.join(here, "settings.json"),
      JSON.stringify({ ...settings, paths, serviceGroup: group }),
    );
    writeFileSync(
      paths.config,
      JSON.stringify({
        image: { reference: null, digest },
        projects: { image: { reference: null, digest: PROJECT } },
      }),
    );
    if (previous) writeFileSync(`${paths.config}.previous-image`, `${previous}\n`);
    const server = createServer();
    await new Promise((resolve) => server.listen(paths.socket, resolve));
    const goBack = () =>
      new Promise((resolve) => {
        const child = spawn(
          "bash",
          [path.join(here, "install-computers.sh"), "go-back", "--release", release],
          { env: { PATH: `${at("bin")}:${process.env.PATH}` } },
        );
        let output = "";
        for (const stream of [child.stdout, child.stderr])
          stream.on("data", (chunk) => {
            output += chunk;
          });
        child.once("close", (status) => resolve({ status, output }));
      });
    return {
      at,
      goBack,
      image: () => JSON.parse(readFileSync(paths.config, "utf8")).image.digest,
      projectImage: () => JSON.parse(readFileSync(paths.config, "utf8")).projects.image.digest,
      close: () => new Promise((resolve) => server.close(resolve)),
    };
  }

  it("[I-261224-hvke] ensure 说出浏览器镜像这次变没变，上线脚本认的是同一句话", () => {
    const source = readFileSync(installer, "utf8");
    const says = source.indexOf(
      '[[ "$was" != "$digest" ]] || echo "COMPUTERS_BROWSER_UNCHANGED image=$digest"',
    );
    expect(says).toBeGreaterThan(source.indexOf('was="$(running_image browser || true)"'));
    expect(says).toBeLessThan(source.indexOf("step config"));
    const deploy = readFileSync(
      new URL("../../scripts/delivery-mode/ci-deploy.sh", import.meta.url),
      "utf8",
    );
    expect(deploy).toContain('"$installed" != *COMPUTERS_BROWSER_UNCHANGED*');
  });

  it("[ADR-0392] go-back 只把浏览器所在的电脑镜像换回上一个，程序版本不变，并重启电脑服务", async () => {
    const before = `sha256:${"a".repeat(64)}`;
    const machine = await host(before);
    const { status, output } = await machine.goBack();
    await machine.close();
    expect(status, output).toBe(0);
    expect(machine.image()).toBe(before);
    expect(machine.projectImage()).toBe(PROJECT);
    expect(readFileSync(machine.at("unit"), "utf8")).toContain("/releases/2026-12-22-new/");
    expect(readFileSync(machine.at("systemctl.log"), "utf8")).toContain(
      "restart himawari-computers.service",
    );
  });

  it("[ADR-0392][reverse] 没有上一个镜像、它和现在的一样或者已经删掉时，go-back 拒绝，什么也不动", async () => {
    for (const [previous, gone, code] of [
      [null, false, "NOTHING_TO_GO_BACK_TO"],
      [digest, false, "NOTHING_TO_GO_BACK_TO"],
      [`sha256:${"a".repeat(64)}`, true, "PREVIOUS_IMAGE_GONE"],
    ]) {
      const machine = await host(previous);
      if (gone) writeFileSync(machine.at("gone"), "");
      const { status, output } = await machine.goBack();
      await machine.close();
      expect(output).toContain(`COMPUTERS_INSTALL_REFUSED ${code}`);
      expect(status).toBe(5);
      expect(machine.image()).toBe(digest);
      expect(existsSync(machine.at("systemctl.log"))).toBe(false);
    }
  });
});
