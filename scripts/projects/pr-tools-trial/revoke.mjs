#!/usr/bin/env node
import { existsSync, readFileSync, rmSync } from "node:fs";
import process from "node:process";
import { githubApi } from "./github.mjs";

const file = process.env.TRIAL_TOKENS;
if (existsSync(file)) {
  for (const token of Object.values(JSON.parse(readFileSync(file, "utf8"))))
    await githubApi({ token })("DELETE", "/installation/token");
  rmSync(file);
}
