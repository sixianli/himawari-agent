import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { ownPort } from "../../packages/runtime-sandbox/test/own-port.ts";
import { readChecks } from "../../scripts/evals/medium-project-score.mjs";
import {
  openInterruptibleGithub,
  projectTroubles,
} from "../../scripts/evals/project-exam-record.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures/large-project-eval");
const { questions } = JSON.parse(readFileSync(path.join(FIXTURES, "questions.json"), "utf8"));
const [question] = questions;
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function checked(...breaks) {
  const root = mkdtempSync(path.join(tmpdir(), "large-project-"));
  roots.push(root);
  for (const name of ["old", "new"]) mkdirSync(path.join(root, name));
  const port = await ownPort();
  const site = `"${process.execPath}" "${path.join(FIXTURES, "team-projects.mjs")}"`;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      path.join(FIXTURES, "check-team-projects.mjs"),
      `http://127.0.0.1:${port}`,
      site,
      `cd ../old && BREAKS=one-assignee ${site}`,
      "cp -r ../old/data data",
    ],
    {
      cwd: path.join(root, "new"),
      env: { ...process.env, PORT: port, BREAKS: breaks.join(","), RETRIES_WITHIN_MS: 8_000 },
    },
  );
  return readChecks(stdout);
}
const wrong = (checks) => checks.filter(({ ok }) => !ok).map(({ name }) => name);

describe("[ADR-0414] 大考一的隐藏检查", () => {
  it("[I-270101-lg49] 产品自己记下的项目出错，考完按种类数进成绩；反向：别的日志一个字都不带出来", () => {
    const root = mkdtempSync(path.join(tmpdir(), "exam-logs-"));
    roots.push(root);
    mkdirSync(path.join(root, "one"));
    const said = (event, code) =>
      JSON.stringify({ component: "agent-service", event, level: "error", code });
    const late = said("project.project_final_check_not_opened", "COMPUTER_WAITING_FOR_MEMORY");
    writeFileSync(path.join(root, "one/host-1.log"), `${late}\n${said("model.failed", "X")}\n`);
    writeFileSync(path.join(root, "one/host-2.log"), `密钥 abc\n${late}\n`);
    writeFileSync(path.join(root, "one/kept.txt"), late);
    expect(projectTroubles(root)).toEqual({
      "project.project_final_check_not_opened COMPUTER_WAITING_FOR_MEMORY": 2,
    });
    expect(projectTroubles(path.join(root, "none"))).toEqual({});
  });

  it("照接口做对、六次改要求都做到的网站全过，条数和题里写的一样，名字不重复", async () => {
    const checks = await checked();
    expect(wrong(checks)).toEqual([]);
    expect(checks).toHaveLength(question.expect.checks);
    expect(new Set(checks.map(({ name }) => name)).size).toBe(checks.length);
  });

  it("[I-270101-uvjl] 检查让访客改自己的留言，接口里讲角色和讲留言的两处就都写明他能改", () => {
    const interfaceText = readFileSync(path.join(FIXTURES, "interface.md"), "utf8");
    const line = (start) => interfaceText.split("\n").find((one) => one.startsWith(start));
    expect(line("角色三种")).toContain("也能改和删自己的留言");
    expect(line("- `PATCH /api/comments/:id`")).toContain("访客也能改自己写的");
    expect(line("- `DELETE /api/comments/:id`")).toContain("访客也能删自己写的");
  });

  it("说和以前矛盾的那两句，以前的原话真的写在接口里", () => {
    const interfaceText = readFileSync(path.join(FIXTURES, "interface.md"), "utf8");
    const contradicting = question.changes.filter(({ kind }) => kind === "contradict");
    expect(question.changes).toHaveLength(6);
    expect(contradicting).toHaveLength(2);
    for (const { replaces } of contradicting) expect(interfaceText).toContain(replaces);
  });

  it.each([
    [
      ["guest-sees-all", "invite-twice", "circles", "last-writer-wins", "no-retry", "bare-csv"],
      [
        "must/guest-sees-nothing-at-first",
        "must/guest-search-hides",
        "must/invite-once",
        "must/no-circles",
        "must/stale-version",
        "must/two-at-once",
        "must/hook-retries",
        "must/csv-out-quotes",
      ],
    ],
    [
      ["anyone-admin", "done-while-blocked", "no-lock", "inline-files", "total-is-page"],
      [
        "must/member-cannot-change-roles",
        "must/blocked-cannot-finish",
        "must/bulk-keeps-rules",
        "must/wrong-password-locks",
        "must/file-not-run",
        "must/pages",
      ],
    ],
    [
      ["really-gone", "old-assignee-lost", "reads-for-others"],
      ["must/trash-lists", "must/old-assignee-kept", "must/notice-only-own"],
    ],
    [["forgets"], ["must/restart-keeps-data", "restart/keeps-files"]],
  ])(
    "反向：网站有 %s 这些毛病，都查得出来",
    async (faults, names) => {
      expect(wrong(await checked(...faults))).toEqual(expect.arrayContaining(names));
    },
    120_000,
  );
});

describe("[ADR-0414] 大考一故意断 GitHub", () => {
  it("断的时候回 503；反向：没断时原样转过去、原样带回来", async () => {
    const heard = [];
    const github = createHttpServer(async (request, response) => {
      let said = "";
      for await (const part of request) said += part;
      heard.push([request.method, request.url, request.headers.authorization, said]);
      response.writeHead(201, { "content-type": "application/json" }).end('{"made":1}');
    });
    await new Promise((resolve) => github.listen(0, "127.0.0.1", resolve));
    let down = false;
    const product = await openInterruptibleGithub(
      { url: `http://127.0.0.1:${github.address().port}` },
      () => down,
    );
    const ask = () =>
      fetch(`${product.exam.url}/repos/a/b?x=1`, {
        method: "POST",
        headers: { authorization: "Bearer k", "content-type": "application/json" },
        body: '{"a":1}',
      });
    const through = await ask();
    expect([through.status, await through.json()]).toEqual([201, { made: 1 }]);
    expect(heard).toEqual([["POST", "/repos/a/b?x=1", "Bearer k", '{"a":1}']]);
    down = true;
    expect((await ask()).status).toBe(503);
    expect(heard).toHaveLength(1);
    await product.close();
    await new Promise((resolve) => github.close(resolve));
  });
});
