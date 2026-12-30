import type {
  ProjectLineRecord,
  ProjectMergeRecord,
  ProjectPullRecord,
  ProjectRepositoryRecord,
} from "@himawari-agent/application";
import {
  PROJECT_NOT_CHECKED_CHECKS_NEVER_ENDED,
  PROJECT_PULL_ASK,
  PROJECT_PULL_ASK_CHECKS,
  PROJECT_PULL_ASK_OFF,
  PROJECT_PULL_ASK_PUBLISHES,
  PROJECT_PULL_ASK_REFUSED,
  PROJECT_PULL_CLOSED,
  PROJECT_PULL_CONFLICT,
  PROJECT_PULL_IS_MERGED,
  PROJECT_PULL_SOMEONE_PUSHED,
  PROJECT_PULL_UPDATE_BY_HAND,
  PROJECT_REPAIR_MAIN,
  PROJECT_REQUIREMENT_BOTH_SIDES,
  PROJECT_REQUIREMENT_MAIN_REPAIRED,
  PROJECT_RESULT_CONFLICT_STUCK,
  PROJECT_RESULT_MERGED,
  PROJECT_RESULT_STILL_TO_LAND,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { AcceptanceRequirement } from "./production-acceptance.js";
import type {
  ProjectGithub,
  PullCheck,
  PullLook,
  PullMergeAttempt,
} from "./production-project-github.js";
import { oneLine, type ProjectDesk } from "./production-subthreads.js";

export const BOTH_SIDES: AcceptanceRequirement = {
  id: "r:both-sides",
  text: PROJECT_REQUIREMENT_BOTH_SIDES.text,
};

const COMMITS_TOLD = 20;
const CONFLICT_TIMES = 2;
const TOGETHER_FROM = 3;
export const CHECKS_END_WITHIN_MS = 6 * 60 * 60_000;

export const pullCheckLine = ({ name, url, why }: PullCheck) =>
  `- ${oneLine(name)}${url && ` ${url}`}${why ? `：${oneLine(why)}` : ""}`;

export interface AcceptedWork {
  readonly line: ProjectLineRecord;
  readonly runId: string;
  readonly checkId: string;
  readonly commit: string;
  readonly result: string;
  readonly publishes: string | null;
  readonly loosens: string | null;
}

export interface ProjectMergingOptions {
  readonly github: ProjectGithub;
  readonly desk: Pick<ProjectDesk, "handBack" | "line">;
  readonly now: () => string;
  readonly keepText: (key: unknown, text: string) => Promise<string>;
  readonly readText: (ref: string) => Promise<string>;
  readonly lines: (projectId: string) => Promise<readonly ProjectLineRecord[]>;
  readonly saveVersion: (line: ProjectLineRecord, merge: ProjectMergeRecord) => Promise<number>;
  readonly keepVersion: (
    line: ProjectLineRecord,
    version: number,
    merge: ProjectMergeRecord,
  ) => Promise<void>;
  readonly mergedHere: (
    line: ProjectLineRecord,
    look: PullLook,
    merge: ProjectMergeRecord,
  ) => Promise<void>;
  readonly merged: (line: ProjectLineRecord) => Promise<void>;
  readonly mainChecked: (projectId: string) => Promise<void>;
  readonly reopen: (line: ProjectLineRecord) => Promise<void>;
  readonly requirementsOf: (
    line: ProjectLineRecord,
  ) => Promise<{ readonly title: string; readonly requirements: readonly AcceptanceRequirement[] }>;
  readonly goOn: (
    line: ProjectLineRecord,
    text: string,
    key: unknown,
    borrowed?: readonly AcceptanceRequirement[],
  ) => Promise<void>;
  readonly repair: (
    projectId: string,
    text: string,
    requirement: AcceptanceRequirement,
    key: unknown,
  ) => Promise<void>;
  readonly onFailure?: (code: string, error: unknown) => void;
}

type QueuedPull = ProjectPullRecord & { readonly merge: ProjectMergeRecord };

const queued = (pull: ProjectPullRecord): pull is QueuedPull =>
  pull.state === "open" && pull.merge?.state === "queued";

export class ProjectMerging {
  readonly #options: ProjectMergingOptions;

  constructor(options: ProjectMergingOptions) {
    this.#options = options;
  }

  async accepted(work: AcceptedWork): Promise<boolean> {
    const { github, desk, keepText, now } = this.#options;
    const { line, runId, checkId, commit, result, publishes, loosens } = work;
    const home = await github.home(line.projectId);
    const pull = await github.latest(line);
    if (!home || !pull || pull.state === "closed" || pull.merge?.state === "merged") return false;
    const reasons = [
      ...(home.autoMerge ? [] : [PROJECT_PULL_ASK_OFF.text]),
      ...(loosens !== null && (await github.changesChecks(home, pull.number))
        ? [renderPrompt(PROJECT_PULL_ASK_CHECKS, { why: oneLine(loosens) })]
        : []),
      ...(publishes === null || (await github.target(home)) !== undefined
        ? []
        : [renderPrompt(PROJECT_PULL_ASK_PUBLISHES, { why: oneLine(publishes) })]),
    ];
    const merge: ProjectMergeRecord = {
      state: reasons.length === 0 ? "queued" : "asked",
      acceptedCommit: commit,
      updatedCommit: null,
      mergedCommit: null,
      checkId,
      version: null,
      approvedByOwner: false,
      runId,
      resultRef: await keepText([line.threadId, pull.number, runId, "accepted"], result),
      acceptedAt: now(),
      mergedAt: null,
      mainCheckedAt: null,
    };
    if (pull.state === "merged") {
      const look = await github.look(line);
      if (look) await this.#merged(home, line, look, { ...merge, state: "queued" });
      return look !== undefined;
    }
    await github.setMerge(pull, merge);
    if (reasons.length > 0)
      await desk.handBack(
        line.threadId,
        runId,
        result + renderPrompt(PROJECT_PULL_ASK, { why: reasons.join("\n") }),
      );
    else await github.heard(home.repository);
    return true;
  }

  async queue(line: ProjectLineRecord, pull: ProjectPullRecord): Promise<void> {
    const { github, now, reopen } = this.#options;
    const home = await github.home(line.projectId);
    if (!home || !pull.merge) throw new Error("PROJECT_PULL_NOT_ACCEPTED");
    await github.setMerge(pull, {
      ...pull.merge,
      state: "queued",
      approvedByOwner: true,
      acceptedAt: now(),
    });
    await reopen(line);
    await github.heard(home.repository);
  }

  async conflict(line: ProjectLineRecord, look: PullLook, runId?: string): Promise<void> {
    const { desk, github, goOn, lines, requirementsOf } = this.#options;
    const home = await github.home(line.projectId);
    if (!home) return;
    const { headCommit, number } = look.record;
    const times = look.conflict?.open ? look.conflict.times + 1 : 1;
    if (times > CONFLICT_TIMES) {
      await desk.handBack(
        line.threadId,
        runId ?? `${line.threadId}:conflict:${headCommit}`,
        renderPrompt(PROJECT_RESULT_CONFLICT_STUCK, { url: look.url }),
      );
      await github.dropMerge(look.record);
      return github.save(look, { waitingRunId: null, conflict: null });
    }
    const commits = await github.newOnMain(home, headCommit);
    const fresh = new Set(commits.map(({ commit }) => commit));
    const known = (await github.pulls(line.projectId)).filter(
      ({ merge }) => merge?.mergedCommit && fresh.has(merge.mergedCommit),
    );
    const ours = await lines(line.projectId);
    const sides = await Promise.all(
      known.flatMap((pull) => {
        const other = ours.find(({ threadId }) => threadId === pull.threadId);
        return other && other.threadId !== line.threadId
          ? [requirementsOf(other).then((wanted) => ({ ...wanted, pull }))]
          : [];
      }),
    );
    const told = new Set(sides.map(({ pull }) => pull.merge?.mergedCommit));
    await goOn(
      line,
      renderPrompt(PROJECT_PULL_CONFLICT, {
        url: look.url,
        items: [
          ...sides.map(
            ({ title, requirements }) =>
              `- ${title}，它要做到：\n${requirements.map(({ text }) => `  · ${text}`).join("\n")}`,
          ),
          ...commits
            .filter(({ commit }) => !told.has(commit))
            .slice(-COMMITS_TOLD)
            .map(({ title }) => `- ${oneLine(title)}`),
        ].join("\n"),
      }),
      [line.threadId, number, headCommit, commits.at(-1)?.commit, runId, "conflict"],
      [BOTH_SIDES, ...sides.flatMap(({ requirements }) => requirements)],
    );
    await github.save(look, {
      waitingRunId: null,
      conflict: {
        open: true,
        theirs: "",
        ours: "",
        together: "",
        question: "",
        choices: [],
        times,
      },
    });
  }

  async news(line: ProjectLineRecord, look: PullLook): Promise<boolean> {
    const { github, desk, goOn, readText } = this.#options;
    const { merge, number, state, headCommit } = look.record;
    if (!merge) return false;
    const home = await github.home(line.projectId);
    if (!home) return false;
    if (merge.state === "merged") {
      await this.#watchMain(home, look, merge);
      return true;
    }
    if (state === "merged") {
      await this.#merged(home, line, look, merge);
      return true;
    }
    if (state === "closed") {
      if (merge.state === "queued")
        await desk.handBack(
          line.threadId,
          `${merge.runId}:closed`,
          (await readText(merge.resultRef)) + PROJECT_PULL_CLOSED.text,
        );
      await github.dropMerge(look.record);
      await github.save(look, { waitingRunId: null });
      return true;
    }
    if (look.mergeable === false) {
      await this.conflict(line, look);
      return true;
    }
    if (merge.state !== "queued") return false;
    const expected = merge.updatedCommit ?? merge.acceptedCommit;
    if (headCommit !== expected) {
      if (await github.onlyBroughtUpToDate(home, expected, headCommit)) {
        const updated = { ...merge, updatedCommit: headCommit };
        await github.setMerge(look.record, updated);
        return this.news(line, { ...look, record: { ...look.record, merge: updated } });
      }
      await goOn(line, renderPrompt(PROJECT_PULL_SOMEONE_PUSHED, { url: look.url }), [
        line.threadId,
        number,
        headCommit,
        "someone-pushed",
      ]);
      await github.save(look, { waitingRunId: null });
      return true;
    }
    if (!look.settled) {
      if (look.waitedMs >= CHECKS_END_WITHIN_MS)
        await this.#askInstead(
          line,
          look,
          merge,
          "never-ended",
          PROJECT_NOT_CHECKED_CHECKS_NEVER_ENDED.text,
        );
      await github.save(look, { waitingRunId: null });
      return true;
    }
    if (look.record.checks === "failed") return false;
    const [first, ...others] = await this.#waiting(home, line.projectId);
    if (first?.threadId === line.threadId)
      await this.#merge(home, line, look, merge, [{ ...look.record, merge }, ...others]);
    else await github.save(look, { waitingRunId: null });
    return true;
  }

  async #askInstead(
    line: ProjectLineRecord,
    look: PullLook,
    merge: ProjectMergeRecord,
    what: string,
    why: string,
  ): Promise<void> {
    const { desk, github, readText } = this.#options;
    await github.setMerge(look.record, { ...merge, state: "asked" });
    await desk.handBack(
      line.threadId,
      `${merge.runId}:${what}:${merge.acceptedAt}`,
      (await readText(merge.resultRef)) + renderPrompt(PROJECT_PULL_ASK, { why }),
    );
  }

  async #watchMain(
    home: ProjectRepositoryRecord,
    look: PullLook,
    merge: ProjectMergeRecord,
  ): Promise<void> {
    const { github, mainChecked, now } = this.#options;
    let checked = merge.mainCheckedAt !== null;
    if (!checked) {
      const main = await github.mainChecks(home);
      if (main.checks !== "running") {
        await this.#repairMain(home.projectId, main);
        await github.setMerge(look.record, { ...merge, mainCheckedAt: now() });
        checked = true;
      }
    }
    if (checked) await mainChecked(home.projectId);
    await github.save(look, { waitingRunId: null });
  }

  async #repairMain(
    projectId: string,
    main: Awaited<ReturnType<ProjectGithub["mainChecks"]>>,
  ): Promise<boolean> {
    if (main.checks !== "failed") return false;
    await this.#options.repair(
      projectId,
      renderPrompt(PROJECT_REPAIR_MAIN, { items: main.failing.map(pullCheckLine).join("\n") }),
      {
        id: "r:main-repaired",
        text: renderPrompt(PROJECT_REQUIREMENT_MAIN_REPAIRED, {
          items: main.failing.map(({ name }) => oneLine(name)).join("、"),
        }),
      },
      [projectId, main.commit, "repair-main"],
    );
    return true;
  }

  async #waiting(home: ProjectRepositoryRecord, projectId: string): Promise<readonly QueuedPull[]> {
    const { desk, github, lines } = this.#options;
    const [pulls, all] = [await github.pulls(projectId), await lines(projectId)];
    const lineOf = (pull: ProjectPullRecord) => all.find((one) => one.threadId === pull.threadId);
    const broken = await this.#repairMain(projectId, await github.mainChecks(home));
    const waitsForAnother = (after: string | null | undefined) =>
      after != null && pulls.filter((pull) => pull.threadId === after).at(-1)?.state !== "merged";
    const waiting = [];
    for (const pull of pulls.filter(queued))
      if ((await desk.line(pull.threadId))?.status !== "stopped") waiting.push(pull);
    return waiting
      .filter((pull) => !broken || lineOf(pull)?.repairsMain === true)
      .filter((pull) => !waitsForAnother(lineOf(pull)?.afterThreadId))
      .sort((one, other) => one.merge.acceptedAt.localeCompare(other.merge.acceptedAt));
  }

  async #merge(
    home: ProjectRepositoryRecord,
    line: ProjectLineRecord,
    look: PullLook,
    merge: ProjectMergeRecord,
    waiting: readonly QueuedPull[],
  ): Promise<void> {
    const { github, goOn } = this.#options;
    const { checks, headCommit, number } = look.record;
    const byHand = () =>
      goOn(line, renderPrompt(PROJECT_PULL_UPDATE_BY_HAND, { url: look.url }), [
        line.threadId,
        number,
        headCommit,
        "update-by-hand",
      ]);
    let attempt: PullMergeAttempt;
    if (await github.contained(home, headCommit)) return github.save(look, { waitingRunId: null });
    if (await github.hasMergeQueue(home)) attempt = await github.enqueue(home, look);
    else {
      const ready = waiting.filter(
        ({ checks, headCommit, merge }) =>
          checks === "passed" && headCommit === (merge.updatedCommit ?? merge.acceptedCommit),
      );
      if (ready.length >= TOGETHER_FROM && ready[0] === waiting[0]) {
        const together = await github.mergeTogether(home, ready);
        if (together !== "separately") {
          await github.save(look, { waitingRunId: null });
          if (together === "merged") await github.heard(home.repository);
          return;
        }
      }
      const checked = checks === "passed" || headCommit === merge.acceptedCommit;
      if (await github.behind(home, headCommit)) {
        if (checks !== "passed" || !(await github.bringUpToDate(home, number, headCommit)))
          await byHand();
        return github.save(look, { waitingRunId: null });
      }
      if (!checked) {
        await byHand();
        return github.save(look, { waitingRunId: null });
      }
      attempt = await github.merge(home, look);
    }
    if (attempt.kind === "merged") {
      const now = await github.look(line);
      if (now?.record.state === "merged") return this.#merged(home, line, now, merge);
    }
    if (attempt.kind === "refused")
      await this.#askInstead(
        line,
        look,
        merge,
        "refused",
        renderPrompt(PROJECT_PULL_ASK_REFUSED, { why: oneLine(attempt.why) }),
      );
    await github.save(look, { waitingRunId: null });
  }

  async #merged(
    home: ProjectRepositoryRecord,
    line: ProjectLineRecord,
    look: PullLook,
    merge: ProjectMergeRecord,
  ): Promise<void> {
    const { github, desk, keepVersion, merged, mergedHere, now, onFailure, readText, saveVersion } =
      this.#options;
    const asAccepted = look.record.headCommit === (merge.updatedCommit ?? merge.acceptedCommit);
    const version = asAccepted ? await saveVersion(line, merge) : null;
    await github
      .tidy(home, look, version)
      .then(() => (version === null ? undefined : keepVersion(line, version, merge)))
      .catch((error: unknown) => onFailure?.("PROJECT_MERGE_NOT_TIDIED", error));
    if (merge.state === "queued" && !look.mergedByPerson) await mergedHere(line, look, merge);
    if (merge.state === "queued") {
      const target = await github.target(home);
      await desk.handBack(
        line.threadId,
        `${merge.runId}:merged`,
        [
          await readText(merge.resultRef),
          "\n",
          version === null
            ? PROJECT_PULL_IS_MERGED.text
            : renderPrompt(PROJECT_RESULT_MERGED, { version: String(version) }),
          target === undefined ? "" : renderPrompt(PROJECT_RESULT_STILL_TO_LAND, { target }),
        ].join(""),
      );
    }
    await github.setMerge(look.record, {
      ...merge,
      state: "merged",
      version,
      mergedCommit: look.mergedCommit,
      mergedAt: now(),
    });
    await github.save(look, { waitingRunId: null });
    await merged(line);
    await github.heard(home.repository);
  }
}
