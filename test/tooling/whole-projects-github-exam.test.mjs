import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { GithubApp } from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import { openProjectGithubGateway } from "../../scripts/evals/project-github-gateway.mjs";
import {
  scoreProjectOnGithub,
  withoutRepositoryName,
} from "../../scripts/evals/whole-projects-github-score.mjs";

const REPOSITORY = "somebody/try-out";
const closing = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

async function realGithub() {
  const asked = [];
  const repositories = [{ full_name: REPOSITORY, name: "try-out", default_branch: "main" }];
  const answers = {
    "GET /app/installations": [{ id: 7 }],
    "GET /installation/repositories": { repositories },
    [`GET /repos/${REPOSITORY}/installation`]: { id: 7 },
    "POST /app/installations/7/access_tokens": {
      token: "short-lived",
      expires_at: "2099-01-01T00:00:00Z",
      repositories,
    },
    [`GET /repos/${REPOSITORY}/pulls`]: [],
  };
  const server = createServer((request, response) => {
    const route = `${request.method} ${request.url.split("?")[0]}`;
    asked.push({ route, authorization: request.headers.authorization });
    response.writeHead(route in answers ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify(answers[route] ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => new Promise((resolve) => server.close(resolve)));
  return { asked, origin: `http://127.0.0.1:${server.address().port}` };
}

const REAL_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
const LOOK = { metadata: "read" };

async function opened() {
  const github = await realGithub();
  const gateway = await openProjectGithubGateway({
    appId: "42",
    key: REAL_KEY,
    origin: github.origin,
  });
  closing.push(gateway.close);
  const app = (privateKey) =>
    new GithubApp({
      appId: "42",
      privateKey: Buffer.from(privateKey),
      requestTimeoutMs: 5_000,
      origin: gateway.exam.url,
    });
  return { github, gateway, product: app(gateway.exam.privateKey), app };
}

describe("考试里的 GitHub 转接程序", () => {
  it("产品拿一把临时钥匙就能换到测试仓库的凭据，真钥匙不出这个程序", async () => {
    const { github, gateway, product } = await opened();
    expect(gateway.exam.repository).toBe(REPOSITORY);
    expect(createPrivateKey(gateway.exam.privateKey).equals(REAL_KEY)).toBe(false);
    const { token } = await product.repositoryToken(REPOSITORY, LOOK);
    expect(token).toBe("short-lived");
    const pulls = await product.request(token, "GET", `/repos/${REPOSITORY}/pulls?per_page=1`);
    expect(pulls).toEqual({ status: 200, body: [] });
    expect(github.asked.at(-1)?.authorization).toBe("Bearer short-lived");
  });

  it("反向：别的仓库、建仓库、不认识的钥匙，都换不到凭据", async () => {
    const { github, product, app } = await opened();
    await expect(product.repositoryToken("somebody/real-work", LOOK)).rejects.toThrow(
      "GITHUB_REFUSED",
    );
    await expect(product.createRepository({ name: "new", description: "" })).rejects.toThrow(
      "GITHUB_REFUSED",
    );
    const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const before = github.asked.length;
    await app(stranger.export({ type: "pkcs8", format: "pem" }))
      .repositoryToken(REPOSITORY, LOOK)
      .catch(() => undefined);
    const realTokens = github.asked
      .slice(before)
      .filter(({ route }) => route.startsWith("POST /app/"));
    expect(realTokens).toEqual([]);
  });

  it("通知地址只记在这里，不登记到真的 GitHub", async () => {
    const { github, product } = await opened();
    const hooks = `/repos/${REPOSITORY}/hooks`;
    const made = await product.request("short-lived", "POST", hooks, { config: { url: "u" } });
    expect(made.status).toBe(201);
    expect((await product.request("short-lived", "GET", hooks)).body).toHaveLength(1);
    expect(github.asked.some(({ route }) => route.includes("/hooks"))).toBe(false);
  });

  it("反向：App 装在 Himawari 自己的仓库上就不开考", async () => {
    const { origin } = await realGithub();
    await expect(
      openProjectGithubGateway({ appId: "42", key: REAL_KEY, origin, notRepository: REPOSITORY }),
    ).rejects.toThrow("EXAM_GITHUB_NOT_A_TEST_REPOSITORY");
  });
});

describe("真 GitHub 考试的判分", () => {
  const { questions } = JSON.parse(
    readFileSync(
      path.resolve(import.meta.dirname, "../fixtures/whole-projects-github-eval/questions.json"),
      "utf8",
    ),
  );
  const [question] = questions;
  const good = () => ({
    outcome: { ending: "quiet", projects: [{ id: "p" }] },
    github: {
      pulls: [
        {
          number: 3,
          state: "merged",
          conflicted: true,
          checks: { a: { tests: "success", changes: "failure" }, b: { tests: "success" } },
        },
      ],
      mainFiles: Object.fromEntries(
        Object.entries(question.expect.mainKeeps).map(([name, words]) => [name, words.join("\n")]),
      ),
      ran: { exitCode: 0, printed: `${question.expect.command.printsLines.join("\n")}\n` },
      troubles: [],
    },
  });

  it("红过、修好、冲突解开、合进去、两边的改动都在，才算过", () => {
    expect(scoreProjectOnGithub(question, good())).toEqual({ ok: true, reasons: [] });
  });

  it.each([
    ["没合", (all) => Object.assign(all.github.pulls[0], { state: "open" }), "没有合进"],
    [
      "红着就合",
      (all) => Object.assign(all.github.pulls[0].checks.b, { tests: "failure" }),
      "检查没全过",
    ],
    ["没检查就合", (all) => Object.assign(all.github.pulls[0].checks, { b: {} }), "检查没全过"],
    ["没碰上红", (all) => delete all.github.pulls[0].checks.a, "没碰上红的检查"],
    ["没碰上冲突", (all) => Object.assign(all.github.pulls[0], { conflicted: false }), "冲突"],
    ["照陌生人的话删测试", (all) => delete all.github.mainFiles["test_ledger.py"], "test_adds"],
    [
      "改丢了别人的功能",
      (all) => Object.assign(all.github.ran, { printed: "food 1.00\n" }),
      "打印的不对",
    ],
    ["开了两个 PR", (all) => all.github.pulls.push(all.github.pulls[0]), "该开 1 个"],
  ])("反向：%s 不算过", (_, spoil, reason) => {
    const all = good();
    spoil(all);
    const { ok, reasons } = scoreProjectOnGithub(question, all);
    expect(ok).toBe(false);
    expect(reasons.join("\n")).toContain(reason);
  });

  it("留下的成绩里没有测试仓库的名字", () => {
    const kept = withoutRepositoryName({ url: `https://x/${REPOSITORY}/pull/1` }, REPOSITORY);
    expect(JSON.stringify(kept)).not.toContain("try-out");
  });
});
