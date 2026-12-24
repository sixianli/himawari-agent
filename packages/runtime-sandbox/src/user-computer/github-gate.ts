export interface GithubLine {
  readonly repository: string;
  readonly branchPrefix: string;
}

export interface GithubRequest {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly body: Uint8Array;
  readonly complete: boolean;
}

export type GithubRefusal =
  | "BRANCH_NOT_YOURS"
  | "MERGE_IS_ASKED_FOR"
  | "NOT_FROM_A_PROJECT_COMPUTER"
  | "UNREADABLE";

export type GithubVerdict =
  | { readonly action: "with_credential" }
  | { readonly action: "without_credential" }
  | { readonly action: "refuse"; readonly reason: GithubRefusal };

export const GITHUB_GIT_HOST = "github.com";
export const GITHUB_API_HOST = "api.github.com";
export const GITHUB_HOSTS: ReadonlySet<string> = new Set([GITHUB_GIT_HOST, GITHUB_API_HOST]);

const WITH: GithubVerdict = Object.freeze({ action: "with_credential" });
const WITHOUT: GithubVerdict = Object.freeze({ action: "without_credential" });
const refuse = (reason: GithubRefusal): GithubVerdict => ({ action: "refuse", reason });

const LOOKING_ONLY = new Set(["GET", "HEAD"]);
const PACKET_HEAD_BYTES = 4;
const REF_UPDATE = /^[0-9a-f]{40,64} [0-9a-f]{40,64} ([^\0\n ]+)(?:\0[^\n]*)?\n?$/u;
const SHALLOW_POINT = /^shallow [0-9a-f]{40,64}\n?$/u;
const NUMBER = "[1-9][0-9]*";

const REST_WRITES: readonly (readonly [method: string, path: RegExp])[] = [
  ["POST", /^\/pulls$/u],
  ["PATCH", new RegExp(`^/pulls/${NUMBER}$`, "u")],
  ["POST", new RegExp(`^/pulls/${NUMBER}/comments(?:/${NUMBER}/replies)?$`, "u")],
  ["POST", new RegExp(`^/pulls/${NUMBER}/requested_reviewers$`, "u")],
  ["POST", new RegExp(`^/issues/${NUMBER}/comments$`, "u")],
  ["POST", new RegExp(`^/actions/runs/${NUMBER}/rerun-failed-jobs$`, "u")],
  ["POST", new RegExp(`^/actions/jobs/${NUMBER}/rerun$`, "u")],
];
const REST_MERGES: readonly RegExp[] = [
  new RegExp(`^/pulls/${NUMBER}/(?:merge|update-branch)$`, "u"),
  /^\/merges$/u,
  /^\/merge-upstream$/u,
];

const GRAPHQL_WRITES: ReadonlySet<string> = new Set([
  "addComment",
  "addPullRequestReviewThreadReply",
  "convertPullRequestToDraft",
  "createPullRequest",
  "markPullRequestReadyForReview",
  "requestReviews",
  "resolveReviewThread",
  "unresolveReviewThread",
  "updatePullRequest",
]);
const GRAPHQL_MERGES: ReadonlySet<string> = new Set([
  "enablePullRequestAutoMerge",
  "enqueuePullRequest",
  "mergeBranch",
  "mergePullRequest",
  "updatePullRequestBranch",
]);

function textOf(body: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return undefined;
  }
}

export function pushedRefs(body: Uint8Array): readonly string[] | undefined {
  const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  const refs: string[] = [];
  for (let at = 0; ; ) {
    const head = bytes.toString("latin1", at, at + PACKET_HEAD_BYTES);
    if (!/^[0-9a-f]{4}$/u.test(head)) return undefined;
    const length = Number.parseInt(head, 16);
    if (length === 0) return refs;
    if (length <= PACKET_HEAD_BYTES || at + length > bytes.length) return undefined;
    const line = bytes.toString("utf8", at + PACKET_HEAD_BYTES, at + length);
    const ref = REF_UPDATE.exec(line)?.[1];
    if (ref !== undefined) refs.push(ref);
    else if (!SHALLOW_POINT.test(line)) return undefined;
    at += length;
  }
}

function topLevelKeys(json: string): readonly string[] {
  const keys: string[] = [];
  let depth = 0;
  for (let at = 0; at < json.length; at += 1) {
    const character = json[at];
    if (character === "{" || character === "[") depth += 1;
    else if (character === "}" || character === "]") depth -= 1;
    else if (character === '"') {
      const from = at;
      for (at += 1; json[at] !== '"'; at += 1) if (json[at] === "\\") at += 1;
      if (depth === 1 && /^\s*:/u.test(json.slice(at + 1)))
        keys.push(JSON.parse(json.slice(from, at + 1)) as string);
    }
  }
  return keys;
}

