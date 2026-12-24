import { createHash } from "node:crypto";
import path from "node:path";
import type {
  ClockPort,
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadStorePort,
  ProductConfiguration,
  ProjectGithubStorePort,
  ProjectPullChecks,
  ProjectPullRecord,
  ProjectPullState,
  ProjectRepositoryRecord,
} from "@himawari-agent/application";
import {
  GITHUB_EVENTS_PATH,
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
const HOOK_PERMISSIONS: GithubPermissions = Object.freeze({
  metadata: "read",
  repository_hooks: "write",
});
const HOOK_EVENTS = Object.freeze([
  "check_suite",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "status",
]);

const PAGE = 100;
const PAGES = 10;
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
}

export interface ProjectGithubPage {
  readonly repository: string;
  readonly url: string;
  readonly madeHere: boolean;
  readonly pull: {
    readonly number: number;
    readonly title: string;
    readonly url: string;
    readonly state: ProjectPullState;
    readonly checks: ProjectPullChecks;
    readonly items: readonly PullCheck[];
    readonly lookedAt: string;
  } | null;
}

export interface PullComment {
  readonly author: string;
  readonly text: string;
  readonly url: string;
  readonly at: string;
  readonly place: string | null;
}

interface PullNote {
  readonly url: string;
  readonly title: string;
  readonly items: readonly PullCheck[];
  readonly tries: Readonly<Record<string, number>>;
  readonly onComputer: boolean;
}

export interface PullLook extends PullNote {
  readonly record: ProjectPullRecord;
  readonly failing: readonly PullCheck[];
  readonly notStarted: readonly PullCheck[];
  readonly comments: readonly PullComment[];
  readonly settled: boolean;
  readonly waitedMs: number;
}

export type RepositoryChoice =
  | { readonly kind: "none" }
  | { readonly kind: "new"; readonly name: string }
  | { readonly kind: "existing"; readonly repository: string; readonly defaultBranch: string };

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

export const lineBranchPrefix = (threadId: string) => `himawari/${digest(threadId, 8)}/`;

export function repositoryWanted(value: string): "none" | "new" | "existing" | undefined {
  if (value === "none") return "none";
  if (REPOSITORY.test(value)) return "existing";
  return NEW_NAME.test(value) ? "new" : undefined;
}

