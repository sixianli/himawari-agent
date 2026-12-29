import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  COMPUTER_WORKSPACE,
  type UserComputerDrafts,
  type UserComputerExecInput,
  type UserComputers,
  type UserComputerTrialDrafts,
  type UserComputerWorkspaces,
} from "@himawari-agent/runtime-sandbox/computers";
import {
  type DraftPaths,
  prepareDraftLayers,
  settleDraft,
} from "../../packages/runtime-sandbox/src/user-computer/drafts.ts";

const unused = async (): Promise<never> => {
  throw new Error("UNUSED");
};

export async function localFileComputer(at: string) {
  const root = await mkdtemp(path.join(tmpdir(), "file-computer-"));
  const lower = path.join(root, "home");
  const paths: DraftPaths = {
    root: path.join(root, "draft"),
    upper: path.join(root, "draft", "upper"),
    work: path.join(root, "draft", "work"),
    view: path.join(root, "view"),
    state: path.join(root, "draft", "state.json"),
  };
  await mkdir(path.join(lower, "workspace"), { recursive: true });
  await mkdir(path.join(paths.view, "workspace"), { recursive: true });
  await prepareDraftLayers(paths, at);
  const placedIn: (string | undefined)[] = [];
  const settles: string[] = [];
  const computers = {
    seedWorkspace: async () => ({ seeded: false }),
    exec: async (input: UserComputerExecInput) => {
      if (input.argv.includes("himawari-place") || input.argv[0] === "python3")
        placedIn.push(input.draft);
      const workspace = path.join(input.draft ? paths.view : lower, "workspace");
      const [program, ...args] = input.argv.map((word) =>
        word === COMPUTER_WORKSPACE ? workspace : word,
      );
      const child = spawn(program as string, args, { cwd: workspace });
      const collect = (stream: NodeJS.ReadableStream) => {
        const parts: Buffer[] = [];
        stream.on("data", (part: Buffer) => parts.push(part));
        return parts;
      };
      const stdout = collect(child.stdout);
      const stderr = collect(child.stderr);
      child.stdin.on("error", () => undefined);
      child.stdin.end(input.stdin ?? new Uint8Array());
      const exitCode = await new Promise<number>((resolve) =>
        child.once("close", (code) => resolve(code ?? 1)),
      );
      return {
        exitCode,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        truncated: false,
      };
    },
    settleDraft: async (input: { settleId: string; hold?: never; report?: never }) => {
      settles.push(input.settleId);
      await cp(path.join(paths.view, "workspace"), path.join(paths.upper, "workspace"), {
        recursive: true,
      });
      return settleDraft({
        lower,
        paths,
        settleId: input.settleId,
        report: input.report as never,
        pendingUntil: at,
        ...(input.hold ? { hold: input.hold } : {}),
      });
    },
    closeDraft: unused,
    applyDraftChange: unused,
    dropDraftChange: unused,
    readDraftChange: unused,
    inspectTrialDraft: unused,
    readTrialDraftFile: unused,
    dropTrialDraft: unused,
  } as unknown as UserComputers &
    UserComputerWorkspaces &
    UserComputerDrafts &
    UserComputerTrialDrafts;
  const workspace = path.join(lower, "workspace");
  return {
    computers,
    workspace,
    draft: path.join(paths.view, "workspace"),
    placedIn,
    settles,
    close: () => rm(root, { recursive: true, force: true }),
  };
}
