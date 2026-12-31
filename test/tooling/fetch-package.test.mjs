import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { releasePackage, treeOf } from "./release-package-fixture.mjs";

const script = path.join(repositoryRoot, "scripts/delivery-mode/fetch-package.mjs");
const repository = "owner/project";
const built = "c".repeat(40);
const fakeGh = `#!/bin/bash
printf '%s\\n' "$*" >> "$FAKE_GH/calls"
case "$1 $2" in
  "run download") cp "$FAKE_GH/release-package.tar" "\${@: -1}/release-package.tar" ;;
  "attestation verify") [[ ! -e "$FAKE_GH/not-signed" ]] || { echo "no attestations found" >&2; exit 1; } ;;
  *) exit 64 ;;
esac
`;

let checkout;
let commit;
let tree;
let signedPackage;
let directory;
let server;
let github;

beforeAll(() => {
  checkout = mkdtempSync(path.join(os.tmpdir(), "fetch-package-checkout-"));
  const git = (...args) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(checkout, "app.txt"), "app\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-q", "-m", "main");
  commit = git("rev-parse", "HEAD").trim();
  tree = treeOf(checkout);
  signedPackage = releasePackage({ tree, commit: built });
});
afterAll(() => rmSync(checkout, { recursive: true, force: true }));

const candidateRun = (changes = {}) => ({
  id: 11,
  path: ".github/workflows/deploy-rehearsal.yml",
  repository: { full_name: repository },
  head_branch: "mq/7",
  head_sha: built,
  head_commit: { id: built, tree_id: tree },
  status: "completed",
  conclusion: "success",
  html_url: "https://github.com/owner/project/actions/runs/11",
  ...changes,
});

beforeEach(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "fetch-package-"));
  mkdirSync(path.join(directory, "bin"));
  writeFileSync(path.join(directory, "bin/gh"), fakeGh);
  chmodSync(path.join(directory, "bin/gh"), 0o755);
  writeFileSync(path.join(directory, "release-package.tar"), signedPackage);
  github = { runs: {}, held: new Set([11]), jobs: [], dispatched: [], afterDispatch: undefined };
  server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const answer = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const [, workflow, what] = /\/workflows\/([^/]+)\/(runs|dispatches)$/u.exec(url.pathname) ?? [];
    const [, run, part] = /\/runs\/(\d+)\/(artifacts|jobs)$/u.exec(url.pathname) ?? [];
    if (what === "dispatches") {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        github.dispatched.push({ workflow, ...JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        const made = github.afterDispatch;
        github.runs[workflow] = [...(github.runs[workflow] ?? []), made];
        if (made.conclusion === "success") github.held.add(made.id);
        answer(204);
      });
      return;
    }
    if (what === "runs") {
      const branch = url.searchParams.get("branch");
      const runs = (github.runs[workflow] ?? []).filter(
        ({ head_branch: name }) => !branch || name === branch,
      );
      answer(200, { workflow_runs: runs });
      return;
    }
    if (part === "artifacts") {
      const artifacts = github.held.has(Number(run))
        ? [{ name: "release-package", expired: false }]
        : [];
      answer(200, { artifacts });
      return;
    }
    if (part === "jobs") {
      const [now, ...later] = github.jobs;
      github.jobs = later.length > 0 ? later : [now];
      if (now.uploads) github.held.add(Number(run));
      answer(200, { jobs: [now] });
      return;
    }
    answer(404, { message: url.pathname });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(directory, { recursive: true, force: true });
});

function fetchPackage(use, environment = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, use, commit, path.join(directory, "got")], {
      cwd: checkout,
      env: {
        PATH: `${path.join(directory, "bin")}:${process.env.PATH}`,
        FAKE_GH: directory,
        GITHUB_REPOSITORY: repository,
        GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
        GITHUB_TOKEN: "not-a-real-token",
        RELEASE_PACKAGE_POLL_SECONDS: "0.01",
        ...environment,
      },
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("close", (status) => {
      const calls = path.join(directory, "calls");
      resolve({ status, output, calls: existsSync(calls) ? readFileSync(calls, "utf8") : "" });
    });
  });
}
const requestedRun = (changes = {}) => ({
  id: 99,
  path: ".github/workflows/release-package.yml",
  repository: { full_name: repository },
  head_branch: "main",
  head_sha: "d".repeat(40),
  head_commit: { id: "d".repeat(40), tree_id: "e".repeat(40) },
  display_title: `release-package ${commit}`,
  status: "completed",
  conclusion: "success",
  html_url: "https://github.com/owner/project/actions/runs/99",
  ...changes,
});

