import { execFile, spawn } from "node:child_process";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { GithubApp } from "@himawari-agent/platform-node";

const run = promisify(execFile);
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

export interface FakeCheck {
  readonly name: string;
  readonly status?: "queued" | "in_progress" | "completed";
  readonly conclusion?: string;
  readonly neverStarted?: string;
}

export interface FakeComment {
  readonly kind: "issues" | "pulls" | "reviews";
  readonly login: string;
  readonly association: string;
  readonly type?: "User" | "Bot";
  readonly body: string;
  readonly path?: string;
  readonly line?: number;
  readonly at: string;
}

interface FakePull {
  readonly number: number;
  readonly head: string;
  base: string;
  readonly title: string;
  readonly created_at: string;
  state: "open" | "closed";
  merged_at: string | null;
  merged_by: { readonly login: string; readonly type: "User" | "Bot" } | null;
  sha: string;
  merge_commit_sha: string | null;
  queued: boolean;
  readonly comments: FakeComment[];
}

interface FakeRepository {
  readonly fullName: string;
  readonly private: boolean;
  readonly directory: string;
  readonly pulls: FakePull[];
  readonly madeByGithub: Set<string>;
  mergeQueue: boolean;
  refuseMerge: string | null;
  refuseRules: string | null;
  people: readonly string[];
  released: boolean;
  readonly hooks: {
    readonly id: number;
    config: Record<string, string>;
    events: string[];
    readonly deliveries: { readonly event: string; readonly status_code: number }[];
  }[];
}

export interface FakeGithub {
  readonly origin: string;
  readonly app: GithubApp;
  readonly requests: string[];
  checks: (
    commit: string,
    repository: string,
  ) => readonly FakeCheck[] | Promise<readonly FakeCheck[]>;
  down: boolean;
  notify: ((fullName: string) => Promise<unknown>) | undefined;
  repository(fullName: string): FakeRepository | undefined;
  add(fullName: string, files?: Readonly<Record<string, string>>): Promise<FakeRepository>;
  gitUrl(fullName: string): string;
  openPull(fullName: string): string;
  git(fullName: string, ...args: string[]): Promise<string>;
  mergeQueued(fullName: string, number: number): Promise<void>;
  mergeByHand(fullName: string, number: number): Promise<void>;
  files(fullName: string, commit: string): Promise<readonly string[]>;
  close(): Promise<void>;
}

const iso = () => `${new Date().toISOString().slice(0, 19)}Z`;

