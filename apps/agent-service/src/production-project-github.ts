import { createHash } from "node:crypto";
import path from "node:path";
import type {
  ClockPort,
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadStorePort,
  ProductConfiguration,
  ProjectGithubStorePort,
  ProjectMergeRecord,
  ProjectPlannedLine,
  ProjectPullChecks,
  ProjectPullRecord,
  ProjectPullState,
  ProjectRepositoryRecord,
} from "@himawari-agent/application";
import {
  GITHUB_EVENTS_PATH,
  type GithubAnswer,
  GithubApp,
  GithubAppError,
  type GithubPermissions,
  githubSignatureMatches,
  PROJECTS_GITHUB_SECRET_PURPOSE,
  readRestrictedPrivateKeyPem,
} from "@himawari-agent/platform-node";
import type { GithubAccessOf, GithubLine } from "@himawari-agent/runtime-sandbox/computers";

const LINE_PERMISSIONS: GithubPermissions = Object.freeze({
  actions: "write",
  checks: "read",
  contents: "write",
  metadata: "read",
  pull_requests: "write",
  statuses: "read",
  workflows: "write",
});
const LOOK_PERMISSIONS: GithubPermissions = Object.freeze({
  actions: "read",
  checks: "read",
  contents: "read",
  metadata: "read",
  pull_requests: "read",
  statuses: "read",
});
const MERGE_PERMISSIONS: GithubPermissions = Object.freeze({
  contents: "write",
  metadata: "read",
  pull_requests: "write",
  workflows: "write",
});
const CHECKS_FOLDER = ".github/";
const GITHUB_ITSELF = "web-flow";
const MERGE_METHODS = Object.freeze([
  { method: "merge", allowed: "allow_merge_commit" },
  { method: "squash", allowed: "allow_squash_merge" },
  { method: "rebase", allowed: "allow_rebase_merge" },
]);
const IN_QUEUE = `query ($pull: ID!) { node(id: $pull) { ... on PullRequest { isInMergeQueue } } }`;
const ENQUEUE = `mutation ($pull: ID!, $head: GitObjectID!) {
  enqueuePullRequest(input: { pullRequestId: $pull, expectedHeadOid: $head }) {
    mergeQueueEntry { position }
  }
}`;
const HOOK_PERMISSIONS: GithubPermissions = Object.freeze({
  metadata: "read",
  repository_hooks: "write",
});
const hookUrlOf = (publicOrigin: string) => `${publicOrigin}${GITHUB_EVENTS_PATH}`;
const HOOK_EVENTS = Object.freeze([
  "check_suite",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "push",
  "pull_request_review_comment",
  "status",
]);

const PAGE = 100;
const PAGES = 10;
const MERGED_SHOWN = 20;
const CHECKS_APPEAR_WITHIN_MS = 2 * 60_000;
const QUIET_AFTER_FAILURE_MS = 60_000;
const LOOK_AGAIN_AFTER_MS = 10 * 60_000;
const MEMBERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const FINE = new Set(["success", "neutral", "skipped"]);
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/u;
const NEW_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;

type Json = Readonly<Record<string, unknown>>;
const object = (value: unknown) =>
  (value !== null && typeof value === "object" ? value : {}) as Json;
const list = (value: unknown): readonly Json[] => (Array.isArray(value) ? value.map(object) : []);
const time = (value: unknown) => new Date(String(value)).toISOString();
const notOnThisPlan = ({ status, body }: GithubAnswer) =>
  status === 403 &&
  /make this repository public to enable this feature/iu.test(String(object(body)["message"]));
const digest = (value: unknown, length: number) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);

const runState = (status: unknown, conclusion: unknown): PullCheckState => {
  if (status !== "completed") return "running";
  return FINE.has(String(conclusion)) ? "passed" : "failed";
};
const statusState = (state: unknown): PullCheckState => {
  if (state === "pending") return "running";
  return state === "success" ? "passed" : "failed";
};

export interface ProjectGithubLine {
  readonly projectId: string;
  readonly threadId: string;
}

export type PullCheckState = "running" | "passed" | "failed" | "not_started";

export interface PullCheck {
  readonly name: string;
  readonly url: string;
  readonly state: PullCheckState;
  readonly why?: string;
  readonly redBefore?: true;
}

export interface ProjectGithubPage {
  readonly repository: string;
  readonly url: string;
  readonly madeHere: boolean;
  readonly autoMerge: boolean;
  readonly pull: {
    readonly number: number;
    readonly title: string;
    readonly url: string;
    readonly state: ProjectPullState;
    readonly checks: ProjectPullChecks;
    readonly items: readonly PullCheck[];
    readonly lookedAt: string;
    readonly mergeCommit: string | null;
  } | null;
}

export interface ProjectGithubMain {
  readonly repository: string;
  readonly url: string;
  readonly checks: ProjectPullChecks;
  readonly items: readonly PullCheck[];
  readonly merged: readonly {
    readonly number: number;
    readonly title: string;
    readonly url: string;
    readonly version: number | null;
    readonly mergedAt: string;
  }[];
}

export interface PullComment {
  readonly author: string;
  readonly text: string;
  readonly url: string;
  readonly at: string;
  readonly place: string | null;
}

export interface PullFix {
  readonly checks: readonly string[];
  readonly fixed: boolean;
}

export interface PullConflict {
  readonly open: boolean;
  readonly theirs: string;
  readonly ours: string;
  readonly together: string;
  readonly question: string;
  readonly choices: readonly string[];
  readonly times: number;
}

interface PullNote {
  readonly url: string;
  readonly title: string;
  readonly items: readonly PullCheck[];
  readonly tries: Readonly<Record<string, number>>;
  readonly onComputer: boolean;
  readonly branch: string;
  readonly fixes: readonly PullFix[];
  readonly conflict: PullConflict | null;
}

export interface PullLook extends PullNote {
  readonly record: ProjectPullRecord;
  readonly nodeId: string;
  readonly mergedCommit: string | null;
  readonly mergedByPerson: boolean;
  readonly mergeable: boolean | null;
  readonly failing: readonly PullCheck[];
  readonly notStarted: readonly PullCheck[];
  readonly comments: readonly PullComment[];
  readonly settled: boolean;
  readonly waitedMs: number;
}

