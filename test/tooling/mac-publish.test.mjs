import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const BUILT = "1a1ced7d10c7f6ce82a59374e6d18befa6c5bf9b";
const CHECKED_OUT = "71f04afb86000000000000000000000000000000";
const GITHUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$CALLS"
if [ "$1 $2" = "release create" ]; then
  for argument in "$@"; do
    if [[ "$argument" =~ ^(--target=)?[0-9a-f]{40}$ ]]; then
      echo "HTTP 403: Resource not accessible by integration" >&2
      exit 1
    fi
  done
fi
if [ "$1" = "api" ] && [[ "$2" == */actions/runs/* ]]; then echo "$HEAD_SHA"; fi
if [ "$1 $2" = "release view" ]; then exit 1; fi
`;

describe("Mac 安装包发到 GitHub Releases", () => {
  let folder;
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "mac-publish-"));
    writeFileSync(path.join(folder, "gh"), GITHUB);
    chmodSync(path.join(folder, "gh"), 0o755);
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  function publish(headSha) {
    const calls = path.join(folder, "calls");
    const result = spawnSync(
      "bash",
      [path.join(repositoryRoot, "clients/apple/scripts/mac-publish.sh")],
      {
        encoding: "utf8",
        env: {
          PATH: `${folder}:${process.env.PATH}`,
          CALLS: calls,
          HEAD_SHA: headSha,
          GH_TOKEN: "token",
          GITHUB_REPOSITORY: "owner/repo",
          GITHUB_SHA: CHECKED_OUT,
          ZIP: "Himawari.zip",
          APPCAST: "appcast.xml",
          VERSION: "1.0",
          BUILD: "150",
          SUPERSEDES_RUN: "52552885592",
          HIMAWARI_PENDING_ARTIFACT: "mac-pending-notarization",
        },
      },
    );
    return { result, calls: existsSync(calls) ? readFileSync(calls, "utf8").split("\n") : [] };
  }

  it("排队时 main 又改过工作流文件也能发：不把标签指到旧提交，说明里写编译用的提交", () => {
    const { result, calls } = publish(BUILT);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const created = calls.filter((call) => call.startsWith("release create"));
    expect(created).toHaveLength(2);
    expect(created.some((call) => call.includes("--target"))).toBe(false);
    expect(created[0]).toContain(`安装包由提交 ${BUILT} 编译`);
    expect(created[0]).not.toContain(CHECKED_OUT.slice(0, 8));
    expect(calls.some((call) => call.startsWith("release upload mac-updates appcast.xml"))).toBe(
      true,
    );
  });

  it("查不到是哪个提交编译的就停下，不发一个说不清来历的安装包", () => {
    const { result, calls } = publish("null");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("MAC_PUBLISH_BUILT_COMMIT_UNKNOWN 52552885592");
    expect(calls.some((call) => call.startsWith("release create"))).toBe(false);
  });
});