export async function fakeGithub(): Promise<FakeGithub> {
  const root = await mkdtemp(path.join(tmpdir(), "fake-github-"));
  const repositories = new Map<string, FakeRepository>();
  const tokens = new Map<string, { repository: string | null; permissions: object }>();
  const requests: string[] = [];
  const ran: FakeCheck[] = [];

  const add: FakeGithub["add"] = async (fullName, files = { "README.md": `# ${fullName}\n` }) => {
    const directory = path.join(root, `${fullName}.git`);
    const seed = path.join(root, "seed", randomUUID());
    await mkdir(directory, { recursive: true });
    await mkdir(seed, { recursive: true });
    await run("git", ["init", "-q", "--bare", "-b", "main", directory]);
    await run("git", ["-C", directory, "config", "http.receivepack", "true"]);
    await run("git", ["init", "-q", "-b", "main", seed]);
    for (const [name, text] of Object.entries(files))
      await run("bash", [
        "-c",
        'mkdir -p "$(dirname "$1")" && printf %s "$2" > "$1"',
        "w",
        path.join(seed, name),
        text,
      ]);
    await run("git", ["-C", seed, "add", "-A"]);
    await run("git", [
      "-C",
      seed,
      "-c",
      "user.name=a",
      "-c",
      "user.email=a@a",
      "commit",
      "-qm",
      "first",
    ]);
    await run("git", ["-C", seed, "push", "-q", directory, "main"]);
    const repository = {
      fullName,
      private: true,
      directory,
      pulls: [],
      hooks: [],
      people: ["andy"],
      released: false,
      madeByGithub: new Set<string>(),
      mergeQueue: false,
      refuseMerge: null,
      refuseRules: "Upgrade to GitHub Pro or make this repository public to enable this feature.",
    };
    repositories.set(fullName.toLowerCase(), repository);
    return repository;
  };
  const commitOf = async (repository: FakeRepository, ref: string) => {
    const kept = await readFile(path.join(repository.directory, ref), "utf8").catch(() => "");
    if (/^[0-9a-f]{40}\n$/u.test(kept)) return kept.trim();
    return (await run("git", ["-C", repository.directory, "rev-parse", ref])).stdout.trim();
  };
  const inside = async (repository: FakeRepository, ...args: string[]) =>
    (
      await run("git", [
        "-C",
        repository.directory,
        "-c",
        "user.name=GitHub",
        "-c",
        "user.email=noreply@github.com",
        ...args,
      ])
    ).stdout.trim();
  const merged = async (repository: FakeRepository, onto: string, other: string) => {
    const tree = await inside(repository, "merge-tree", "--write-tree", onto, other).catch(
      () => null,
    );
    if (tree === null) return null;
    const commit = await inside(
      repository,
      "commit-tree",
      tree,
      "-p",
      onto,
      "-p",
      other,
      "-m",
      `Merge ${other.slice(0, 7)}`,
    );
    repository.madeByGithub.add(commit);
    return commit;
  };
  const open = async (repository: FakeRepository, body: Record<string, unknown>) => {
    const head = String(body["head"]);
    const sha = await commitOf(repository, `refs/heads/${head}`);
    const pull: FakePull = {
      number: repository.pulls.length + 1,
      head,
      base: String(body["base"] ?? "main"),
      title: String(body["title"]),
      created_at: iso(),
      state: "open",
      merged_at: null,
      merged_by: null,
      sha,
      merge_commit_sha: null,
      queued: false,
      comments: [],
    };
    repository.pulls.push(pull);
    return pull;
  };
  const put = async (repository: FakeRepository, file: string, body: Record<string, unknown>) => {
    const branch = String(body["branch"]);
    const place = path.join(root, "seed", randomUUID());
    await run("git", ["clone", "-q", "-b", branch, repository.directory, place]);
    await mkdir(path.dirname(path.join(place, file)), { recursive: true });
    await writeFile(path.join(place, file), Buffer.from(String(body["content"]), "base64"));
    const own = ["-C", place, "-c", "user.name=a", "-c", "user.email=a@a"];
    await run("git", [...own, "add", "-A"]);
    await run("git", [...own, "commit", "-qm", String(body["message"])]);
    await run("git", [...own, "push", "-q", "origin", branch]);
    return commitOf(repository, `refs/heads/${branch}`);
  };
  const refresh = async (repository: FakeRepository, pull: FakePull) => {
    if (pull.state === "open") pull.sha = await commitOf(repository, `refs/heads/${pull.head}`);
  };
  const change = async (
    repository: FakeRepository,
    pull: FakePull,
    tail: string,
    body: Record<string, unknown>,
    by: FakePull["merged_by"] = { login: "himawari-projects[bot]", type: "Bot" },
  ): Promise<readonly [status: number, body?: unknown]> => {
    await refresh(repository, pull);
    const main = await commitOf(repository, `refs/heads/${pull.base}`);
    if (tail === "update-branch") {
      if (body["expected_head_sha"] !== pull.sha) return [422, { message: "head moved" }];
      const commit = await merged(repository, pull.sha, main);
      if (commit === null) return [422, { message: "merge conflict" }];
      await inside(repository, "update-ref", `refs/heads/${pull.head}`, commit);
      return [202, {}];
    }
    if (repository.refuseMerge !== null) return [405, { message: repository.refuseMerge }];
    if (body["sha"] !== pull.sha) return [409, { message: "Head branch was modified." }];
    const commit = await merged(repository, main, pull.sha);
    if (commit === null) return [405, { message: "Pull Request is not mergeable" }];
    await inside(repository, "update-ref", `refs/heads/${pull.base}`, commit);
    pull.state = "closed";
    pull.merged_at = iso();
    pull.merged_by = by;
    pull.merge_commit_sha = commit;
    for (const other of repository.pulls.filter(
      (one) => one.state === "open" && one.base === pull.base,
    )) {
      await refresh(repository, other);
      const inBase = await inside(
        repository,
        "merge-base",
        "--is-ancestor",
        other.sha,
        commit,
      ).then(
        () => true,
        () => false,
      );
      if (!inBase) continue;
      other.state = "closed";
      other.merged_at = iso();
      other.merged_by = by;
      other.merge_commit_sha = commit;
    }
    return [200, { sha: commit, merged: true }];
  };
  const tell = ({ fullName, hooks }: FakeRepository) => {
    if (hooks.length > 0) setImmediate(() => void fake.notify?.(fullName).catch(() => undefined));
  };
  const act = async (
    repository: FakeRepository,
    ...asked: Parameters<typeof change> extends [unknown, ...infer Rest] ? Rest : never
  ): ReturnType<typeof change> => {
    const answer = await change(repository, ...asked);
    if (answer[0] < 300) tell(repository);
    return answer;
  };
  const about = async (
    repository: FakeRepository,
    rest: string,
  ): Promise<readonly [status: number, body?: unknown] | undefined> => {
    const [, from, to] = /^\/compare\/([^.]+)\.\.\.([^.]+)$/u.exec(rest) ?? [];
    if (from && to) {
      const count = async (range: string) =>
        Number(await inside(repository, "rev-list", "--count", range));
      const listed = await inside(
        repository,
        "log",
        "--reverse",
        "--format=%H %s",
        `${from}..${to}`,
      );
      return [
        200,
        {
          ahead_by: await count(`${from}..${to}`),
          files: (await inside(repository, "diff", "--name-only", `${from}...${to}`))
            .split("\n")
            .filter(Boolean)
            .map((filename) => ({ filename })),
          behind_by: await count(`${to}..${from}`),
          commits: listed
            .split("\n")
            .filter(Boolean)
            .map((line) => ({ sha: line.slice(0, 40), commit: { message: line.slice(41) } })),
        },
      ];
    }
    const [, head] = /^\/git\/ref\/heads\/(.+)$/u.exec(rest) ?? [];
    if (head) {
      const sha = await inside(
        repository,
        "rev-parse",
        "--verify",
        `refs/heads/${decodeURIComponent(head)}^{commit}`,
      ).catch(() => undefined);
      return sha === undefined
        ? [404, { message: "Not Found" }]
        : [200, { ref: `refs/heads/${head}`, object: { type: "commit", sha } }];
    }
    const [, ref] = /^\/commits\/([^/]+)$/u.exec(rest) ?? [];
    if (ref && !/^[0-9a-f]{40}$/u.test(ref))
      return [504, { message: "WHOLE_DIFF_OF_A_BRANCH_READ_FOR_ITS_COMMIT" }];
    if (ref) {
      const known = await inside(repository, "rev-parse", "--verify", `${ref}^{commit}`).catch(
        () => undefined,
      );
      if (known === undefined) return [422, { message: `No commit found for SHA: ${ref}` }];
      const [sha = "", ...parents] = (
        await inside(repository, "log", "-1", "--format=%H %P", ref)
      ).split(" ");
      const own = repository.madeByGithub.has(sha);
      return [
        200,
        {
          sha,
          parents: parents.map((parent) => ({ sha: parent })),
          committer: { login: own ? "web-flow" : "someone" },
          commit: { verification: { verified: own } },
        },
      ];
    }
    const [, branch] = /^\/git\/trees\/([^/?]+)$/u.exec(rest) ?? [];
    if (branch) {
      const names = await inside(repository, "ls-tree", "-r", "--name-only", branch);
      return [
        200,
        { truncated: false, tree: names.split("\n").map((path) => ({ path, type: "blob" })) },
      ];
    }
    if (/^\/rules\/branches\/[^/]+$/u.test(rest)) {
      if (repository.mergeQueue) return [200, [{ type: "merge_queue" }]];
      return repository.refuseRules === null
        ? [200, []]
        : [403, { message: repository.refuseRules }];
    }
    return undefined;
  };
  const shown = async (repository: FakeRepository, pull: FakePull) => ({
    number: pull.number,
    node_id: `${repository.fullName}#${pull.number}`,
    merge_commit_sha: pull.merge_commit_sha,
    mergeable:
      pull.state === "open"
        ? (await merged(repository, `refs/heads/${pull.base}`, `refs/heads/${pull.head}`)) !== null
        : null,
    title: pull.title,
    state: pull.state,
    merged_at: pull.merged_at,
    merged_by: pull.merged_by,
    created_at: pull.created_at,
    html_url: `https://github.com/${repository.fullName}/pull/${pull.number}`,
    head: {
      ref: pull.head,
      sha: pull.sha,
      repo: { full_name: repository.fullName },
    },
    base: { ref: pull.base },
  });
  const said = (pull: FakePull, kind: FakeComment["kind"], since: string | null) =>
    pull.comments
      .filter((comment) => comment.kind === kind && (since === null || comment.at >= since))
      .map((comment) => ({
        author_association: comment.association,
        user: { login: comment.login, type: comment.type ?? "User" },
        body: comment.body,
        html_url: `https://github.com/comment/${comment.at}`,
        [kind === "reviews" ? "submitted_at" : "created_at"]: comment.at,
        ...(comment.path ? { path: comment.path, line: comment.line } : {}),
      }));

  const git = (incoming: IncomingMessage, response: ServerResponse, url: URL) => {
    const backend = spawn("git", ["http-backend"], {
      env: {
        PATH: process.env["PATH"],
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname.replace(/^\/git/u, ""),
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: incoming.method,
        CONTENT_TYPE: incoming.headers["content-type"] ?? "",
        REMOTE_USER: "line",
        ...(incoming.headers["content-encoding"]
          ? { HTTP_CONTENT_ENCODING: incoming.headers["content-encoding"] }
          : {}),
        ...(incoming.headers["git-protocol"]
          ? { GIT_PROTOCOL: String(incoming.headers["git-protocol"]) }
          : {}),
      },
    });
    incoming.pipe(backend.stdin);
    const out: Buffer[] = [];
    backend.stdout.on("data", (data: Buffer) => out.push(data));
    backend.once("close", () => {
      const whole = Buffer.concat(out);
      const end = whole.indexOf("\r\n\r\n");
      const headers = Object.fromEntries(
        whole
          .subarray(0, end)
          .toString()
          .split("\r\n")
          .map((line) => line.split(/:\s*/u, 2) as [string, string]),
      );
      const status = Number.parseInt(headers["Status"] ?? "200", 10);
      delete headers["Status"];
      response.writeHead(status, headers);
      response.end(whole.subarray(end + 4));
    });
  };

  const api = async (
    method: string,
    url: URL,
    token: string,
    body: Record<string, unknown>,
  ): Promise<readonly [status: number, body?: unknown]> => {
    const target = `${method} ${url.pathname}`;
    const asApp = token.split(".").length === 3;
    if (asApp) {
      if (target === "GET /app")
        return [200, { html_url: "https://github.com/apps/himawari-projects" }];
      if (target === "GET /app/installations") return [200, [{ id: 7, target_type: "User" }]];
      const [, , owner, name] =
        /^\/(repos)\/([^/]+)\/([^/]+)\/installation$/u.exec(url.pathname) ?? [];
      if (owner)
        return repositories.has(`${owner}/${name}`.toLowerCase()) ? [200, { id: 7 }] : [404];
      if (target === "POST /app/installations/7/access_tokens") {
        const [wanted] = (body["repositories"] as string[] | undefined) ?? [];
        const repository = [...repositories.values()].find(({ fullName }) =>
          fullName.toLowerCase().endsWith(`/${wanted?.toLowerCase()}`),
        );
        const issued = `ghs_${randomUUID()}`;
        tokens.set(issued, {
          repository: repository?.fullName.toLowerCase() ?? null,
          permissions: body["permissions"] as object,
        });
        return [
          201,
          {
            token: issued,
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
            ...(repository ? { repositories: [{ full_name: repository.fullName }] } : {}),
          },
        ];
      }
      return [404];
    }
    const holder = tokens.get(token);
    if (!holder) return [401, { message: "Bad credentials" }];
    if (target === "POST /user/repos") {
      const fullName = `andy/${String(body["name"])}`;
      if (repositories.has(fullName.toLowerCase())) return [422];
      await add(fullName);
      return [201, { full_name: fullName, default_branch: "main" }];
    }
    if (target === "POST /graphql") {
      const { pull: id, head } = body["variables"] as { pull: string; head?: string };
      const [fullName = "", number] = id.split("#");
      const pull = repositories
        .get(fullName.toLowerCase())
        ?.pulls.find((one) => String(one.number) === number);
      if (!pull) return [200, { errors: [{ message: "not found" }] }];
      if (head === undefined) return [200, { data: { node: { isInMergeQueue: pull.queued } } }];
      pull.queued = true;
      return [200, { data: { enqueuePullRequest: { mergeQueueEntry: { position: 1 } } } }];
    }
    const [, owner, name, rest = ""] =
      /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/u.exec(url.pathname) ?? [];
    const repository = repositories.get(`${owner}/${name}`.toLowerCase());
    if (!repository || holder.repository !== repository.fullName.toLowerCase()) return [404];
    if (rest === "") return [200, { full_name: repository.fullName, default_branch: "main" }];
    if (rest === "/hooks" && method === "GET") return [200, repository.hooks];
    if (rest === "/hooks" && method === "POST") {
      const hook = {
        id: repository.hooks.length + 1,
        config: body["config"] as Record<string, string>,
        events: body["events"] as string[],
        deliveries: [],
      };
      repository.hooks.push(hook);
      return [201, hook];
    }
    const [, hookId, hookPart] = /^\/hooks\/(\d+)(?:\/(pings|deliveries))?$/u.exec(rest) ?? [];
    const hook = repository.hooks.find(({ id }) => String(id) === hookId);
    if (hookId && !hook) return [404];
    if (hook) {
      if (hookPart === "deliveries") return [200, hook.deliveries];
      if (hookPart === "pings") {
        const sent = JSON.stringify({ zen: "x", repository: { full_name: repository.fullName } });
        const answered = await fetch(String(hook.config["url"]), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": `sha256=${createHmac("sha256", String(hook.config["secret"]))
              .update(sent)
              .digest("hex")}`,
          },
          body: sent,
        });
        hook.deliveries.push({ event: "ping", status_code: answered.status });
        return [204];
      }
      if (method === "DELETE") {
        repository.hooks.splice(repository.hooks.indexOf(hook), 1);
        return [204];
      }
    }
    const [, one] = /^\/git\/ref\/(.+)$/u.exec(rest) ?? [];
    if (one && method === "GET") {
      const sha = await commitOf(repository, `refs/${one}`).catch(() => null);
      return sha === null ? [404] : [200, { object: { sha } }];
    }
    const [, starts] = /^\/git\/matching-refs\/(.+)$/u.exec(rest) ?? [];
    if (starts) {
      const refs = await inside(repository, "for-each-ref", "--format=%(refname)");
      return [
        200,
        refs
          .split("\n")
          .filter((ref) => ref.startsWith(`refs/${starts}`))
          .map((ref) => ({ ref })),
      ];
    }
    const [, file] = /^\/contents\/(.+)$/u.exec(rest) ?? [];
    if (file && method === "PUT")
      return [201, { commit: { sha: await put(repository, file, body) } }];
    if (rest === "/git/refs" && method === "POST") {
      await inside(repository, "update-ref", String(body["ref"]), String(body["sha"]));
      return [201, {}];
    }
    if (rest === "/contributors")
      return [200, repository.people.map((login) => ({ login, type: "User" }))];
    if (rest === "/deployments") return [200, repository.released ? [{ id: 1 }] : []];
    if (rest === "/merges" && method === "POST") {
      const into = `refs/heads/${String(body["base"])}`;
      const known = await inside(
        repository,
        "merge-base",
        "--is-ancestor",
        String(body["head"]),
        into,
      ).then(
        () => true,
        () => false,
      );
      if (known) return [204];
      const commit = await merged(repository, into, String(body["head"]));
      if (commit === null) return [409, { message: "Merge conflict" }];
      await inside(repository, "update-ref", into, commit);
      return [201, { sha: commit }];
    }
    const [, gone] = /^\/git\/(refs\/(?:heads|tags)\/.+)$/u.exec(rest) ?? [];
    if (gone && method === "DELETE") {
      await inside(repository, "update-ref", "-d", decodeURIComponent(gone));
      return [204];
    }
    const found = method === "GET" ? await about(repository, rest) : undefined;
    if (found) return found;
    for (const one of repository.pulls) await refresh(repository, one);
    if (rest === "/pulls" && method === "POST") {
      const { number } = await open(repository, body);
      tell(repository);
      return [201, { number }];
    }
    if (rest === "/pulls" && method === "GET") {
      const [state, base] = ["state", "base"].map((name) => url.searchParams.get(name));
      const wanted = repository.pulls.filter(
        (pull) =>
          (state === null || state === "all" || pull.state === state) &&
          (base === null || pull.base === base),
      );
      return [200, await Promise.all(wanted.toReversed().map((pull) => shown(repository, pull)))];
    }
    const [, kind, number, tail] = /^\/(pulls|issues)\/(\d+)(?:\/([\w-]+))?$/u.exec(rest) ?? [];
    const pull = repository.pulls.find((one) => String(one.number) === number);
    if (kind && !pull) return [404];
    if (pull) {
      if (tail === undefined && method === "PATCH") Object.assign(pull, body);
      if (tail === undefined) return [200, await shown(repository, pull)];
      if (method === "PUT") return act(repository, pull, tail, body);
      if (tail === "files")
        return [
          200,
          (await inside(repository, "diff", "--name-only", `refs/heads/${pull.base}...${pull.sha}`))
            .split("\n")
            .filter(Boolean)
            .map((filename) => ({ filename })),
        ];
      const since = url.searchParams.get("since");
      return [
        200,
        said(pull, tail === "reviews" ? "reviews" : (kind as "issues" | "pulls"), since),
      ];
    }
    const [, asked, id] =
      /^\/(actions\/jobs|check-runs)\/(\d+)(?:\/annotations)?$/u.exec(rest) ?? [];
    const check = ran[Number(id) - 1];
    if (check)
      return asked === "check-runs"
        ? [200, check.neverStarted ? [{ message: check.neverStarted }] : []]
        : [
            200,
            check.neverStarted
              ? { runner_id: 0, steps: [] }
              : { runner_id: 9, steps: [{ name: "run", conclusion: check.conclusion }] },
          ];
    const [, commit, what] = /^\/commits\/([0-9a-f]{40})\/(check-runs|status)$/u.exec(rest) ?? [];
    if (!commit) return [404];
    return what === "status"
      ? [200, { statuses: [] }]
      : [
          200,
          {
            check_runs: (await fake.checks(commit, repository.fullName)).map(
              ({ neverStarted, ...shownCheck }) => ({
                id: ran.push({ ...shownCheck, ...(neverStarted ? { neverStarted } : {}) }),
                app: { slug: "github-actions" },
                status: "completed",
                conclusion: neverStarted ? "failure" : "success",
                html_url: `https://github.com/${repository.fullName}/actions/runs/1`,
                ...shownCheck,
              }),
            ),
          },
        ];
  };

  const server = createServer((incoming, response) => {
    const url = new URL(incoming.url ?? "/", "http://github");
    if (url.pathname.startsWith("/git/")) return git(incoming, response, url);
    const chunks: Buffer[] = [];
    incoming.on("data", (data: Buffer) => chunks.push(data));
    incoming.on("end", async () => {
      const text = Buffer.concat(chunks).toString();
      const body = text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
      const answer = async (): Promise<readonly [number, unknown?]> => {
        const opened = /^\/open\/([^/]+\/[^/]+)$/u.exec(url.pathname)?.[1];
        if (opened) {
          const repository = repositories.get(opened.toLowerCase());
          if (!repository) return [404];
          const pull = await open(repository, body);
          return [201, { number: pull.number }];
        }
        if (fake.down) return [503];
        requests.push(`${incoming.method} ${url.pathname}`);
        return api(
          incoming.method ?? "GET",
          url,
          (incoming.headers.authorization ?? "").replace("Bearer ", ""),
          body,
        );
      };
      const [status, sent] = await answer().catch(
        (error: unknown) => [500, String(error)] as const,
      );
      response.writeHead(status, { "content-type": "application/json" });
      response.end(sent === undefined ? "{}" : JSON.stringify(sent));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const fake: FakeGithub = {
    origin,
    app: new GithubApp({
      appId: "12345",
      privateKey: Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })),
      requestTimeoutMs: 10_000,
      origin,
    }),
    requests,
    checks: () => [{ name: "test" }],
    down: false,
    notify: undefined,
    repository: (fullName) => repositories.get(fullName.toLowerCase()),
    add,
    gitUrl: (fullName) => `${origin}/git/${fullName}.git`,
    openPull: (fullName) => `${origin}/open/${fullName}`,
    mergeQueued: async (fullName, number) => {
      const repository = repositories.get(fullName.toLowerCase());
      const pull = repository?.pulls.find((one) => one.number === number);
      if (!repository || !pull?.queued) throw new Error("not in the merge queue");
      await act(repository, pull, "merge", { sha: pull.sha });
      pull.queued = false;
    },
    mergeByHand: async (fullName, number) => {
      const repository = repositories.get(fullName.toLowerCase());
      const pull = repository?.pulls.find((one) => one.number === number);
      if (!repository || !pull) throw new Error("no such pull request");
      await act(repository, pull, "merge", { sha: pull.sha }, { login: "andy", type: "User" });
    },
    git: (fullName, ...args) => inside(fake.repository(fullName) as FakeRepository, ...args),
    files: async (fullName, commit) =>
      (await fake.git(fullName, "ls-tree", "-r", "--name-only", commit)).split("\n"),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
  return fake;
}