export class ProjectGithub {
  readonly #options: ProjectGithubOptions;
  readonly #hooked = new Map<string, Promise<void>>();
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
    const record = await this.#options.store.connect({
      ...this.#scope,
      projectId,
      repository: home.repository,
      defaultBranch: home.defaultBranch,
      madeHere,
      now: this.#options.clock.now(),
    });
    await this.#hook(record.repository);
    return record;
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
    return projects > 0;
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
    const empty = { url: "", title: "", items: [], tries: {}, onComputer: false };
    if (record.noteRef === null) return empty;
    const payload = await this.#options.payloads.get(record.noteRef as never);
    if (!payload) return empty;
    return JSON.parse(
      new TextDecoder().decode(
        await this.#options.protector.unprotect({ ...this.#scope, payload }),
      ),
    ) as PullNote;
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
            }
          : null,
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
    const lookedAt = this.#options.clock.now();
    const { checks, items } = await this.#checks(home.repository, headCommit);
    const heardUntil = before?.heardUntil ?? time(pull["created_at"]);
    const comments =
      pull["state"] === "open" ? await this.#comments(home.repository, number, heardUntil) : [];
    const note = before ? await this.note(before) : undefined;
    const pushedAt = before?.headCommit === headCommit ? before.waitingSince : null;
    const waited = pushedAt === null ? 0 : Date.parse(lookedAt) - Date.parse(pushedAt);
    return {
      record: {
        threadId: line.threadId,
        number,
        state: pull["merged_at"] ? "merged" : pull["state"] === "open" ? "open" : "closed",
        headCommit,
        checks,
        noteRef: before?.noteRef ?? null,
        heardUntil: comments.map(({ at }) => at).reduce((a, b) => (a > b ? a : b), heardUntil),
        waitingRunId: before?.waitingRunId ?? null,
        waitingSince: pushedAt,
        notifiedAt: before?.notifiedAt ?? null,
        lookedAt,
      },
      url: String(pull["html_url"]),
      title: String(pull["title"]),
      items,
      failing: items.filter(({ state }) => state === "failed"),
      notStarted: items.filter(({ state }) => state === "not_started"),
      tries: note?.tries ?? {},
      onComputer: note?.onComputer ?? false,
      comments,
      waitedMs: waited,
      settled:
        checks === "none"
          ? waited >= (this.#options.checksAppearWithinMs ?? CHECKS_APPEAR_WITHIN_MS)
          : checks !== "running",
    };
  }

  async save(
    look: PullLook,
    change: {
      readonly waitingRunId: string | null;
      readonly tries?: Readonly<Record<string, number>>;
      readonly onComputer?: boolean;
    },
  ): Promise<void> {
    const kept: PullNote = {
      url: look.url,
      title: look.title,
      items: look.items,
      tries: change.tries ?? look.tries,
      onComputer: change.onComputer ?? look.onComputer,
    };
    const { threadId, number } = look.record;
    const noteRef = `project-pull-looked:${digest([threadId, number, kept], 32)}`;
    if (!(await this.#options.payloads.get(noteRef as never)))
      await this.#options.payloads.put(
        await this.#options.protector.protect({
          ...this.#scope,
          ref: noteRef,
          contentType: "application/json",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(JSON.stringify(kept)),
          createdAt: this.#options.clock.now(),
        }),
      );
    const { waitingRunId } = change;
    await this.#options.store.savePull({
      ...this.#scope,
      ...look.record,
      noteRef,
      waitingRunId,
      waitingSince:
        waitingRunId === null ? null : (look.record.waitingSince ?? this.#options.clock.now()),
    });
  }

  async stopWaiting(line: ProjectGithubLine): Promise<void> {
    const pull = await this.latest(line);
    if (pull?.waitingRunId)
      await this.#options.store.savePull({
        ...this.#scope,
        ...pull,
        waitingRunId: null,
        waitingSince: null,
      });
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
    const [latest] = recent;
    if (latest) return latest;
    return known
      ? object(await this.#get(repository, `/repos/${repository}/pulls/${known.number}`))
      : undefined;
  }

  async #checks(
    repository: string,
    commit: string,
  ): Promise<{ readonly checks: ProjectPullChecks; readonly items: readonly PullCheck[] }> {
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
    const items: readonly PullCheck[] = [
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
    const has = (state: PullCheckState) => items.some((item) => item.state === state);
    if (has("running")) return { checks: "running", items };
    if (has("failed")) return { checks: "failed", items };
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

  async #get(repository: string, path: string): Promise<unknown> {
    const now = Date.parse(this.#options.clock.now());
    if (now < this.#quietUntil) throw new GithubAppError("GITHUB_UNREACHABLE");
    try {
      const { token } = await this.#options.app.repositoryToken(repository, LOOK_PERMISSIONS);
      const answer = await this.#options.app.request(token, "GET", path);
      if (answer.status !== 200) throw new GithubAppError("GITHUB_REFUSED", answer.status);
      return answer.body;
    } catch (error) {
      if (!(error instanceof GithubAppError) || error.status !== 404)
        this.#quietUntil = now + QUIET_AFTER_FAILURE_MS;
      throw error;
    }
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
    const url = `${publicOrigin}${GITHUB_EVENTS_PATH}`;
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

export const githubEvents =
  (github: Pick<ProjectGithub, "receive">, wake: () => void) =>
  async (event: Parameters<ProjectGithub["receive"]>[0]): Promise<boolean> => {
    const accepted = await github.receive(event);
    if (accepted) wake();
    return accepted;
  };

export async function productionProjectGithub(
  options: Omit<ProjectGithubOptions, "ownerId" | "agentId" | "publicOrigin" | "app"> & {
    readonly configuration: ProductConfiguration;
  },
): Promise<ProjectGithub | undefined> {
  const { configuration, ...rest } = options;
  const settings = configuration.runPolicy?.projectsGithub;
  const secret = configuration.secretReferences.find(
    ({ ref, purpose }) => ref === settings?.secretRef && purpose === PROJECTS_GITHUB_SECRET_PURPOSE,
  );
  if (!settings || !secret) return undefined;
  const app = new GithubApp({
    appId: settings.appId,
    privateKey: await readRestrictedPrivateKeyPem(
      path.join(configuration.stateRoot, "secrets"),
      secret.ref,
      secret.version,
    ),
    requestTimeoutMs: settings.requestTimeoutSeconds * 1_000,
  });
  return new ProjectGithub({
    ...rest,
    ownerId: configuration.ownerId as ProjectGithubOptions["ownerId"],
    agentId: configuration.agentId as ProjectGithubOptions["agentId"],
    publicOrigin: configuration.publicOrigin,
    app,
  });
}

export const githubAccessOf =
  (github: Pick<ProjectGithub, "access">): GithubAccessOf =>
  async ({ project, line }) =>
    (await github.access(project, line)) ?? null;
