import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const workflow = parse(
  readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8"),
);
const steps = workflow.jobs.iphone.steps;
const indexOf = (predicate) => steps.findIndex(predicate);

describe("apple/iphone 的 Swift 依赖包下载缓存", () => {
  const restoreIndex = indexOf((step) => step.id === "swiftpm");
  const saveIndex = indexOf((step) => String(step.uses ?? "").startsWith("actions/cache/save@"));
  const firstResolve = indexOf((step) => step.run === "swift test");

  it("在第一次解析依赖包的 swift test 之前取缓存，建好之后才存", () => {
    expect(restoreIndex).toBeGreaterThan(-1);
    expect(restoreIndex).toBeLessThan(firstResolve);
    expect(saveIndex).toBeGreaterThan(indexOf((step) => step.id === "build"));
  });

  it("缓存路径只有包管理器的下载缓存，不含 .build、DerivedData 这类编译产物", () => {
    const restore = steps[restoreIndex].with;
    const save = steps[saveIndex].with;
    expect(restore.path).toBe("~/Library/Caches/org.swift.swiftpm");
    expect(save.path).toBe(restore.path);
    expect(restore.path).not.toMatch(/\.build|DerivedData|\/dd/u);
  });

  it("缓存键跟着 Package.resolved 走；存的时候用取的时候算好的键，不重算（编译会改写 Package.resolved，重算的键永远对不上）", () => {
    const restore = steps[restoreIndex].with;
    expect(restore.key).toContain("hashFiles('clients/apple/Package.resolved')");
    expect(steps[saveIndex].with.key).toBe("$" + "{{ steps.swiftpm.outputs.cache-primary-key }}");
    expect(restore["restore-keys"]).toMatch(/^swiftpm-v1-/u);
  });

  it("只在没有精确命中时才存，取消的运行不存", () => {
    const condition = steps[saveIndex].if;
    expect(condition).toContain("steps.swiftpm.outputs.cache-hit != 'true'");
    expect(condition).toContain("!cancelled()");
    expect(condition).toContain("steps.build.outcome == 'success'");
  });

  it("用固定提交的缓存动作，和 ci.yml 里的是同一个", () => {
    const ci = readFileSync(path.join(repositoryRoot, ".github/workflows/ci.yml"), "utf8");
    const pinned = steps[restoreIndex].uses.split("@")[1];
    expect(ci).toContain(`actions/cache/restore@${pinned}`);
    expect(steps[saveIndex].uses.split("@")[1]).toBe(pinned);
  });
});
