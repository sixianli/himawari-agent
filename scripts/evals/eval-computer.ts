import path from "node:path";
import { PI_COMPUTER_WORKSPACE } from "@himawari-agent/execution-contracts";
import {
  type UserComputerClient,
  UserComputerError,
} from "@himawari-agent/runtime-sandbox/computers";

const COMPUTER_MISSING = "CODING_COMPUTER_UNAVAILABLE";
export const DUMP_WORKSPACE = `
const fs = require("node:fs");
const path = require("node:path");
const [root, fileLimit, byteLimit] = [process.argv[1], Number(process.argv[2]), Number(process.argv[3])];
const files = {};
const walk = (directory) => {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (Object.keys(files).length >= fileLimit) return;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && entry.name !== ".env" && fs.statSync(full).size <= byteLimit)
      files[path.relative(root, full)] = fs.readFileSync(full, "utf8");
  }
};
if (fs.existsSync(root)) walk(root);
process.stdout.write(JSON.stringify(fs.existsSync(root) ? files : null));
`;

export function requireEvalComputers(
  socket: string = process.env["HIMAWARI_EVAL_COMPUTERS_SOCKET"]?.trim() ?? "",
): string {
  if (socket === "" || !path.isAbsolute(socket))
    throw new Error(
      "PRODUCT_PATH_EVAL_COMPUTER_MISSING: 编程工具只在每人一台电脑里跑，先起电脑服务并设 HIMAWARI_EVAL_COMPUTERS_SOCKET（见 .github/workflows/eval-claude-manual.yml）",
    );
  return socket;
}

export function assertToolsReachedComputer(
  steps: readonly { readonly name: string; readonly output: string }[],
): void {
  const refused = steps.filter((step) => step.output.includes(COMPUTER_MISSING));
  if (refused.length > 0)
    throw new Error(
      `PRODUCT_PATH_EVAL_COMPUTER_REFUSED: ${refused.length} 次工具调用回 ${COMPUTER_MISSING}（${[...new Set(refused.map((step) => step.name))].join("、")}），这次成绩不算`,
    );
}

export async function readComputerWorkspace(
  computers: Pick<UserComputerClient, "exec">,
  ownerId: string,
  limits: { readonly files: number; readonly bytes: number },
): Promise<Record<string, string> | null> {
  const result = await computers.exec({
    ownerId,
    argv: [
      "node",
      "-e",
      DUMP_WORKSPACE,
      PI_COMPUTER_WORKSPACE,
      String(limits.files),
      String(limits.bytes),
    ],
    allowedDomains: [],
    deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    maxOutputBytes: limits.files * limits.bytes,
  });
  const stdout = new TextDecoder().decode(result.stdout);
  if (result.exitCode !== 0 || result.truncated)
    throw new Error(
      `PRODUCT_PATH_EVAL_COMPUTER_READ_FAILED exit=${result.exitCode} truncated=${result.truncated} ${new TextDecoder().decode(result.stderr).slice(0, 400)}`,
    );
  return JSON.parse(stdout) as Record<string, string> | null;
}

export async function closeProjectComputers(
  computers: Pick<UserComputerClient, "closeProject">,
  ownerId: string,
  projects: readonly string[],
  { tries = 60, waitMs = 1_000 }: { readonly tries?: number; readonly waitMs?: number } = {},
): Promise<readonly string[]> {
  const left: string[] = [];
  for (const project of projects)
    for (let attempt = 1; ; attempt += 1)
      try {
        await computers.closeProject({ ownerId, project });
        break;
      } catch (error) {
        if (!(error instanceof UserComputerError) || error.code !== "COMPUTER_UNAVAILABLE")
          throw error;
        if (attempt === tries) {
          left.push(project);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
  if (left.length > 0)
    console.warn(`PRODUCT_PATH_EVAL_COMPUTER_LEFT ${left.length} 台项目电脑一直在用，没收拾掉`);
  return left;
}