const GRAPHQL_TOKEN =
  /"""(?:\\"""|[\s\S])*?"""|"(?:\\.|[^"\\\n])*"|#[^\n]*|\.\.\.|[_A-Za-z][_0-9A-Za-z]*|[!$&():=@[\]{|}]|-?[0-9][0-9.eE+-]*|[\s,\uFEFF]+/uy;

function graphqlTokens(document: string): readonly string[] | undefined {
  const tokens: string[] = [];
  GRAPHQL_TOKEN.lastIndex = 0;
  while (GRAPHQL_TOKEN.lastIndex < document.length) {
    const token = GRAPHQL_TOKEN.exec(document)?.[0];
    if (token === undefined) return undefined;
    if (!/^[#\s,\uFEFF]/u.test(token)) tokens.push(token);
  }
  return tokens;
}

export function graphqlWrites(document: string): readonly string[] | undefined {
  const tokens = graphqlTokens(document);
  if (!tokens) return undefined;
  const writes: string[] = [];
  let braces = 0;
  let brackets = 0;
  let writing = false;
  for (const [index, token] of tokens.entries()) {
    if (token === "(" || token === "[") brackets += 1;
    else if (token === ")" || token === "]") brackets -= 1;
    else if (token === "{" && brackets === 0) braces += 1;
    else if (token === "}" && brackets === 0) {
      braces -= 1;
      if (braces === 0) writing = false;
    } else if (brackets > 0) continue;
    else if (braces === 0 && token === "subscription") return undefined;
    else if (braces === 0 && token === "mutation") writing = true;
    else if (braces === 1 && writing) {
      if (token === "...") return undefined;
      const directive = tokens[index - 1] === "@";
      const alias = tokens[index + 1] === ":";
      if (/^[_A-Za-z]/u.test(token) && !directive && !alias) writes.push(token);
    }
    if (braces < 0 || brackets < 0) return undefined;
  }
  return braces === 0 && brackets === 0 ? writes : undefined;
}

function graphql(request: GithubRequest): GithubVerdict {
  const text = request.complete ? textOf(request.body) : undefined;
  if (text === undefined) return refuse("UNREADABLE");
  let sent: unknown;
  try {
    sent = JSON.parse(text);
  } catch {
    return refuse("UNREADABLE");
  }
  if (sent === null || typeof sent !== "object" || Array.isArray(sent)) return refuse("UNREADABLE");
  const keys = topLevelKeys(text);
  const { query } = sent as { readonly query?: unknown };
  if (typeof query !== "string" || new Set(keys).size !== keys.length) return refuse("UNREADABLE");
  const writes = graphqlWrites(query);
  if (!writes) return refuse("UNREADABLE");
  if (writes.some((name) => GRAPHQL_MERGES.has(name))) return refuse("MERGE_IS_ASKED_FOR");
  return writes.every((name) => GRAPHQL_WRITES.has(name))
    ? WITH
    : refuse("NOT_FROM_A_PROJECT_COMPUTER");
}

function git(line: GithubLine, request: GithubRequest, url: URL): GithubVerdict {
  const [, owner = "", name = "", ...rest] = url.pathname.split("/");
  const repository = `${owner}/${name.replace(/\.git$/u, "")}`.toLowerCase();
  const service = rest.join("/");
  const pushing =
    service === "git-receive-pack" ||
    url.searchParams.getAll("service").includes("git-receive-pack");
  if (repository !== line.repository.toLowerCase())
    return pushing ? refuse("NOT_FROM_A_PROJECT_COMPUTER") : WITHOUT;
  if (service === "info/refs" && LOOKING_ONLY.has(request.method)) return WITH;
  if (service === "git-upload-pack" && request.method === "POST") return WITH;
  if (service !== "git-receive-pack" || request.method !== "POST")
    return LOOKING_ONLY.has(request.method) ? WITHOUT : refuse("NOT_FROM_A_PROJECT_COMPUTER");
  const refs = pushedRefs(request.body);
  if (!refs) return refuse("UNREADABLE");
  return refs.every((ref) => ref.startsWith(`refs/heads/${line.branchPrefix}`))
    ? WITH
    : refuse("BRANCH_NOT_YOURS");
}

function rest(line: GithubLine, request: GithubRequest, url: URL): GithubVerdict {
  const base = `/repos/${line.repository}`.toLowerCase();
  const path = url.pathname.toLowerCase();
  const inside = path === base || path.startsWith(`${base}/`);
  if (LOOKING_ONLY.has(request.method)) return inside ? WITH : WITHOUT;
  if (!inside) return refuse("NOT_FROM_A_PROJECT_COMPUTER");
  const below = path.slice(base.length);
  if (REST_MERGES.some((pattern) => pattern.test(below))) return refuse("MERGE_IS_ASKED_FOR");
  return REST_WRITES.some(([method, pattern]) => method === request.method && pattern.test(below))
    ? WITH
    : refuse("NOT_FROM_A_PROJECT_COMPUTER");
}

export function githubGate(line: GithubLine, request: GithubRequest): GithubVerdict {
  const url = URL.parse(request.path, `https://${request.host}`);
  if (!url || url.host !== request.host || /%2f|%2e|%5c|\\/iu.test(request.path))
    return refuse("UNREADABLE");
  if (request.host === GITHUB_GIT_HOST) return git(line, request, url);
  if (url.pathname === "/graphql" && request.method === "POST") return graphql(request);
  return rest(line, request, url);
}
