#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import process from "node:process";
import { appToken } from "../github-identity.mjs";
import { githubApi } from "./github.mjs";

const HARNESS = { actions: "read", checks: "read", contents: "write", workflows: "write" };
const AGENT = { actions: "write", checks: "read", contents: "write", statuses: "read" };

const { PROJECTS_APP_ID: appId, PROJECTS_APP_KEY: key } = process.env;
const { TRIAL_REPOSITORY: repository, TRIAL_TOKENS: file } = process.env;
if (!key || !appId || !repository || !file) throw new Error("TRIAL_IDENTITY_MISSING");
const api = githubApi({ token: appToken(appId, key, Math.floor(Date.now() / 1000)) });
const { id } = await api("GET", `/repos/${repository}/installation`);
const mint = async (permissions) => {
  const { token } = await api("POST", `/app/installations/${id}/access_tokens`, {
    repositories: [repository.split("/")[1]],
    permissions: { metadata: "read", pull_requests: "write", ...permissions },
  });
  console.log(`::add-mask::${token}`);
  return token;
};
const tokens = { harness: await mint(HARNESS), agent: await mint(AGENT) };
writeFileSync(file, JSON.stringify(tokens), { mode: 0o600 });
