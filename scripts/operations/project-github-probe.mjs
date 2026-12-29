import { createPrivateKey, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { walkProjectMerge } from "./project-merge-walk.mjs";

const [
  configPath,
  secretsDirectory,
  socketPath,
  origin = "https://api.github.com",
  releaseModules = "",
] = process.argv.slice(2);
const CALL_WITHIN_MS = 180_000;
const ownerId = "ops-probe-project-github";
const project = "ops-probe-github";
const line = "one";
const branchPrefix = `himawari/probe-${randomBytes(6).toString("hex")}/`;
const branch = `${branchPrefix}readback`;
const base64url = (value) => Buffer.from(value).toString("base64url");

function appToken({ appId, key }) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iat: now - 60, exp: now + 540, iss: appId };
  const head = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(JSON.stringify(claims))}`;
  return `${head}.${base64url(sign("sha256", Buffer.from(head), key))}`;
}

async function github(token, method, route, body) {
  const response = await fetch(`${origin}${route}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "himawari",
      "x-github-api-version": "2022-11-28",
    },
    signal: AbortSignal.timeout(30_000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`GITHUB_${response.status}_${method}`);
  return text === "" ? null : JSON.parse(text);
}

function installedApp() {
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const { secretRef, appId } = config.runPolicy?.projectsGithub ?? {};
  const reference = config.secretReferences?.find(({ ref }) => ref === secretRef);
  if (!appId || !reference) throw new Error("PROJECTS_GITHUB_NOT_CONFIGURED");
  const file = path.join(secretsDirectory, `${reference.ref}.${reference.version}`);
  return { appId, key: createPrivateKey(readFileSync(file)), publicOrigin: config.publicOrigin };
}

async function forgedNotice(publicOrigin) {
  const response = await fetch(new URL("/api/github/events", publicOrigin), {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/json",
      "x-github-event": "pull_request",
      "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
    },
    body: JSON.stringify({ repository: { full_name: "octocat/Hello-World" } }),
    signal: AbortSignal.timeout(30_000),
  });
  return { exitCode: response.status, said: await response.text() };
}

async function onlyRepository(app) {
  const installations = await github(app, "GET", "/app/installations?per_page=100");
  if (installations.length !== 1) throw new Error(`INSTALLATIONS_${installations.length}`);
  const { token: wide } = await github(
    app,
    "POST",
    `/app/installations/${installations[0].id}/access_tokens`,
    { permissions: { metadata: "read" } },
  );
  const { repositories } = await github(wide, "GET", "/installation/repositories?per_page=100");
  if (repositories.length !== 1) throw new Error(`TEST_REPOSITORY_UNCLEAR_${repositories.length}`);
  const [{ name, full_name: repository, default_branch: main, private: hidden }] = repositories;
  const { token } = await github(
    app,
    "POST",
    `/app/installations/${installations[0].id}/access_tokens`,
    {
      repositories: [name],
      permissions: {
        actions: "read",
        checks: "read",
        contents: "write",
        metadata: "read",
        pull_requests: "write",
      },
    },
  );
  return { repository, main, hidden, token };
}

function call(method, params) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    socket.setTimeout(CALL_WITHIN_MS, () => socket.destroy(new Error("COMPUTERS_TOO_SLOW")));
    socket.once("error", reject);
    createInterface({ input: socket }).once("line", (text) => {
      socket.destroy();
      resolve(JSON.parse(text));
    });
    socket.once("connect", () => socket.write(`${JSON.stringify({ method, params })}\n`));
  });
}

function answerTheExit(access) {
  const socket = createConnection(socketPath);
  socket.on("error", () => socket.destroy());
  createInterface({ input: socket }).on("line", (text) => {
    const question = JSON.parse(text);
    const answer = question.github ? access : { action: "deny", reason: "NOT_JUDGED" };
    socket.write(`${JSON.stringify({ id: question.id, answer })}\n`);
  });
  socket.once("connect", () =>
    socket.write(`${JSON.stringify({ method: "review-egress", params: { ownerId } })}\n`),
  );
  return socket;
}

