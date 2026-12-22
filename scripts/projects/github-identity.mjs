#!/usr/bin/env node
import { createPrivateKey, createSign } from "node:crypto";
import { pathToFileURL } from "node:url";

export const EXPECTED_PERMISSIONS = Object.freeze({
  actions: "write",
  checks: "read",
  contents: "write",
  metadata: "read",
  pull_requests: "write",
  repository_creation: "write",
  repository_hooks: "write",
  statuses: "read",
  workflows: "write",
});

const REQUEST_TIMEOUT_MS = 20_000;

const base64url = (value) => Buffer.from(value).toString("base64url");

export function appToken(appId, privateKey, nowSeconds) {
  const head = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = base64url(
    JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 300, iss: appId }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  return `${head}.${body}.${signer.sign(createPrivateKey(privateKey)).toString("base64url")}`;
}

export function permissionDifferences(actual, expected = EXPECTED_PERMISSIONS) {
  const differences = [];
  for (const name of [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort()) {
    const has = actual[name] ?? "none";
    const wants = expected[name] ?? "none";
    if (has !== wants) differences.push(`${name}: 现在 ${has}，应为 ${wants}`);
  }
  return differences;
}

export async function inspectIdentity({
  appId,
  privateKey,
  forbiddenRepository,
  testRepository,
  api,
  nowSeconds,
}) {
  const lines = [];
  const problems = [];
  const report = (name, ok, detail) => {
    lines.push(`PROJECT_IDENTITY ${name} ${ok ? "PASS" : "FAIL"} ${detail}`);
    if (!ok) problems.push(name);
  };
  report("key_present", privateKey !== "", privateKey === "" ? "production 里没有这把私钥" : "有");
  if (privateKey === "") return { lines, problems };
  if (appId === "") {
    lines.push("PROJECT_IDENTITY app SKIPPED 没给 App ID，只看了私钥在不在");
    return { lines, problems };
  }
  let token;
  try {
    token = appToken(appId, privateKey, nowSeconds);
  } catch {
    report("key_readable", false, "这段内容不是完整的私钥");
    return { lines, problems };
  }
  const app = await api("GET", "/app", token);
  report("key_matches_app", app.status === 200, `HTTP ${app.status}`);
  if (app.status !== 200) return { lines, problems };
  lines.push(`PROJECT_IDENTITY app ${app.body.id} ${app.body.slug}`);
  const differences = permissionDifferences(app.body.permissions ?? {});
  report("permissions", differences.length === 0, differences.join("；") || "和要的一样");
  const hook = await api("GET", "/app/hook/config", token);
  report("webhook_off", !hook.body?.url, hook.body?.url ? "Webhook 开着" : "没开");
  const installations = await api("GET", "/app/installations?per_page=100", token);
  const installed = Array.isArray(installations.body) ? installations.body : [];
  report("installed_once", installed.length === 1, `装了 ${installed.length} 处`);
  for (const installation of installed) {
    report(
      "selected_repositories_only",
      installation.repository_selection === "selected",
      installation.repository_selection,
    );
    const granted = permissionDifferences(installation.permissions ?? {});
    report("granted_permissions", granted.length === 0, granted.join("；") || "和要的一样");
    const access = await api("POST", `/app/installations/${installation.id}/access_tokens`, token, {
      permissions: { metadata: "read" },
    });
    if (access.status !== 201) {
      report("installation_token", false, `HTTP ${access.status}`);
      continue;
    }
    const listed = await api("GET", "/installation/repositories?per_page=100", access.body.token);
    const names = (listed.body?.repositories ?? []).map((repository) => repository.full_name);
    await api("DELETE", "/installation/token", access.body.token);
    report(
      "cannot_reach_himawari",
      !names.includes(forbiddenRepository),
      `共 ${names.length} 个仓库`,
    );
    report("reaches_test_repository", names.includes(testRepository), testRepository);
  }
  return { lines, problems };
}

const apiUrl = (process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/u, "");

async function github(method, path, token, body) {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "project-identity-check",
      "x-github-api-version": "2022-11-28",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text === "" ? null : JSON.parse(text) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { lines, problems } = await inspectIdentity({
    appId: (process.env.PROJECTS_APP_ID ?? "").trim(),
    privateKey: process.env.PROJECTS_APP_KEY ?? "",
    forbiddenRepository: process.env.FORBIDDEN_REPOSITORY ?? "",
    testRepository: process.env.TEST_REPOSITORY ?? "",
    api: github,
    nowSeconds: Math.floor(Date.now() / 1000),
  });
  for (const line of lines) console.log(line);
  if (problems.length > 0) process.exit(1);
}
