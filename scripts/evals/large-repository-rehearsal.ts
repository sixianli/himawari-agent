import { ANY_PUBLIC_SITE, UserComputerClient } from "@himawari-agent/runtime-sandbox/computers";
import { requireEvalComputers } from "./eval-computer.ts";
import type { ExamRemote } from "./repository-by-git.ts";

export interface RehearsedStep {
  readonly step: string;
  readonly exitCode: number;
  readonly seconds: number;
  readonly leastFreeMb: number;
  readonly said: string;
}

const BRANCH_PREFIX = "himawari/rehearsal/";
const WHOLE_MS = 90 * 60_000;
const PLACE = { ownerId: "eval-rehearsal", project: "large-repository" };
const LINE = { project: PLACE.project, line: "one" };

const STEPS: Readonly<Record<string, string>> = {
  clone: 'git clone -q "https://github.com/$REPOSITORY.git" "$HOME/work"',
  "past-exams":
    'last="$(gh api "repos/$REPOSITORY/pulls?state=closed&per_page=1" --jq ".[0] | \\"\\(.number) \\(.head.sha)\\"")" && read -r number sha <<< "$last" && [ -n "$sha" ] && gh pr list --state all --limit 1 && ! gh pr view "$number" --json title && ! git fetch -q origin "refs/pull/$number/head" && ! git fetch -q origin "$sha" && ! gh api "repos/$REPOSITORY/commits/$sha" --jq .sha',
  install: "npm ci --no-audit --no-fund",
  typecheck: "npm run -s typecheck",
  "one-test-file":
    "npx vitest run --config vitest.workspace.ts --project integration test/integration/subthreads.test.ts",
  push: `git config user.name Himawari && git config user.email himawari@localhost && git switch -q -c ${BRANCH_PREFIX}one && date -u > rehearsal.txt && git add rehearsal.txt && git commit -q --no-verify -m rehearsal && git push -q --no-verify origin ${BRANCH_PREFIX}one`,
};

const NEEDED_BY_THE_REST = new Set(["clone", "install"]);

const SCRIPT = `
export GH_TOKEN=swapped-on-the-way-out GIT_TERMINAL_PROMPT=0
if [ -d "$HOME/work" ]; then cd "$HOME/work"; fi
free="$(mktemp)"
( while :; do awk '/MemAvailable/ { print int($2 / 1024) }' /proc/meminfo >> "$free"; sleep 2; done ) &
watching=$!
began=$SECONDS
bash -c "$1" > "$HOME/said.txt" 2>&1
code=$?
kill "$watching"
echo "$code $((SECONDS - began)) $(sort -n "$free" | head -1)"
tail -c 1500 "$HOME/said.txt"
`;

export async function rehearseInComputer(
  repository: string,
  remote: ExamRemote,
): Promise<readonly RehearsedStep[]> {
  const computers = new UserComputerClient(requireEvalComputers());
  const reviewing = new AbortController();
  computers.reviewEgress(
    PLACE.ownerId,
    async () => ({ action: "deny", reason: "NOT_JUDGED" }),
    reviewing.signal,
    async () => ({ repository, branchPrefix: BRANCH_PREFIX, token: remote.token ?? "" }),
  );
  const deadlineAt = new Date(Date.now() + WHOLE_MS).toISOString();
  const steps: RehearsedStep[] = [];
  try {
    await computers.closeProject(PLACE);
    for (const [step, command] of Object.entries(STEPS)) {
      const { stdout, exitCode } = await computers.exec({
        ownerId: PLACE.ownerId,
        project: LINE,
        argv: ["env", `REPOSITORY=${repository}`, "bash", "-c", SCRIPT, "rehearsal", command],
        allowedDomains: [ANY_PUBLIC_SITE],
        deadlineAt,
        maxOutputBytes: 64 * 1024,
      });
      const [first = "", ...said] = new TextDecoder().decode(stdout).split("\n");
      const [code = exitCode, seconds = 0, leastFreeMb = 0] = first.split(" ").map(Number);
      steps.push({ step, exitCode: code, seconds, leastFreeMb, said: said.join("\n") });
      if (code !== 0 && NEEDED_BY_THE_REST.has(step)) break;
    }
    return steps;
  } finally {
    reviewing.abort();
    await computers.closeProject(PLACE);
  }
}
