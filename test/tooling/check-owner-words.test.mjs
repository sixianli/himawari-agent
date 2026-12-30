import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const script = resolve("scripts/check-owner-words.mjs");
const said = "周三傍晚把蓝色帐篷借给隔壁的灯塔管理员，还回来时少了 17 根地钉。";

function repository() {
  const root = mkdtempSync(join(tmpdir(), "owner-words-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  const commit = (text, message = "docs: x", path = "sample.txt") => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    git("add", path);
    git("commit", "-q", "-m", message);
  };
  commit("开头\n");
  const store = join(root, "store");
  const uploads = mkdtempSync(join(tmpdir(), "owner-uploads-"));
  const run = (args = [], input = "") =>
    spawnSync("node", [script, ...args], {
      cwd: root,
      input,
      encoding: "utf8",
      env: { ...process.env, HIMAWARI_OWNER_WORDS: store, HIMAWARI_OWNER_UPLOADS: uploads },
    });
  return { commit, run, store, uploads };
}

describe("words the owner wrote stay out of the public repository", () => {
  it("stops a push whose sample text only changed the names, also when a later commit removed it", () => {
    const { commit, run } = repository();
    expect(run(["--add", "first"], said).status).toBe(0);
    commit("周五傍晚把红色雨衣借给隔壁的灯塔管理员，还回来时少了 17 根地钉。\n");
    commit("面包店今天休息。\n");
    const refused = run();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("OWNER_WORDS_FOUND");
    expect(refused.stderr).toContain("sample.txt");
    expect(refused.stderr).not.toContain("灯塔");
  });

  it("reads commit messages too", () => {
    const { commit, run } = repository();
    run(["--add", "first"], said);
    commit("别的\n", "docs: 蓝色帐篷借给隔壁的灯塔管理员");
    expect(run().stderr).toContain("提交说明");
  });

  it("lets newly written text through, and words the repository already had", () => {
    const { commit, run } = repository();
    commit("还回来时少了 17 根地钉。\n");
    run(["--add", "first"], said);
    commit("还回来时少了 17 根地钉。\n面包店周三傍晚打烊，烤箱借给隔壁。\n");
    const passed = run();
    expect(passed.stderr).toBe("");
    expect(passed.status).toBe(0);
  });

  it("keeps fingerprints only, never the words", () => {
    const { run, store } = repository();
    run(["--add", "first"], said);
    expect(readFileSync(join(store, "first.json"), "utf8")).not.toMatch(/\p{Script=Han}/u);
  });

  it("names today's unregistered uploads when sample text is added, and stops once they are registered", () => {
    const { commit, run, uploads } = repository();
    run(["--add", "first"], said);
    writeFileSync(join(uploads, "shot-1"), "");
    commit("面包店今天休息。\n", "test: x", "test/sample.txt");
    expect(run().stderr).toContain("shot-1");
    run(["--add", "shot-1"], said);
    expect(run().stderr).toBe("");
  });

  it("the pre-push hook runs it", () => {
    expect(readFileSync("scripts/git-hooks/pre-push", "utf8")).toContain(
      'node "$root/scripts/check-owner-words.mjs"',
    );
  });
});