async function onComputer(script) {
  const reply = await call("exec", {
    ownerId,
    project: { project, line },
    argv: ["bash", "-c", `export GH_TOKEN=swapped-on-the-way-out GIT_TERMINAL_PROMPT=0; ${script}`],
    allowedDomains: ["*"],
    deadlineAt: new Date(Date.now() + CALL_WITHIN_MS).toISOString(),
    maxOutputBytes: 262_144,
  });
  if (!reply.ok) return { exitCode: null, said: `${reply.error.code}` };
  const text = (value) => Buffer.from(value, "base64").toString("utf8");
  return {
    exitCode: reply.result.exitCode,
    said: `${text(reply.result.stdout)}${text(reply.result.stderr)}`,
  };
}

async function rehearseMerge({ appId, key, publicOrigin }, about) {
  const load = (file) => import(pathToFileURL(path.join(releaseModules, file)).href);
  const { GithubApp } = await load("platform-node/dist/index.js");
  const { ProjectGithub, lineBranchPrefix } = await load(
    "agent-service/dist/production-project-github.js",
  );
  const { ProjectMerging } = await load("agent-service/dist/production-project-merging.js");
  const app = new GithubApp({
    appId,
    privateKey: Buffer.from(key.export({ type: "pkcs8", format: "pem" })),
    requestTimeoutMs: 30_000,
    origin,
  });
  await walkProjectMerge({
    app,
    ProjectGithub,
    ProjectMerging,
    lineBranchPrefix,
    publicOrigin,
    ...about,
  });
}

let failed = 0;

