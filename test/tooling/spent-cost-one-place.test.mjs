import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const HOME = "packages/persistence-sqlite/src/spent-cost.ts";
const ADDS_RESERVE = /spent_cost_micros\s*\+[^`;]*reserved_cost_micros/u;

const addsReserve = (source) => ADDS_RESERVE.test(source);

describe("花了多少只有一种算法", () => {
  it("[I-261223-dwv9] 除了 spent-cost.ts，没有别的查询自己把预留加进已花的钱", () => {
    const files = execFileSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "--", "apps", "packages"],
      { cwd: root, encoding: "utf8" },
    )
      .split("\n")
      .filter((file) => /\/src\/.*\.(ts|sql)$/u.test(file) && file !== HOME);
    expect(files.length).toBeGreaterThan(100);
    expect(
      files.filter((file) => addsReserve(readFileSync(path.join(root, file), "utf8"))),
    ).toEqual([]);
  });

  it("认得出第二次出错时的那一句；只加已花的不算", () => {
    expect(
      addsReserve(
        "SELECT coalesce(sum(account.spent_cost_micros + account.reserved_cost_micros), 0)",
      ),
    ).toBe(true);
    expect(addsReserve("SELECT sum(account.spent_cost_micros) FROM model_budget_accounts")).toBe(
      false,
    );
  });
});
