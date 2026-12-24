import { describe, expect, it } from "vitest";
import {
  type GithubRequest,
  githubGate,
  graphqlWrites,
  pushedRefs,
} from "../src/user-computer/github-gate.ts";

const LINE = { repository: "Andy/shop", branchPrefix: "himawari/shop-7/" };
const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

const packet = (text: string) =>
  `${(Buffer.byteLength(text) + 4).toString(16).padStart(4, "0")}${text}`;
const push = (...refs: string[]) =>
  Buffer.concat([
    Buffer.from(
      `${refs
        .map((ref, index) =>
          packet(`${OLD} ${NEW} ${ref}${index === 0 ? "\0 report-status agent=git/2" : ""}\n`),
        )
        .join("")}0000PACK`,
    ),
    Buffer.from([0, 255, 254]),
  ]);

const ask = (method: string, url: string, body: string | Uint8Array = "", complete = true) => {
  const at = new URL(url);
  const request: GithubRequest = {
    method,
    host: at.host,
    path: url.slice(at.origin.length),
    body: typeof body === "string" ? Buffer.from(body) : body,
    complete,
  };
  const verdict = githubGate(LINE, request);
  return verdict.action === "refuse" ? verdict.reason : verdict.action;
};
const graphql = (query: string, complete = true) =>
  ask("POST", "https://api.github.com/graphql", JSON.stringify({ query }), complete);

const REPO = "https://github.com/andy/shop.git";
const API = "https://api.github.com/repos/andy/shop";

