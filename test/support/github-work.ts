import { expect } from "vitest";
import { PROJECT_MERGE_CAPABILITY_REF } from "../../apps/agent-service/src/project-merge-entry.ts";
import type { FakeGithub } from "./fake-github.ts";
import {
  type AskedModel,
  heard,
  lastSaid,
  type ProjectLineBench,
  ranTool,
} from "./project-line-bench.ts";

const AUTHOR = "git -c user.name=t -c user.email=t@t";

export interface PullNow {
  readonly number: number;
  readonly state: string;
  readonly merge: string | null;
  readonly line: string;
}

export function githubWork(
  setup: () => { readonly bench: ProjectLineBench; readonly github: FakeGithub },
  repository: string,
) {
  const branchOf = (asked: AskedModel) =>
    `${/以 (himawari\/[0-9a-f]{8}\/) 开头/u.exec(heard(asked))?.[1]}work`;
  const begin = (asked: AskedModel, from = "origin/main") =>
    `git remote add origin ${setup().github.gitUrl(repository)}; git fetch -q origin && git checkout -q -f -B ${branchOf(asked)} ${from}`;
  const push = (asked: AskedModel) =>
    `git add -A && ${AUTHOR} commit -q --allow-empty -m 改动 && git push -q origin HEAD:refs/heads/${branchOf(asked)}`;
  const open = (asked: AskedModel, title: string) =>
    `curl -fsS -X POST -d '{"head":"${branchOf(asked)}","title":"${title}"}' ${setup().github.openPull(repository)}`;
  const pulls = () =>
    setup().bench.query<PullNow>(
      `SELECT pull.number, pull.state, done.state AS merge, pull.thread_id AS line
       FROM project_pulls pull LEFT JOIN project_merges done USING (thread_id, number)
       ORDER BY pull.number`,
    );
  const merged = () => pulls().filter(({ merge }) => merge === "merged");
  return {
    branchOf,
    push,
    make: (asked: AskedModel, title: string, change: string, from?: string) => ({
      run: [begin(asked, from), change, push(asked), open(asked, title)].join(" && "),
    }),
    mergeMain: `git fetch -q origin; ${AUTHOR} merge -q origin/main`,
    leaveConflict: "git merge --abort",
    tellConflict: (told: object) =>
      `cat > "$HOME/.himawari/conflict.json" <<'TOLD'\n${JSON.stringify(told)}\nTOLD\n`,
    pulls,
    merged,
    mergedDeeds: () =>
      setup().bench.query<{ title: string; state: string; basis: string }>(
        "SELECT title, state, basis FROM action_ledger WHERE capability_ref = ? ORDER BY created_at",
        PROJECT_MERGE_CAPABILITY_REF,
      ),
    told: (words: string) =>
      setup().bench.asked.filter((asked) => !ranTool(asked) && lastSaid(asked).includes(words)),
    onMain: (name: string) => setup().github.git(repository, "show", `refs/heads/main:${name}`),
    mainHistory: async () =>
      (await setup().github.git(repository, "rev-list", "--first-parent", "refs/heads/main")).split(
        "\n",
      ),
    stays: async (what: () => unknown) => {
      const before = JSON.stringify(what());
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      expect(JSON.stringify(what())).toBe(before);
    },
  };
}

export const alsoDo = (title: string, more: object = {}) => ({
  title,
  text: `把“${title}”加上`,
  done_when: [`${title}能用`],
  ...more,
});
