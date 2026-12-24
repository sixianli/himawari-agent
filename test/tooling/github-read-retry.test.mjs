import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { READ_ATTEMPTS, readAgain } from "../../scripts/ci/main-green.mjs";

const made = [];
afterEach(() => {
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function failing(times, message) {
  const waits = [];
  let calls = 0;
  const operation = async () => {
    calls += 1;
    if (calls <= times) throw new Error(message);
    return "ok";
  };
  const answer = readAgain(operation, { wait: async (ms) => waits.push(ms) });
  return { answer, waits, calls: () => calls };
}

describe("读 GitHub 接口时遇到服务器一时出错就再读", () => {
  it("12-23 收一天的数据要读几百次，一次 502 就让整次白跑；现在隔一会儿再读", async () => {
    const { answer, waits, calls } = failing(2, "gh: Server Error (HTTP 502)");
    expect(await answer).toBe("ok");
    expect(calls()).toBe(3);
    expect(waits[1]).toBeGreaterThan(waits[0]);
  });

  it("一直出错就报出来，不会没完没了", async () => {
    const { answer, calls } = failing(99, "gh: Server Error (HTTP 503)");
    await expect(answer).rejects.toThrow("HTTP 503");
    expect(calls()).toBe(READ_ATTEMPTS);
  });

  it("没有这个东西、没有权限、额度用完，再读也一样，马上报", async () => {
    for (const status of [401, 403, 404, 422, 429]) {
      const { answer, calls } = failing(99, `gh: no (HTTP ${status})`);
      await expect(answer).rejects.toThrow(`HTTP ${status}`);
      expect(calls()).toBe(1);
    }
  });

  it("两个读法都真的会再读", async () => {
    const box = mkdtempSync(path.join(tmpdir(), "github-read-retry-"));
    made.push(box);
    const gh = path.join(box, "gh");
    writeFileSync(
      gh,
      `#!/usr/bin/env bash\necho x >> "${box}/calls"\nif [ $(($(wc -l < "${box}/calls") % 2)) = 1 ]; then echo 'gh: Server Error (HTTP 502)' >&2; exit 1; fi\ncase "$*" in *--slurp*) echo '[{"jobs":[1]},{"jobs":[2]}]' ;; *) echo '{"a":1}' ;; esac\n`,
    );
    chmodSync(gh, 0o755);
    const before = process.env.PATH;
    process.env.PATH = `${box}:${before}`;
    try {
      const { getJson, getPages } = await import("../../scripts/ci/main-green.mjs");
      expect(await getJson("a")).toEqual({ a: 1 });
      expect(await getPages("b", (page) => page.jobs)).toEqual([1, 2]);
    } finally {
      process.env.PATH = before;
    }
    expect(readFileSync(path.join(box, "calls"), "utf8")).toBe("x\nx\nx\nx\n");
  });
});