export type PullMergeAttempt =
  | { readonly kind: "merged" | "queued" | "moved" }
  | { readonly kind: "refused"; readonly why: string };

export type RepositoryChoice =
  | { readonly kind: "none" }
  | { readonly kind: "new"; readonly name: string }
  | { readonly kind: "existing"; readonly repository: string; readonly defaultBranch: string };

type PullTogether = Pick<ProjectPullRecord, "number" | "headCommit">;

export interface ProjectLanding {
  readonly branch: string;
  readonly commit: string;
  readonly number: number;
  readonly url: string;
  readonly since: string;
  readonly checks: ProjectPullChecks;
  readonly items: readonly PullCheck[];
}

interface RunningTogether {
  readonly members: readonly PullTogether[];
  readonly branch: string;
  readonly commit: string;
  readonly number: number;
  readonly since: string;
}

type RepositoryPlace = Pick<ProjectRepositoryRecord, "repository" | "defaultBranch">;

export interface ProjectGithubOptions {
  readonly ownerId: OwnerRuleScope["ownerId"];
  readonly agentId: OwnerRuleScope["agentId"];
  readonly store: ProjectGithubStorePort;
  readonly app: Pick<
    GithubApp,
    "createRepository" | "hookSecret" | "installUrl" | "repositoryToken" | "request"
  >;
  readonly publicOrigin: string;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly checksAppearWithinMs?: number;
  readonly lookAgainAfterMs?: number;
  readonly onFailure?: (code: string, error: unknown) => void;
}

const TOGETHER_PREFIX = "himawari-together-";
const TOGETHER_CHECKS_WITHIN_MS = 6 * 60 * 60_000;
const togetherRef = (projectId: string, commit: string) =>
  `project-together:${digest([projectId, commit], 32)}`;
const notTogetherRef = (projectId: string, members: readonly PullTogether[]) =>
  `project-not-together:${digest([projectId, members.map(({ number, headCommit }) => [number, headCommit])], 32)}`;
const targetRef = (projectId: string) => `project-target-branch:${digest(projectId, 32)}`;
const trunkOf = (projectId: string) => `himawari-project-${digest(projectId, 8)}`;
const landingPrefix = (projectId: string) => `himawari-land-${digest(projectId, 8)}-`;
const branchPath = (branch: string) =>
  `heads/${branch.split("/").map(encodeURIComponent).join("/")}`;
const noCommitYet = ({ status }: GithubAnswer) => [404, 409, 422].includes(status);
const brokenHere = ({ state, redBefore }: PullCheck) => state === "failed" && !redBefore;
const redBeforeRef = (projectId: string) => `project-red-before:${digest(projectId, 32)}`;
const greenSinceRef = (projectId: string, name: string) =>
  `project-green-since:${digest([projectId, name], 32)}`;

const withoutMerge = ({ merge: _merge, ...pull }: ProjectPullRecord) => pull;

export const lineBranchPrefix = (threadId: string) => `himawari/${digest(threadId, 8)}/`;

export function repositoryWanted(value: string): "none" | "new" | "existing" | undefined {
  if (value === "none") return "none";
  if (REPOSITORY.test(value)) return "existing";
  return NEW_NAME.test(value) ? "new" : undefined;
}

export class ProjectGithub {
  readonly #options: ProjectGithubOptions;
  readonly #hooked = new Map<string, Promise<void>>();
  readonly #onHeard = new Set<() => void>();
  #quietUntil = 0;

  constructor(options: ProjectGithubOptions) {
    this.#options = options;
  }

