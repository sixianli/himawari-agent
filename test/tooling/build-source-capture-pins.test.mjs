import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const TEMPLATE = "scripts/delivery-mode/release-package/capture-build-source-inputs.template.mjs";
const BUILDER = "scripts/delivery-mode/release-package/build-package.sh";

describe("the package builder's module checks", () => {
  it("pin no hash in the template, so changing a module cannot break the production build (run 47283220768)", () => {
    const template = readFileSync(TEMPLATE, "utf8");
    expect(template.match(/"[0-9a-f]{64}"/gu) ?? []).toEqual([]);
    expect(template).toContain(
      'moduleBefore.get("scripts/ci/verify-artifact.mjs").sha256 === "__BUILDER_VERIFY_ARTIFACT_SHA256__"',
    );
    expect(template).toContain(
      'moduleBefore.get("scripts/ci/source-inputs.mjs").sha256 === "__BUILDER_SOURCE_INPUTS_SHA256__"',
    );
  });

  it("fill every builder placeholder from the tested revision when the builder renders the template", () => {
    const template = readFileSync(TEMPLATE, "utf8");
    const builder = readFileSync(BUILDER, "utf8");
    const placeholders = [...new Set(template.match(/__BUILDER_[A-Z0-9_]+__/gu))].sort();
    for (const placeholder of placeholders)
      expect(builder).toMatch(new RegExp(`-e "s[/|]${placeholder}[/|]`, "u"));
    expect(builder).toContain(
      "module_sha() { git show \"$revision:$1\" | sha256sum | cut -d' ' -f1; }",
    );
    expect(builder).toMatch(
      /verify_artifact_sha=\$\(module_sha scripts\/ci\/verify-artifact\.mjs\)/u,
    );
    expect(builder).toMatch(/source_inputs_sha=\$\(module_sha scripts\/ci\/source-inputs\.mjs\)/u);
  });
});
