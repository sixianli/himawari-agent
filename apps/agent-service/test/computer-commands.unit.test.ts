import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  UserComputerDrafts,
  UserComputerExecInput,
  UserComputers,
  UserComputerTrialDrafts,
  UserComputerWorkspaces,
} from "@himawari-agent/runtime-sandbox/computers";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPUTER_COMMAND_CANDIDATES,
  type ComputerCommands,
  createComputerCommands,
} from "../src/computer-commands.js";
import { createProductionComputerTools } from "../src/production-computer-tools.js";
import { runCapabilityNotice, runtimeEnvironmentNotice } from "../src/production-run-policy.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((entry) => rm(entry, { recursive: true, force: true })),
  );
});

async function computerWith(commands: readonly string[]) {
  const directory = await mkdtemp(path.join(tmpdir(), "computer-commands-"));
  directories.push(directory);
  for (const name of commands) {
    await writeFile(path.join(directory, name), "#!/bin/sh\n");
    await chmod(path.join(directory, name), 0o755);
  }
  const calls: UserComputerExecInput[] = [];
  const exec: UserComputers["exec"] = (input) => {
    calls.push(input);
    return new Promise((resolve) => {
      execFile(
        "/bin/sh",
        input.argv.slice(1),
        { env: { PATH: directory }, encoding: "buffer" },
        (error, stdout, stderr) =>
          resolve({ exitCode: error ? 1 : 0, stdout, stderr, truncated: false }),
      );
    });
  };
  const unused = async (): Promise<never> => {
    throw new Error("UNUSED");
  };
  const computers: UserComputers &
    UserComputerWorkspaces &
    UserComputerDrafts &
    UserComputerTrialDrafts = {
    exec,
    seedWorkspace: unused,
    settleDraft: unused,
    closeDraft: unused,
    applyDraftChange: unused,
    dropDraftChange: unused,
    readDraftChange: unused,
    readDraftNews: unused,
    inspectTrialDraft: unused,
    readTrialDraftFile: unused,
    dropTrialDraft: unused,
  };
  const { commands: read } = createProductionComputerTools({
    computers,
    runtimeRoot: () => "/opt/himawari",
  });
  if (!read) throw new Error("COMMANDS_MISSING");
  return { calls, read };
}

const deadlineAt = "2100-01-01T00:00:00.000Z";

describe("电脑里有哪些命令", () => {
  it("问的是用户的电脑：装在电脑里的算有，服务所在的机器上有、电脑里没有的算没有", async () => {
    const { calls, read } = await computerWith(["awk", "sunflower"]);
    const commands = await read({
      ownerId: "owner",
      candidates: ["awk", "tar", "sunflower"],
      deadlineAt,
    });
    expect(commands).toEqual({ available: ["awk", "sunflower"], unavailable: ["tar"] });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ ownerId: "owner", allowedDomains: [], deadlineAt });
  });

  it("读完之前不耽误这一轮，读完后一直用同一份；失败记下来，下一轮再读", async () => {
    const commands: ComputerCommands = { available: ["bash"], unavailable: ["zip"] };
    const failures: unknown[] = [];
    let reads = 0;
    let release = (): void => undefined;
    const board = createComputerCommands({
      read: (candidates) => {
        expect(candidates).toBe(COMPUTER_COMMAND_CANDIDATES);
        reads += 1;
        if (reads === 1) return Promise.reject(new Error("COMPUTER_UNAVAILABLE"));
        return new Promise((resolve) => {
          release = () => resolve(commands);
        });
      },
      onFailed: (error) => failures.push(error),
    });
    await expect.poll(() => failures.length).toBe(1);
    await expect
      .poll(() => {
        board();
        return reads;
      })
      .toBe(2);
    expect(board()).toBeUndefined();
    release();
    await expect.poll(() => board()).toBe(commands);
    expect(reads).toBe(2);
  });

  it("把有的和没有的命令告诉模型；还没读到时不写这一行", () => {
    const environment = runtimeEnvironmentNotice({
      coding: true,
      workspaceRoot: "/home/himawari/workspace",
      computerCommands: { available: ["bash", "sed"], unavailable: ["awk", "zip"] },
    });
    expect(environment).toContain("能直接用的常用命令：bash、sed");
    expect(environment).toContain("沙箱里没有：awk、zip");
    expect(runCapabilityNotice({ coding: true })).toContain("command -v");
    expect(runCapabilityNotice({ coding: true })).not.toContain("bash、sed");
    expect(runtimeEnvironmentNotice({ coding: true, workspaceRoot: null })).not.toContain(
      "常用命令",
    );
  });

  it("不列要联网才有用的命令", () => {
    for (const network of ["curl", "wget", "pip", "pip3", "npm"])
      expect(COMPUTER_COMMAND_CANDIDATES).not.toContain(network);
  });
});