  get #scope() {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId };
  }

  async choose(wanted: string): Promise<RepositoryChoice | undefined> {
    const kind = repositoryWanted(wanted);
    if (kind === "none") return { kind };
    if (kind === "new") return { kind, name: wanted };
    if (kind === undefined) return undefined;
    const found = object(await this.#get(wanted, `/repos/${wanted}`));
    return {
      kind,
      repository: String(found["full_name"]),
      defaultBranch: String(found["default_branch"]),
    };
  }

  installUrl(): Promise<string> {
    return this.#options.app.installUrl();
  }

  create(name: string, description: string) {
    return this.#options.app.createRepository({ name, description });
  }

  async connect(
    projectId: string,
    home: { readonly repository: string; readonly defaultBranch: string },
    madeHere: boolean,
  ): Promise<ProjectRepositoryRecord> {
    const { repository, defaultBranch } = home;
    const own =
      !madeHere && (await this.#shared(repository).catch(() => true))
        ? await this.#ownTrunk(projectId, repository, defaultBranch)
        : undefined;
    const record = await this.#options.store.connect({
      ...this.#scope,
      projectId,
      repository,
      defaultBranch: own ?? defaultBranch,
      madeHere,
      now: this.#options.clock.now(),
    });
    await this.#hook(record.repository);
    if (!madeHere) await this.#rememberRed(record);
    return record;
  }

  async #shared(repository: string): Promise<boolean> {
    const about = object(await this.#get(repository, `/repos/${repository}`));
    if (Number(about["forks_count"] ?? 0) > 0 || Number(about["stargazers_count"] ?? 0) > 0)
      return true;
    const nothingYet = ({ status }: GithubAnswer) => status === 204;
    const people = list(
      await this.#get(repository, `/repos/${repository}/contributors?per_page=${PAGE}`, nothingYet),
    ).filter(({ type }) => type === "User");
    if (people.length > 1) return true;
    const released = list(
      await this.#get(
        repository,
        `/repos/${repository}/deployments?per_page=1`,
        ({ status }) => status === 403 || status === 404,
      ),
    );
    return released.length > 0;
  }

  async #ownTrunk(
    projectId: string,
    repository: string,
    defaultBranch: string,
  ): Promise<string | undefined> {
    const sha = await this.#headOf(repository, defaultBranch);
    if (sha === undefined) return undefined;
    const trunk = trunkOf(projectId);
    const { status } = await this.#write(repository, "POST", "/git/refs", {
      ref: `refs/heads/${trunk}`,
      sha,
    });
    if (status !== 201 && status !== 422) throw new GithubAppError("GITHUB_REFUSED", status);
    await this.#keep(targetRef(projectId), defaultBranch);
    return trunk;
  }

  async target({ projectId, defaultBranch }: ProjectRepositoryRecord): Promise<string | undefined> {
    if (defaultBranch !== trunkOf(projectId)) return undefined;
    return (await this.#kept(targetRef(projectId))) as string | undefined;
  }

  async bringTargetIn(home: ProjectRepositoryRecord): Promise<"clashes" | "together"> {
    const target = await this.target(home);
    if (target === undefined) return "together";
    const { status } = await this.#write(home.repository, "POST", "/merges", {
      base: home.defaultBranch,
      head: target,
    });
    if (status === 409) return "clashes";
    if (status !== 201 && status !== 204) throw new GithubAppError("GITHUB_REFUSED", status);
    return "together";
  }

  async landing(
    home: ProjectRepositoryRecord,
    title: string,
    wanted?: string,
  ): Promise<ProjectLanding | undefined> {
    const { projectId, repository } = home;
    const target = await this.target(home);
    const commit = wanted ?? (await this.#mainNow(home)).commit;
    if (target === undefined || commit === undefined) return undefined;
    const branch = `${landingPrefix(projectId)}${commit.slice(0, 12)}`;
    if (await this.#landed(repository, target, commit, branch)) return undefined;
    const open = await this.#landingNow(home);
    if (open?.commit === commit) return open;
    if (open) await this.#dropTogether(home, open.branch, open.number);
    await this.#dropBranch(repository, branch);
    await this.#must(repository, "POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: commit });
    await this.#must(repository, "POST", "/pulls", {
      title,
      head: branch,
      base: target,
      body: `项目总分支 ${home.defaultBranch} 上验过的一版，用户点头以后合进 ${target}。`,
    });
    return this.#landingNow(home);
  }

  async #landed(
    repository: string,
    target: string,
    commit: string,
    branch: string,
  ): Promise<boolean> {
    const compared = object(
      await this.#get(
        repository,
        `/repos/${repository}/compare/${encodeURIComponent(target)}...${commit}?per_page=1`,
      ),
    );
    if (list(compared["files"]).length === 0) return true;
    const [owner] = repository.split("/") as [string];
    const pulls = list(
      await this.#get(
        repository,
        `/repos/${repository}/pulls?state=closed&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=${PAGE}`,
      ),
    );
    return pulls.some(
      ({ head, merged_at }) => object(head)["ref"] === branch && typeof merged_at === "string",
    );
  }

  async #landingNow(home: ProjectRepositoryRecord): Promise<ProjectLanding | undefined> {
    const { projectId, repository } = home;
    const open = list(
      await this.#get(repository, `/repos/${repository}/pulls?state=open&per_page=${PAGE}`),
    ).find(({ head }) => String(object(head)["ref"]).startsWith(landingPrefix(projectId)));
    if (!open) return undefined;
    const { ref, sha } = object(open["head"]);
    const commit = String(sha);
    return {
      branch: String(ref),
      commit,
      number: Number(open["number"]),
      url: String(open["html_url"]),
      since: new Date(Date.parse(String(open["created_at"]))).toISOString(),
      ...(await this.#checks({ ...home, defaultBranch: String(ref) }, commit)),
    };
  }

  async askedToLand(home: ProjectRepositoryRecord): Promise<ProjectLanding | undefined> {
    return (await this.target(home)) === undefined ? undefined : this.#landingNow(home);
  }

  async land(home: ProjectRepositoryRecord, landing: ProjectLanding): Promise<PullMergeAttempt> {
    const landed = await this.#mergeNow(home.repository, landing.number, landing.commit);
    if (landed.kind === "merged") await this.#dropBranch(home.repository, landing.branch);
    return landed;
  }

  async #rememberRed(home: ProjectRepositoryRecord): Promise<void> {
    const ref = redBeforeRef(home.projectId);
    try {
      if (await this.#kept(ref)) return;
      const { items } = await this.#mainNow(home);
      await this.#keep(
        ref,
        items.filter(({ state }) => state === "failed").map(({ name }) => name),
      );
    } catch (error) {
      this.#options.onFailure?.("PROJECT_GITHUB_RED_BEFORE_FAILED", error);
    }
  }

  async redBefore({ projectId }: ProjectRepositoryRecord): Promise<readonly string[]> {
    const names = ((await this.#kept(redBeforeRef(projectId))) ?? []) as readonly string[];
    const still = await Promise.all(
      names.map(async (name) => !(await this.#kept(greenSinceRef(projectId, name)))),
    );
    return names.filter((_name, index) => still[index]);
  }

  async files({ repository, defaultBranch }: RepositoryPlace): Promise<number> {
    const { tree, truncated } = object(
      await this.#get(
        repository,
        `/repos/${repository}/git/trees/${encodeURIComponent(defaultBranch)}?recursive=1`,
        noCommitYet,
      ),
    );
    return truncated === true
      ? Number.POSITIVE_INFINITY
      : list(tree).filter(({ type }) => type === "blob").length;
  }

  home(projectId: string): Promise<ProjectRepositoryRecord | undefined> {
    return this.#options.store.repository({ ...this.#scope, projectId });
  }

  async access(
    projectId: string,
    threadId: string,
  ): Promise<(GithubLine & { readonly token: string }) | undefined> {
    const home = await this.home(projectId);
    if (!home) return undefined;
    const { token } = await this.#options.app.repositoryToken(home.repository, LINE_PERMISSIONS);
    return { repository: home.repository, branchPrefix: lineBranchPrefix(threadId), token };
  }

  async heard(repository: string): Promise<boolean> {
    if (!REPOSITORY.test(repository)) return false;
    const { projects } = await this.#options.store.notify({
      ...this.#scope,
      repository,
      now: this.#options.clock.now(),
    });
    if (projects > 0) for (const listener of this.#onHeard) listener();
    return projects > 0;
  }

  onHeard(listener: () => void): void {
    this.#onHeard.add(listener);
  }

  async receive(input: {
    readonly signature: string | undefined;
    readonly body: Uint8Array;
  }): Promise<boolean> {
    let repository: string;
    try {
      const sent = object(JSON.parse(new TextDecoder().decode(input.body)));
      repository = String(object(sent["repository"])["full_name"]);
    } catch {
      return false;
    }
    if (!REPOSITORY.test(repository)) return false;
    const secret = new TextEncoder().encode(this.#options.app.hookSecret(repository));
    if (!githubSignatureMatches(secret, input.body, input.signature)) return false;
    await this.heard(repository);
    return true;
  }

  due(): Promise<readonly ProjectPullRecord[]> {
    const before = (ms: number) =>
      new Date(Date.parse(this.#options.clock.now()) - ms).toISOString();
    return this.#options.store.listDue({
      ...this.#scope,
      lookedBefore: before(this.#options.lookAgainAfterMs ?? LOOK_AGAIN_AFTER_MS),
      waitingLookedBefore: before(this.#options.checksAppearWithinMs ?? CHECKS_APPEAR_WITHIN_MS),
    });
  }

  async latest({ projectId, threadId }: ProjectGithubLine): Promise<ProjectPullRecord | undefined> {
    const pulls = await this.#options.store.pulls({ ...this.#scope, projectId });
    return pulls.filter((pull) => pull.threadId === threadId).at(-1);
  }

  async note(record: ProjectPullRecord): Promise<PullNote> {
    const empty = {
      url: "",
      title: "",
      items: [],
      tries: {},
      onComputer: false,
      branch: "",
      fixes: [],
      conflict: null,
    };
    if (record.noteRef === null) return empty;
    return ((await this.#kept(record.noteRef)) as PullNote | undefined) ?? empty;
  }

  async #kept(ref: string): Promise<unknown> {
    const payload = await this.#options.payloads.get(ref as never);
    return payload
      ? JSON.parse(
          new TextDecoder().decode(
            await this.#options.protector.unprotect({ ...this.#scope, payload }),
          ),
        )
      : undefined;
  }

  async page(
    projectId: string,
    threadId: string | undefined,
  ): Promise<ProjectGithubPage | undefined> {
    const home = await this.home(projectId);
    if (!home) return undefined;
    const pull = threadId === undefined ? undefined : await this.latest({ projectId, threadId });
    const note = pull && (await this.note(pull));
    return {
      repository: home.repository,
      url: `https://github.com/${home.repository}`,
      madeHere: home.madeHere,
      autoMerge: home.autoMerge,
      pull:
        pull && note
          ? {
              number: pull.number,
              title: note.title,
              url: note.url,
              state: pull.state,
              checks: pull.checks,
              items: note.items,
              lookedAt: pull.lookedAt,
              mergeCommit:
                pull.state === "open" && pull.merge?.state === "asked" ? pull.headCommit : null,
            }
          : null,
    };
  }

  async main(projectId: string): Promise<ProjectGithubMain | undefined> {
    const home = await this.home(projectId);
    if (!home) return undefined;
    const { checks, items } = await this.mainChecks(home);
    const merged = (await this.pulls(projectId))
      .flatMap((pull) => (pull.merge?.mergedAt ? [{ pull, ...pull.merge }] : []))
      .sort((one, other) => String(other.mergedAt).localeCompare(String(one.mergedAt)))
      .slice(0, MERGED_SHOWN);
    return {
      repository: home.repository,
      url: `https://github.com/${home.repository}`,
      checks,
      items,
      merged: await Promise.all(
        merged.map(async ({ pull, version, mergedAt }) => {
          const { title, url } = await this.note(pull);
          return { number: pull.number, title, url, version, mergedAt: String(mergedAt) };
        }),
      ),
    };
  }

  async look(line: ProjectGithubLine): Promise<PullLook | undefined> {
    const home = await this.home(line.projectId);
    if (!home) return undefined;
    await this.#hook(home.repository);
    const known = await this.latest(line);
    const pull = await this.#pull(home.repository, line.threadId, known);
    if (!pull) return undefined;
    const number = Number(pull["number"]);
    const before = known?.number === number ? known : undefined;
    const headCommit = String(object(pull["head"])["sha"]);
    const open = pull["state"] === "open";
    if (open && object(pull["base"])["ref"] !== home.defaultBranch)
      await this.#must(home.repository, "PATCH", `/pulls/${number}`, { base: home.defaultBranch });
    const mergeable = typeof pull["mergeable"] === "boolean" ? pull["mergeable"] : null;
    const lookedAt = this.#options.clock.now();
    const { checks, items } = await this.#checks(home, headCommit);
    const heardUntil = before?.heardUntil ?? time(pull["created_at"]);
    const comments = open ? await this.#comments(home.repository, number, heardUntil) : [];
    const note = before ? await this.note(before) : undefined;
    const pushedAt = before?.headCommit === headCommit ? before.waitingSince : null;
    const waited = pushedAt === null ? 0 : Date.parse(lookedAt) - Date.parse(pushedAt);
    return {
      record: {
        threadId: line.threadId,
        number,
        state: pull["merged_at"] ? "merged" : open ? "open" : "closed",
        headCommit,
        checks,
        noteRef: before?.noteRef ?? null,
        heardUntil: comments.map(({ at }) => at).reduce((a, b) => (a > b ? a : b), heardUntil),
        waitingRunId: before?.waitingRunId ?? null,
        waitingSince: pushedAt,
        notifiedAt: before?.notifiedAt ?? null,
        lookedAt,
        merge: before?.merge ?? null,
      },
      branch: String(object(pull["head"])["ref"]),
      nodeId: String(pull["node_id"]),
      mergedCommit: pull["merged_at"] ? String(pull["merge_commit_sha"]) : null,
      mergedByPerson: pull["merged_at"] ? object(pull["merged_by"])["type"] === "User" : false,
      mergeable,
      url: String(pull["html_url"]),
      title: String(pull["title"]),
      items,
      failing: items.filter(brokenHere),
      notStarted: items.filter(({ state }) => state === "not_started"),
      tries: note?.tries ?? {},
      onComputer: note?.onComputer ?? false,
      fixes: note?.fixes ?? [],
      conflict: note?.conflict ?? null,
      comments,
      waitedMs: waited,
      settled:
        checks === "none"
          ? waited >= (this.#options.checksAppearWithinMs ?? CHECKS_APPEAR_WITHIN_MS)
          : checks !== "running" && (mergeable !== null || !open),
    };
  }

  async save(
    look: PullLook,
    change: {
      readonly waitingRunId: string | null;
      readonly tries?: Readonly<Record<string, number>>;
      readonly onComputer?: boolean;
      readonly fixes?: readonly PullFix[];
      readonly conflict?: PullConflict | null;
    },
  ): Promise<void> {
    const kept: PullNote = {
      url: look.url,
      title: look.title,
      items: look.items,
      tries: change.tries ?? look.tries,
      onComputer: change.onComputer ?? look.onComputer,
      branch: look.branch,
      fixes: (change.fixes ?? look.fixes).map((fix) =>
        look.record.checks === "passed" ? { ...fix, fixed: true } : fix,
      ),
      conflict: change.conflict === undefined ? look.conflict : change.conflict,
    };
    const noteRef = await this.#keepNote(look.record, kept);
    const { waitingRunId } = change;
    const { merge, ...record } = look.record;
    const waits = waitingRunId !== null || merge?.state === "queued";
    await this.#options.store.savePull({
      ...this.#scope,
      ...record,
      noteRef,
      waitingRunId,
      waitingSince: waits ? (record.waitingSince ?? this.#options.clock.now()) : null,
    });
  }

  async noteConflict(pull: ProjectPullRecord, conflict: PullConflict): Promise<void> {
    const noteRef = await this.#keepNote(pull, { ...(await this.note(pull)), conflict });
    await this.#options.store.savePull({
      ...this.#scope,
      ...withoutMerge(pull),
      noteRef,
      notifiedAt: null,
    });
  }

  async #keepNote({ threadId, number }: ProjectPullRecord, note: PullNote): Promise<string> {
    const ref = `project-pull-looked:${digest([threadId, number, note], 32)}`;
    await this.#keep(ref, note);
    return ref;
  }

  async #keep(ref: string, value: unknown): Promise<void> {
    if (await this.#options.payloads.get(ref as never)) return;
    await this.#options.payloads.put(
      await this.#options.protector.protect({
        ...this.#scope,
        ref,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(JSON.stringify(value)),
        createdAt: this.#options.clock.now(),
      }),
    );
  }

  async stopWaiting(line: ProjectGithubLine): Promise<void> {
    const pull = await this.latest(line);
    if (pull?.waitingRunId)
      await this.#options.store.savePull({
        ...this.#scope,
        ...withoutMerge(pull),
        notifiedAt: null,
        waitingRunId: null,
        waitingSince: null,
      });
  }

  async mainChecks(home: ProjectRepositoryRecord): Promise<{
    readonly commit: string;
    readonly checks: ProjectPullChecks;
    readonly items: readonly PullCheck[];
    readonly failing: readonly PullCheck[];
  }> {
    const { commit, checks, items } = await this.#mainNow(home);
    if (commit === undefined) throw new GithubAppError("GITHUB_REFUSED", 404);
    for (const name of await this.redBefore(home))
      if (items.some((item) => item.name === name && item.state === "passed"))
        await this.#keep(greenSinceRef(home.projectId, name), commit);
    return { commit, checks, items, failing: items.filter(brokenHere) };
  }

  async #mainNow(home: ProjectRepositoryRecord): Promise<{
    readonly commit: string | undefined;
    readonly checks: ProjectPullChecks;
    readonly items: readonly PullCheck[];
  }> {
    const { repository, defaultBranch } = home;
    const commit = await this.#headOf(repository, defaultBranch);
    if (commit === undefined) return { commit, checks: "none", items: [] };
    return { commit, ...(await this.#checks(home, commit)) };
  }

  async #headOf(repository: string, branch: string): Promise<string | undefined> {
    const found = object(
      await this.#get(
        repository,
        `/repos/${repository}/git/ref/${branchPath(branch)}`,
        noCommitYet,
      ),
    );
    const { sha } = object(found["object"]) as { readonly sha?: unknown };
    return typeof sha === "string" ? sha : undefined;
  }

  async behind(home: ProjectRepositoryRecord, headCommit: string): Promise<boolean> {
    const compared = object(
      await this.#get(
        home.repository,
        `/repos/${home.repository}/compare/${encodeURIComponent(home.defaultBranch)}...${headCommit}?per_page=1`,
      ),
    );
    return Number(compared["behind_by"]) > 0;
  }

  async newOnMain(
    home: ProjectRepositoryRecord,
    headCommit: string,
  ): Promise<readonly { readonly commit: string; readonly title: string }[]> {
    const compared = object(
      await this.#get(
        home.repository,
        `/repos/${home.repository}/compare/${headCommit}...${encodeURIComponent(home.defaultBranch)}?per_page=${PAGE}`,
      ),
    );
    return list(compared["commits"]).map(({ sha, commit }) => ({
      commit: String(sha),
      title: String(object(commit)["message"]).split("\n")[0] as string,
    }));
  }

  async changesChecks(home: ProjectRepositoryRecord, number: number): Promise<boolean> {
    for (let page = 1; page <= PAGES; page += 1) {
      const files = list(
        await this.#get(
          home.repository,
          `/repos/${home.repository}/pulls/${number}/files?per_page=${PAGE}&page=${page}`,
        ),
      );
      if (
        files.some(({ filename, previous_filename }) =>
          [filename, previous_filename].some((name) => String(name).startsWith(CHECKS_FOLDER)),
        )
      )
        return true;
      if (files.length < PAGE) return false;
    }
    return true;
  }

  async bringUpToDate(
    { repository }: ProjectRepositoryRecord,
    number: number,
    headCommit: string,
  ): Promise<boolean> {
    const { status } = await this.#write(repository, "PUT", `/pulls/${number}/update-branch`, {
      expected_head_sha: headCommit,
    });
    return status === 202;
  }

  async onlyBroughtUpToDate(
    { repository }: ProjectRepositoryRecord,
    from: string,
    headCommit: string,
  ): Promise<boolean> {
    const found = object(
      await this.#get(repository, `/repos/${repository}/commits/${headCommit}?per_page=1`),
    );
    const parents = list(found["parents"]);
    return (
      parents.length === 2 &&
      parents[0]?.["sha"] === from &&
      object(found["committer"])["login"] === GITHUB_ITSELF &&
      object(object(found["commit"])["verification"])["verified"] === true
    );
  }

  async hasMergeQueue({ repository, defaultBranch }: ProjectRepositoryRecord): Promise<boolean> {
    const rules = list(
      await this.#get(
        repository,
        `/repos/${repository}/rules/branches/${encodeURIComponent(defaultBranch)}?per_page=${PAGE}`,
        notOnThisPlan,
      ),
    );
    return rules.some(({ type }) => type === "merge_queue");
  }

  async enqueue(home: ProjectRepositoryRecord, look: PullLook): Promise<PullMergeAttempt> {
    const ask = async (query: string, variables: object) =>
      object((await this.#request(home.repository, "POST", "/graphql", { query, variables })).body);
    const pull = object(object((await ask(IN_QUEUE, { pull: look.nodeId }))["data"])["node"]);
    if (pull["isInMergeQueue"] === true) return { kind: "queued" };
    const answer = await ask(ENQUEUE, { pull: look.nodeId, head: look.record.headCommit });
    const [problem] = list(answer["errors"]);
    return problem ? { kind: "refused", why: String(problem["message"]) } : { kind: "queued" };
  }

  async merge(
    { repository }: ProjectRepositoryRecord,
    { record }: Pick<PullLook, "record">,
  ): Promise<PullMergeAttempt> {
    return this.#mergeNow(repository, record.number, record.headCommit);
  }

  async #mergeNow(
    repository: string,
    number: number,
    headCommit: string,
  ): Promise<PullMergeAttempt> {
    const found = object(await this.#get(repository, `/repos/${repository}`));
    const method = MERGE_METHODS.find(({ allowed }) => found[allowed] !== false)?.method;
    const answer = await this.#write(repository, "PUT", `/pulls/${number}/merge`, {
      sha: headCommit,
      merge_method: method ?? "merge",
    });
    if (answer.status === 200) return { kind: "merged" };
    if (answer.status === 409) return { kind: "moved" };
    return { kind: "refused", why: String(object(answer.body)["message"]) };
  }

  async contained(home: ProjectRepositoryRecord, headCommit: string): Promise<boolean> {
    const compared = object(
      await this.#get(
        home.repository,
        `/repos/${home.repository}/compare/${encodeURIComponent(home.defaultBranch)}...${headCommit}?per_page=1`,
      ),
    );
    return Number(compared["ahead_by"]) === 0;
  }

  async mergeTogether(
    home: ProjectRepositoryRecord,
    waiting: readonly PullTogether[],
  ): Promise<"waiting" | "merged" | "separately"> {
    const { projectId, repository } = home;
    if (object(await this.#get(repository, `/repos/${repository}`))["allow_merge_commit"] === false)
      return "separately";
    for (const running of await this.#together(home)) {
      const { members, branch, commit, number, since } = running;
      const drop = () => this.#dropTogether(home, branch, number);
      const same = members.every((member) =>
        waiting.some((one) => one.number === member.number && one.headCommit === member.headCommit),
      );
      if (!same || (await this.behind(home, commit))) {
        await drop();
        continue;
      }
      const { checks } = await this.#checks(home, commit);
      if (checks === "passed") {
        const answer = await this.#write(repository, "PUT", `/pulls/${number}/merge`, {
          sha: commit,
          merge_method: "merge",
        });
        if (answer.status === 200) {
          await this.#dropBranch(repository, branch);
          return "merged";
        }
        if (answer.status === 409) return "waiting";
      } else if (
        (checks === "running" || checks === "none") &&
        Date.parse(this.#options.clock.now()) - Date.parse(since) < TOGETHER_CHECKS_WITHIN_MS
      )
        return "waiting";
      await this.#keep(notTogetherRef(projectId, members), checks);
      await drop();
    }
    for (;;) {
      const members = await this.#nextTogether(projectId, waiting);
      if (members.length < 2) return "separately";
      if (await this.#startTogether(home, members)) return "waiting";
      await this.#keep(notTogetherRef(projectId, members), "conflict");
    }
  }

  async #together(home: ProjectRepositoryRecord): Promise<readonly RunningTogether[]> {
    const { projectId, repository } = home;
    const open = list(
      await this.#get(repository, `/repos/${repository}/pulls?state=open&per_page=${PAGE}`),
    );
    const found = await Promise.all(
      open.map(async (pull) => {
        const { ref, sha } = object(pull["head"]);
        if (!String(ref).startsWith(TOGETHER_PREFIX)) return [];
        const members = await this.#kept(togetherRef(projectId, String(sha)));
        return members
          ? [
              {
                members: members as readonly PullTogether[],
                branch: String(ref),
                commit: String(sha),
                number: Number(pull["number"]),
                since: time(pull["created_at"]),
              },
            ]
          : [];
      }),
    );
    return found.flat();
  }

  async #nextTogether(
    projectId: string,
    waiting: readonly PullTogether[],
  ): Promise<readonly PullTogether[]> {
    for (let size = 2; size <= waiting.length; size += 1)
      if (await this.#kept(notTogetherRef(projectId, waiting.slice(0, size))))
        return waiting.slice(0, Math.floor(size / 2));
    return waiting;
  }

  async #startTogether(
    home: ProjectRepositoryRecord,
    members: readonly PullTogether[],
  ): Promise<boolean> {
    const { projectId, repository, defaultBranch } = home;
    const { commit: main } = await this.#mainNow(home);
    const branch = `${TOGETHER_PREFIX}${digest([projectId, main, members], 16)}`;
    await this.#dropBranch(repository, branch);
    await this.#must(repository, "POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: main });
    let commit = "";
    for (const { number, headCommit } of members) {
      const merged = await this.#write(repository, "POST", "/merges", {
        base: branch,
        head: headCommit,
        commit_message: `Merge #${number}`,
      });
      if (merged.status !== 201) {
        await this.#dropBranch(repository, branch);
        if (merged.status === 409) return false;
        throw new GithubAppError("GITHUB_REFUSED", merged.status);
      }
      commit = String(object(merged.body)["sha"]);
    }
    await this.#keep(togetherRef(projectId, commit), members);
    const numbers = members.map(({ number }) => `#${number}`).join("、");
    await this.#must(repository, "POST", "/pulls", {
      title: `几件一起测：${numbers}`,
      head: branch,
      base: defaultBranch,
      body: `把 ${numbers} 合在一起只测一次，过了一起合进 ${defaultBranch}；没过会自动拆开再测。`,
    });
    return true;
  }

  async #dropTogether(
    { repository }: ProjectRepositoryRecord,
    branch: string,
    number: number,
  ): Promise<void> {
    await this.#must(repository, "PATCH", `/pulls/${number}`, { state: "closed" });
    await this.#dropBranch(repository, branch);
  }

  async #dropBranch(repository: string, branch: string): Promise<void> {
    await this.#write(repository, "DELETE", `/git/refs/${branchPath(branch)}`);
  }

  async #must(repository: string, method: string, path: string, body: object): Promise<void> {
    const { status } = await this.#write(repository, method, path, body);
    if (status >= 300) throw new GithubAppError("GITHUB_REFUSED", status);
  }

  async tidy(
    { repository }: ProjectRepositoryRecord,
    look: PullLook,
    version: number | null,
  ): Promise<void> {
    if (version !== null && look.mergedCommit !== null)
      await this.#write(repository, "POST", "/git/refs", {
        ref: `refs/tags/himawari-${version}`,
        sha: look.mergedCommit,
      });
    await this.#dropBranch(repository, look.branch);
  }

  async setMerge(
    { threadId, number }: Pick<ProjectPullRecord, "number" | "threadId">,
    merge: ProjectMergeRecord,
  ): Promise<void> {
    await this.#options.store.saveMerge({ ...this.#scope, threadId, number, ...merge });
  }

  async dropMerge({
    threadId,
    number,
  }: Pick<ProjectPullRecord, "number" | "threadId">): Promise<void> {
    await this.#options.store.dropMerge({ ...this.#scope, threadId, number });
  }

  setAutoMerge(projectId: string, on: boolean): Promise<void> {
    return this.#options.store.setAutoMerge({ ...this.#scope, projectId, on });
  }

  pulls(projectId: string): Promise<readonly ProjectPullRecord[]> {
    return this.#options.store.pulls({ ...this.#scope, projectId });
  }

  planLine(line: ProjectPlannedLine): Promise<void> {
    return this.#options.store.planLine({ ...this.#scope, ...line });
  }

  plannedLines(): Promise<readonly ProjectPlannedLine[]> {
    return this.#options.store.plannedLines(this.#scope);
  }

  dropPlannedLine(id: string): Promise<void> {
    return this.#options.store.dropPlannedLine({ ...this.#scope, id });
  }

  async #pull(
    repository: string,
    threadId: string,
    known: ProjectPullRecord | undefined,
  ): Promise<Json | undefined> {
    const own = `refs/heads/${lineBranchPrefix(threadId)}`;
    const recent = list(
      await this.#get(
        repository,
        `/repos/${repository}/pulls?state=all&sort=created&direction=desc&per_page=${PAGE}`,
      ),
    ).filter(({ head, number }) => {
      const { ref, repo } = object(head);
      return (
        `refs/heads/${String(ref)}`.startsWith(own) &&
        String(object(repo)["full_name"]).toLowerCase() === repository.toLowerCase() &&
        Number(number) >= (known?.number ?? 0)
      );
    });
    const number = recent[0]?.["number"] ?? known?.number;
    return number === undefined
      ? undefined
      : object(await this.#get(repository, `/repos/${repository}/pulls/${number}`));
  }

  async #checks(
    home: ProjectRepositoryRecord,
    commit: string,
  ): Promise<{ readonly checks: ProjectPullChecks; readonly items: readonly PullCheck[] }> {
    const { repository } = home;
    const redBefore = await this.redBefore(home);
    const runs: Json[] = [];
    for (let page = 1; page <= PAGES; page += 1) {
      const answer = object(
        await this.#get(
          repository,
          `/repos/${repository}/commits/${commit}/check-runs?per_page=${PAGE}&page=${page}`,
        ),
      );
      const found = list(answer["check_runs"]);
      runs.push(...found);
      if (found.length < PAGE) break;
    }
    const statuses = list(
      object(
        await this.#get(
          repository,
          `/repos/${repository}/commits/${commit}/status?per_page=${PAGE}`,
        ),
      )["statuses"],
    );
    const found: readonly PullCheck[] = [
      ...(await Promise.all(
        runs.map(async (run) => ({
          name: String(run["name"]),
          url: String(run["html_url"] ?? ""),
          state: runState(run["status"], run["conclusion"]),
          ...(await this.#neverStarted(repository, run)),
        })),
      )),
      ...statuses.map(({ context, target_url, state }) => ({
        name: String(context),
        url: String(target_url ?? ""),
        state: statusState(state),
      })),
    ];
    const items = found.map((item) =>
      item.state === "failed" && redBefore.includes(item.name)
        ? { ...item, redBefore: true as const }
        : item,
    );
    const has = (state: PullCheckState) => items.some((item) => item.state === state);
    if (has("running")) return { checks: "running", items };
    if (items.some(brokenHere)) return { checks: "failed", items };
    if (has("not_started")) return { checks: "not_started", items };
    return { checks: items.length === 0 ? "none" : "passed", items };
  }

  async #neverStarted(
    repository: string,
    run: Json,
  ): Promise<Pick<PullCheck, "state" | "why"> | undefined> {
    if (run["conclusion"] !== "failure" || object(run["app"])["slug"] !== "github-actions")
      return undefined;
    const job = object(
      await this.#get(repository, `/repos/${repository}/actions/jobs/${run["id"]}`),
    );
    if (job["runner_id"] || list(job["steps"]).length > 0) return undefined;
    const said = list(
      await this.#get(repository, `/repos/${repository}/check-runs/${run["id"]}/annotations`),
    );
    return { state: "not_started", why: said.map(({ message }) => String(message)).join(" ") };
  }

  async #comments(
    repository: string,
    number: number,
    heardUntil: string,
  ): Promise<readonly PullComment[]> {
    const since = `since=${encodeURIComponent(heardUntil)}&per_page=${PAGE}`;
    const [talk, lines, reviews] = await Promise.all([
      this.#get(repository, `/repos/${repository}/issues/${number}/comments?${since}`),
      this.#get(repository, `/repos/${repository}/pulls/${number}/comments?${since}`),
      this.#get(repository, `/repos/${repository}/pulls/${number}/reviews?per_page=${PAGE}`),
    ]);
    return [...list(talk), ...list(lines), ...list(reviews)]
      .filter(
        ({ author_association, user, body }) =>
          MEMBERS.has(String(author_association)) &&
          object(user)["type"] === "User" &&
          typeof body === "string" &&
          body.trim() !== "",
      )
      .map((said) => ({
        author: String(object(said["user"])["login"]),
        text: String(said["body"]),
        url: String(said["html_url"]),
        at: time(said["submitted_at"] ?? said["created_at"]),
        place:
          typeof said["path"] === "string"
            ? `${said["path"]}${said["line"] ? `:${said["line"]}` : ""}`
            : null,
      }))
      .filter(({ at }) => at > heardUntil)
      .sort((one, other) => one.at.localeCompare(other.at));
  }

  async #get(
    repository: string,
    path: string,
    hasNothing: (answer: GithubAnswer) => boolean = () => false,
  ): Promise<unknown> {
    const now = Date.parse(this.#options.clock.now());
    if (now < this.#quietUntil) throw new GithubAppError("GITHUB_UNREACHABLE");
    try {
      const answer = await this.#request(repository, "GET", path);
      if (hasNothing(answer)) return undefined;
      if (answer.status !== 200) throw new GithubAppError("GITHUB_REFUSED", answer.status);
      return answer.body;
    } catch (error) {
      if (!(error instanceof GithubAppError) || error.status !== 404)
        this.#quietUntil = now + QUIET_AFTER_FAILURE_MS;
      throw error;
    }
  }

  #write(repository: string, method: string, path: string, body?: object): Promise<GithubAnswer> {
    return this.#request(repository, method, `/repos/${repository}${path}`, body);
  }

  async #request(
    repository: string,
    method: string,
    path: string,
    body?: object,
  ): Promise<GithubAnswer> {
    const { token } = await this.#options.app.repositoryToken(
      repository,
      method === "GET" ? LOOK_PERMISSIONS : MERGE_PERMISSIONS,
    );
    return this.#options.app.request(token, method, path, body);
  }

  #hook(repository: string): Promise<void> {
    const key = repository.toLowerCase();
    const kept = this.#hooked.get(key);
    if (kept) return kept;
    const done = this.#ensureHook(repository).catch((error: unknown) => {
      this.#hooked.delete(key);
      this.#options.onFailure?.("PROJECT_GITHUB_HOOK_FAILED", error);
    });
    this.#hooked.set(key, done);
    return done;
  }

  async #ensureHook(repository: string): Promise<void> {
    const { app, publicOrigin } = this.#options;
    const { token } = await app.repositoryToken(repository, HOOK_PERMISSIONS);
    const hooks = `/repos/${repository}/hooks`;
    const url = hookUrlOf(publicOrigin);
    const listed = await app.request(token, "GET", `${hooks}?per_page=${PAGE}`);
    if (listed.status !== 200) throw new GithubAppError("GITHUB_REFUSED", listed.status);
    const ours = list(listed.body).find(({ config }) => object(config)["url"] === url);
    const body = {
      active: true,
      events: HOOK_EVENTS,
      config: { url, content_type: "json", insecure_ssl: "0", secret: app.hookSecret(repository) },
    };
    const saved = ours
      ? await app.request(token, "PATCH", `${hooks}/${ours["id"]}`, body)
      : await app.request(token, "POST", hooks, { ...body, name: "web" });
    if (saved.status !== (ours ? 200 : 201))
      throw new GithubAppError("GITHUB_REFUSED", saved.status);
  }
}