describe("[ADR-0366] 项目电脑碰 GitHub 时能做什么", () => {
  it("自己的仓库能拉、能推自己的分支，传到一半的大推送也认得出是哪个分支", () => {
    expect(ask("GET", `${REPO}/info/refs?service=git-upload-pack`)).toBe("with_credential");
    expect(ask("GET", `${REPO}/info/refs?service=git-receive-pack`)).toBe("with_credential");
    expect(ask("POST", `${REPO}/git-upload-pack`)).toBe("with_credential");
    const mine = push("refs/heads/himawari/shop-7/cart", "refs/heads/himawari/shop-7/old");
    expect(ask("POST", `${REPO}/git-receive-pack`, mine)).toBe("with_credential");
    expect(ask("POST", `${REPO}/git-receive-pack`, mine, false)).toBe("with_credential");
    expect(ask("POST", `${REPO}/git-receive-pack`, "0000")).toBe("with_credential");
    const shallow = Buffer.concat([Buffer.from(packet(`shallow ${OLD}\n`)), mine]);
    expect(ask("POST", `${REPO}/git-receive-pack`, shallow)).toBe("with_credential");
  });

  it("反向：主分支、别人的分支、标签、藏在后面的第二个分支都推不了，看不懂的也不放", () => {
    const refused = (...refs: string[]) => ask("POST", `${REPO}/git-receive-pack`, push(...refs));
    for (const ref of [
      "refs/heads/main",
      "refs/heads/feature",
      "refs/heads/himawari/shop-70/x",
      "refs/heads/himawari/shop-7",
      "refs/tags/v1",
      "refs/pull/3/head",
    ])
      expect(refused(ref), ref).toBe("BRANCH_NOT_YOURS");
    expect(refused("refs/heads/himawari/shop-7/a", "refs/heads/main")).toBe("BRANCH_NOT_YOURS");
    const whole = push("refs/heads/himawari/shop-7/a", "refs/heads/main");
    for (const body of [
      whole.subarray(0, whole.indexOf("refs/heads/main")),
      Buffer.from(""),
      Buffer.from([0x1f, 0x8b, 8, 0]),
      Buffer.from(`${packet("push-cert\0report-status\n")}0000`),
    ])
      expect(ask("POST", `${REPO}/git-receive-pack`, body)).toBe("UNREADABLE");
    expect(pushedRefs(Buffer.from("0004"))).toBeUndefined();
  });

  it("反向：别的仓库拿不到凭据，公开的只能不带身份地看，写一律拦", () => {
    const other = "https://github.com/andy/secret.git";
    expect(ask("GET", `${other}/info/refs?service=git-upload-pack`)).toBe("without_credential");
    expect(ask("POST", `${other}/git-upload-pack`)).toBe("without_credential");
    expect(ask("GET", `${other}/info/refs?service=git-receive-pack`)).toBe(
      "NOT_FROM_A_PROJECT_COMPUTER",
    );
    expect(ask("POST", `${other}/git-receive-pack`, push("refs/heads/himawari/shop-7/a"))).toBe(
      "NOT_FROM_A_PROJECT_COMPUTER",
    );
    expect(ask("GET", "https://api.github.com/repos/andy/shop-2/pulls")).toBe("without_credential");
    expect(ask("GET", "https://api.github.com/user/repos")).toBe("without_credential");
    expect(ask("POST", "https://api.github.com/repos/andy/secret/pulls", "{}")).toBe(
      "NOT_FROM_A_PROJECT_COMPUTER",
    );
    expect(ask("POST", "https://api.github.com/user/repos", "{}")).toBe(
      "NOT_FROM_A_PROJECT_COMPUTER",
    );
    for (const path of ["/../secret/pulls", "/%2e%2e/secret/pulls", "%2f..%2fsecret/pulls"])
      expect(ask("GET", `https://api.github.com/repos/andy/shop${path}`), path).not.toBe(
        "with_credential",
      );
  });

  it("开 PR、改说明、回评论、重跑失败的检查放行；反向：合并、改设置、直接改分支和文件都拦", () => {
    expect(ask("GET", `${API}/actions/runs/9/logs`)).toBe("with_credential");
    for (const [method, path] of [
      ["POST", "/pulls"],
      ["PATCH", "/pulls/3"],
      ["POST", "/issues/3/comments"],
      ["POST", "/pulls/3/comments/8/replies"],
      ["POST", "/actions/runs/9/rerun-failed-jobs"],
    ] as const)
      expect(ask(method, `${API}${path}`, "{}"), path).toBe("with_credential");
    for (const [method, path] of [
      ["PUT", "/pulls/3/merge"],
      ["PUT", "/pulls/3/update-branch"],
      ["POST", "/merges"],
      ["POST", "/merge-upstream"],
    ] as const)
      expect(ask(method, `${API}${path}`, "{}"), path).toBe("MERGE_IS_ASKED_FOR");
    for (const [method, path] of [
      ["DELETE", ""],
      ["PATCH", ""],
      ["POST", "/git/refs"],
      ["PATCH", "/git/refs/heads/main"],
      ["PUT", "/contents/README.md"],
      ["POST", "/hooks"],
      ["PUT", "/actions/secrets/KEY"],
      ["POST", "/statuses/abc"],
      ["POST", "/actions/workflows/1/dispatches"],
      ["POST", "/pulls/3/reviews"],
      ["DELETE", "/pulls"],
    ] as const)
      expect(ask(method, `${API}${path}`, "{}"), `${method} ${path}`).toBe(
        "NOT_FROM_A_PROJECT_COMPUTER",
      );
  });

  it("GraphQL 只看真正要做的动作，字符串和注释里的字不算", () => {
    expect(graphql('{ repository(owner: "a", name: "b") { id } }')).toBe("with_credential");
    expect(
      graphql(
        "mutation Open($input: CreatePullRequestInput!) { createPullRequest(input: $input) { pullRequest { id } } }",
      ),
    ).toBe("with_credential");
    expect(
      graphql(
        'query { search(query: "mutation { mergePullRequest }") { issueCount } } # mutation { x }',
      ),
    ).toBe("with_credential");
    expect(
      graphqlWrites(
        "mutation($a: X = {b: [1]}) @d { one: addComment(input: $a) @skip(if: $b) { id } updatePullRequest(input: {}) { id } }",
      ),
    ).toEqual(["addComment", "updatePullRequest"]);
  });

  it("反向：换个名字、混在别的动作里、放进片段、截断、重复键，都绕不过去", () => {
    expect(graphql("mutation { addComment: mergePullRequest(input: {}) { id } }")).toBe(
      "MERGE_IS_ASKED_FOR",
    );
    expect(
      graphql(
        "mutation { addComment(input: {}) { id } enablePullRequestAutoMerge(input: {}) { id } }",
      ),
    ).toBe("MERGE_IS_ASKED_FOR");
    expect(
      graphql("query A { viewer { id } } mutation B { mergePullRequest(input: {}) { id } }"),
    ).toBe("MERGE_IS_ASKED_FOR");
    expect(graphql("mutation { createCommitOnBranch(input: {}) { id } }")).toBe(
      "NOT_FROM_A_PROJECT_COMPUTER",
    );
    expect(
      graphql("mutation { ...F } fragment F on Mutation { mergePullRequest(input: {}) { id } }"),
    ).toBe("UNREADABLE");
    expect(graphql("mutation { addComment(input: {}) { id }")).toBe("UNREADABLE");
    expect(graphql("{ viewer { id } }", false)).toBe("UNREADABLE");
    for (const body of [
      '{"query":"{ viewer { id } }","query":"mutation { mergePullRequest { id } }"}',
      '{"query":"{ viewer { id } }","\\u0071uery":"mutation { mergePullRequest { id } }"}',
      '[{"query":"mutation { mergePullRequest { id } }"}]',
      '{"id":"saved"}',
      "not json",
    ])
      expect(ask("POST", "https://api.github.com/graphql", body), body).toBe("UNREADABLE");
  });
});
