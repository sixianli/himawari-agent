import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const unbracedBeforeNonAscii = /\$[A-Za-z_][A-Za-z0-9_]*(?=\P{ASCII})/gu;

function unbraced(text) {
  return text
    .split("\n")
    .flatMap((line, index) =>
      [...line.matchAll(unbracedBeforeNonAscii)].map((match) => `${index + 1}:${match[0]}`),
    );
}

function shellFiles() {
  return execFileSync(
    "git",
    ["ls-files", "*.sh", "*.bash", "scripts/git-hooks/*", ".github/workflows/*.yml"],
    { cwd: repositoryRoot, encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);
}

describe("shell 里变量名后面紧跟中文", () => {
  it("Mac 发布那次的原句会被拦下：Mac 上的 bash 把半个汉字当成变量名，报 unbound variable", () => {
    const published = readFileSync(
      path.join(repositoryRoot, "test/tooling/fixtures/mac-publish-unbound-line.txt"),
      "utf8",
    );
    expect(unbraced(published)).toEqual(["1:$VERSION", "1:$BUILD"]);
    const fixed = readFileSync(
      path.join(repositoryRoot, "clients/apple/scripts/mac-publish.sh"),
      "utf8",
    );
    expect(fixed).toContain("Mac 版 $" + "{VERSION}（build $" + "{BUILD}，");
    expect(unbraced(fixed)).toEqual([]);
  });

  it("仓库里的脚本和工作流都用花括号把紧跟中文的变量名括起来", () => {
    const found = shellFiles().flatMap((file) =>
      unbraced(readFileSync(path.join(repositoryRoot, file), "utf8")).map(
        (hit) => `${file}:${hit}`,
      ),
    );
    expect(found).toEqual([]);
  });
});