describe("上线装的就是演练考过的那一份 [ADR-0436]", () => {
  it("提交号不同、内容相同的候选演练过，就取它那份，并核对是谁从哪个提交做的", async () => {
    github.runs["deploy-rehearsal.yml"] = [candidateRun()];
    const { status, output, calls } = await fetchPackage("deploy");
    expect(output).toContain(`RELEASE_PACKAGE_REHEARSED ${commit} run=11`);
    expect(status).toBe(0);
    expect(calls).toContain("run download 11 -R owner/project -n release-package");
    expect(calls).toContain(
      `--signer-workflow owner/project/.github/workflows/deploy-rehearsal.yml --source-digest ${built} --deny-self-hosted-runners`,
    );
    expect(github.dispatched).toEqual([]);
  });

  it.each([
    ["演练没过", () => candidateRun({ conclusion: "failure" })],
    [
      "演练的是别的内容",
      () => candidateRun({ head_commit: { id: built, tree_id: "f".repeat(40) } }),
    ],
    ["不是合并队列的候选", () => candidateRun({ head_branch: "someone/branch" })],
    ["是另一个仓库跑的", () => candidateRun({ repository: { full_name: "other/project" } })],
  ])("%s，不拿它上线，另做一份并照实说没演练过", async (_name, run) => {
    github.runs["deploy-rehearsal.yml"] = [run()];
    github.afterDispatch = requestedRun();
    const { status, output, calls } = await fetchPackage("deploy");
    expect(output).toContain(`RELEASE_PACKAGE_NOT_REHEARSED ${commit} run=99`);
    expect(calls).toContain(
      "--signer-workflow owner/project/.github/workflows/release-package.yml",
    );
    expect(output).not.toContain("RELEASE_PACKAGE_REHEARSED");
    expect(status).toBe(0);
    expect(github.dispatched).toEqual([
      { workflow: "release-package.yml", ref: "main", inputs: { commit } },
    ]);
  });

  it("包过了保存期就重做，重做失败就停下并给出链接", async () => {
    github.runs["deploy-rehearsal.yml"] = [candidateRun()];
    github.held.clear();
    github.afterDispatch = requestedRun({ conclusion: "failure" });
    const { status, output } = await fetchPackage("deploy");
    expect(output).toContain(
      "RELEASE_PACKAGE_NOT_BUILT failure: https://github.com/owner/project/actions/runs/99",
    );
    expect(status).toBe(1);
  });

  it("来历对不上就停下", async () => {
    github.runs["deploy-rehearsal.yml"] = [candidateRun()];
    writeFileSync(path.join(directory, "not-signed"), "");
    const { status, output } = await fetchPackage("deploy");
    expect(status).toBe(1);
    expect(output).not.toContain("RELEASE_PACKAGE_FETCHED");
  });

  it("包里写的内容不是要上线的，就停下", async () => {
    github.runs["deploy-rehearsal.yml"] = [candidateRun()];
    writeFileSync(
      path.join(directory, "release-package.tar"),
      releasePackage({ tree: "f".repeat(40), commit: built }),
    );
    const { status, output } = await fetchPackage("deploy");
    expect(output).toContain("RELEASE_PACKAGE_OTHER_CONTENT");
    expect(status).toBe(1);
  });

  it("演练装旧版时，在别的分支上做的同内容的包也能用", async () => {
    github.runs["deploy-rehearsal.yml"] = [candidateRun({ head_branch: "someone/branch" })];
    const { status, output } = await fetchPackage("rehearsal-old");
    expect(output).toContain("RELEASE_PACKAGE_FETCHED");
    expect(status).toBe(0);
    expect(github.dispatched).toEqual([]);
  });

  it("演练和单独做包用同一套步骤，签得了来源；上线找不到包时叫得动做包的工作流", () => {
    const jobs = (file) =>
      parse(readFileSync(path.join(repositoryRoot, ".github/workflows", file), "utf8")).jobs;
    const makers = [jobs("deploy-rehearsal.yml").package, jobs("release-package.yml").package];
    expect(makers.map(({ name }) => name)).toEqual(["deploy-rehearsal/package", "release-package"]);
    for (const { steps, permissions } of makers) {
      expect(steps.at(-1).uses).toBe("./.github/actions/release-package");
      expect(permissions).toMatchObject({
        "id-token": "write",
        attestations: "write",
        packages: "write",
      });
    }
    expect(jobs("deploy-production.yml").deploy.permissions).toMatchObject({
      actions: "write",
      attestations: "read",
    });
  });

  it("演练等同一次运行里正在编译的那份", async () => {
    const job = { name: "deploy-rehearsal/package", html_url: "https://github.com/job/1" };
    github.jobs = [
      { ...job, status: "queued" },
      { ...job, status: "in_progress" },
      { ...job, status: "completed", conclusion: "success", uploads: true },
    ];
    const { status, output, calls } = await fetchPackage("rehearsal-new", {
      GITHUB_RUN_ID: "42",
      GITHUB_SHA: commit,
    });
    expect(output).toContain("RELEASE_PACKAGE_WAITING in_progress");
    expect(output).toContain("RELEASE_PACKAGE_FETCHED");
    expect(status).toBe(0);
    expect(calls).toContain(
      `--signer-workflow owner/project/.github/workflows/deploy-rehearsal.yml --source-digest ${commit}`,
    );
  });

  it("那次编译失败了，演练马上停，不干等", async () => {
    github.jobs = [
      {
        name: "deploy-rehearsal/package",
        status: "completed",
        conclusion: "failure",
        html_url: "https://github.com/job/1",
      },
    ];
    const { status, output } = await fetchPackage("rehearsal-new", {
      GITHUB_RUN_ID: "42",
      GITHUB_SHA: commit,
    });
    expect(output).toContain("RELEASE_PACKAGE_NOT_BUILT failure: https://github.com/job/1");
    expect(status).toBe(1);
  });
});