export async function productionProjectGithub(
  options: Omit<ProjectGithubOptions, "ownerId" | "agentId" | "publicOrigin" | "app"> & {
    readonly configuration: ProductConfiguration;
  },
): Promise<ProjectGithub | undefined> {
  const { configuration, ...rest } = options;
  const app = await projectGithubApp(configuration);
  if (!app) return undefined;
  return new ProjectGithub({
    ...rest,
    ownerId: configuration.ownerId as ProjectGithubOptions["ownerId"],
    agentId: configuration.agentId as ProjectGithubOptions["agentId"],
    publicOrigin: configuration.publicOrigin,
    app,
  });
}

export async function uninstallProjectGithub(
  configuration: ProductConfiguration,
  fetch?: typeof globalThis.fetch,
): Promise<void> {
  const app = await projectGithubApp(configuration, fetch);
  await app?.uninstall(hookUrlOf(configuration.publicOrigin));
}

async function projectGithubApp(
  configuration: ProductConfiguration,
  fetch?: typeof globalThis.fetch,
): Promise<GithubApp | undefined> {
  const settings = configuration.runPolicy?.projectsGithub;
  const secret = configuration.secretReferences.find(
    ({ ref, purpose }) => ref === settings?.secretRef && purpose === PROJECTS_GITHUB_SECRET_PURPOSE,
  );
  if (!settings || !secret) return undefined;
  return new GithubApp({
    appId: settings.appId,
    privateKey: await readRestrictedPrivateKeyPem(
      path.join(configuration.stateRoot, "secrets"),
      secret.ref,
      secret.version,
    ),
    requestTimeoutMs: settings.requestTimeoutSeconds * 1_000,
    ...(fetch ? { fetch } : {}),
  });
}

export const githubAccessOf =
  (github: Pick<ProjectGithub, "access">): GithubAccessOf =>
  async ({ project, line }) =>
    (await github.access(project, line)) ?? null;