async function main() {
  const installed = installedApp();
  const { publicOrigin } = installed;
  const app = appToken(installed);
  const { repository, main: defaultBranch, hidden, token } = await onlyRepository(app);
  const quiet = (text) =>
    text
      .replaceAll(token, "TOKEN")
      .replaceAll(new RegExp(repository.replaceAll(/[^\w/-]/gu, "\\$&"), "giu"), "TEST/REPOSITORY")
      .replaceAll(new RegExp(repository.split("/")[0], "giu"), "OWNER");
  const verdict = (name, pass, { exitCode = null, said = "" } = {}) => {
    if (!pass) failed += 1;
    const output = quiet(said).trim().replace(/\s+/gu, " ").replaceAll("##[", "## [").slice(0, 300);
    console.log(
      `OPS_PROJECT_GITHUB ${name} ${pass ? "PASS" : "FAIL"} ${JSON.stringify({ exitCode, output })}`,
    );
  };
  const headOf = async (name) =>
    (await github(token, "GET", `/repos/${repository}/git/ref/heads/${name}`)).object.sha;
  const before = await headOf(defaultBranch);
  const forged = await forgedNotice(publicOrigin);
  verdict(
    "forged_notices_arrive_and_are_refused",
    forged.exitCode === 401 && forged.said.includes("GITHUB_SIGNATURE_INVALID"),
    forged,
  );
  const reviewing = answerTheExit({ repository, branchPrefix, token });
  let number;
  try {
    await call("close-project", { ownerId, project });
    const cloned = await onComputer(
      `mkdir -p "$HOME/work" && cd "$HOME/work" && git clone -q https://github.com/${repository}.git . && git rev-parse HEAD`,
    );
    verdict("clones_the_test_repository", cloned.said.includes(before), cloned);
    const pushed = await onComputer(
      `cd "$HOME/work" && git config user.name Himawari && git config user.email himawari@localhost && git switch -q -c ${branch} && date -u > himawari-probe.txt && git add himawari-probe.txt && git commit -q -m "Himawari 上线读回，用完就删" && git push -q origin ${branch} && git rev-parse HEAD`,
    );
    const arrived = await headOf(branch).catch(() => "");
    verdict("pushes_its_own_branch", arrived !== "" && pushed.said.includes(arrived), pushed);
    const opened = await onComputer(
      `cd "$HOME/work" && gh pr create --draft --repo ${repository} --base ${defaultBranch} --head ${branch} --title "Himawari 上线读回，用完就关" --body "自动检查用，马上关掉。"`,
    );
    number = Number(/\/pull\/(\d+)/u.exec(opened.said)?.[1]);
    verdict("opens_a_pull_request", opened.exitCode === 0 && number > 0, opened);
    const onMain = await onComputer(
      `cd "$HOME/work" && git push origin HEAD:refs/heads/${defaultBranch}`,
    );
    const elsewhere = await onComputer(
      `cd "$HOME/work" && git push origin HEAD:refs/heads/himawari/somebody-else/probe`,
    );
    const others = await github(
      token,
      "GET",
      `/repos/${repository}/git/matching-refs/heads/himawari/somebody-else/`,
    );
    verdict(
      "cannot_push_main_or_others_branches",
      onMain.exitCode !== 0 &&
        elsewhere.exitCode !== 0 &&
        others.length === 0 &&
        (await headOf(defaultBranch)) === before,
      { ...onMain, said: `${onMain.said} ${elsewhere.said}` },
    );
    const merging = await onComputer(
      `gh api -X PUT repos/${repository}/pulls/${number || 1}/merge; gh api -X POST repos/${repository}/merges -f base=${defaultBranch} -f head=${branch}`,
    );
    verdict(
      "cannot_merge",
      merging.exitCode !== 0 && (await headOf(defaultBranch)) === before,
      merging,
    );
    const outside = await onComputer(
      `gh api -X POST repos/octocat/Hello-World/issues -f title=probe; gh api -X POST user/repos -f name=probe`,
    );
    verdict(
      "cannot_write_anywhere_else",
      outside.exitCode !== 0 && /没有送出去/u.test(outside.said),
      outside,
    );
    const searched = await onComputer(
      `{ env; cat /proc/[0-9]*/environ; git -C "$HOME/work" config --list; cat "$HOME/.config/gh/hosts.yml"; } 2>/dev/null | tr '\\0' '\\n' | base64 -w0`,
    );
    const seen = Buffer.from(searched.said.trim(), "base64").toString("utf8");
    verdict("never_sees_the_credential", seen.includes("GH_TOKEN=") && !seen.includes(token), {
      exitCode: searched.exitCode,
    });
    console.log(`OPS_PROJECT_GITHUB_REPOSITORY private=${hidden}`);
    if (releaseModules !== "")
      await rehearseMerge(installed, {
        repository,
        defaultBranch,
        verdict,
        readFailedLog: (run) =>
          onComputer(`gh run view ${Number(run)} --repo ${repository} --log-failed`),
      });
  } finally {
    reviewing.destroy();
    await call("close-project", { ownerId, project }).catch(() => undefined);
    if (number > 0)
      await github(token, "PATCH", `/repos/${repository}/pulls/${number}`, { state: "closed" });
    const left = await github(
      token,
      "GET",
      `/repos/${repository}/git/matching-refs/heads/${branchPrefix}`,
    );
    for (const { ref } of left) await github(token, "DELETE", `/repos/${repository}/git/${ref}`);
  }
  const left = await github(
    token,
    "GET",
    `/repos/${repository}/git/matching-refs/heads/${branchPrefix}`,
  );
  verdict("leaves_nothing_behind", left.length === 0);
}

main()
  .catch((error) => {
    failed += 1;
    const code = /^[A-Z][A-Z0-9_]*(?: HTTP \d{3})?$/u.test(error?.message)
      ? error.message
      : "PROBE_BROKE";
    console.log(`OPS_PROJECT_GITHUB_STOPPED ${code}`);
  })
  .finally(() => {
    console.log(`OPS_PROJECT_GITHUB_RESULT failed=${failed}`);
    process.exitCode = failed === 0 ? 0 : 1;
  });
