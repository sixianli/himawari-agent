import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../clients/apple/App");
const project = readFileSync(path.join(app, "Himawari.xcodeproj/project.pbxproj"), "utf8");
const macEntitlements = "$(HIMAWARI_MAC_ENTITLEMENTS)";
const lines = [...project.matchAll(/CODE_SIGN_ENTITLEMENTS = "([^"]+)";/gu)]
  .flatMap((m) => m[1] ?? [])
  .filter((line) => line !== macEntitlements);
const templates = [...new Set(lines)];

const resolve = (template: string, suffix: string) =>
  template.replace("$(HIMAWARI_ENTITLEMENTS_SUFFIX)", suffix);

it("takes every signed configuration's entitlements file from the signing variant setting", () => {
  expect(templates.length).toBeGreaterThanOrEqual(3);
  expect(lines.length).toBe(templates.length * 2);
  for (const line of lines) {
    expect(line).toContain("$(HIMAWARI_ENTITLEMENTS_SUFFIX)");
  }
});

it("has an entitlements file for both signing variants, the keychain-only one without App Groups", () => {
  for (const template of templates) {
    expect(existsSync(path.join(app, resolve(template, "")))).toBe(true);
    expect(existsSync(path.join(app, resolve(template, ".keychain-only")))).toBe(true);
    const full = readFileSync(path.join(app, resolve(template, "")), "utf8");
    const keychainOnly = readFileSync(path.join(app, resolve(template, ".keychain-only")), "utf8");
    expect(full).toContain("com.apple.security.application-groups");
    expect(keychainOnly).not.toContain("application-groups");
    const readsKeychain = !template.startsWith("ListenActivity/");
    expect(full.includes("keychain-access-groups")).toBe(readsKeychain);
    expect(keychainOnly.includes("keychain-access-groups")).toBe(readsKeychain);
  }
});

it("lets the app ask for health data in both variants, so the simulator tests reach the system permission page", () => {
  for (const suffix of ["", ".keychain-only"]) {
    const entitlements = readFileSync(path.join(app, `iOS/Himawari${suffix}.entitlements`), "utf8");
    expect(entitlements).toMatch(/<key>com\.apple\.developer\.healthkit<\/key>\s*<true\/>/u);
  }
});

it("defaults the signing variant to the full App Group build in every project-level configuration", () => {
  const defaults = [...project.matchAll(/HIMAWARI_ENTITLEMENTS_SUFFIX = ([^;]*);/gu)].map(
    (m) => m[1],
  );
  expect(defaults.length).toBe(2);
  expect(new Set(defaults)).toEqual(new Set(['""']));
});

it("covers exactly the four signed targets, each configuration declaring the entitlements key once", () => {
  expect(new Set(templates.map((t) => t.split("/")[0]))).toEqual(
    new Set(["iOS", "ShareExtension", "SafariExtension", "ListenActivity"]),
  );
  expect([...project.matchAll(/CODE_SIGN_ENTITLEMENTS =/gu)].length).toBe(lines.length + 2);
});

it("[I-261214-kokt] gives the Mac app its entitlements only through its own target, so packages built with it get none", () => {
  const blocks = [...project.matchAll(/buildSettings = \{([\s\S]*?)\n\t\t\t\};/gu)].map(
    (m) => m[1] ?? "",
  );
  const withMac = blocks.filter((b) =>
    b.includes(`CODE_SIGN_ENTITLEMENTS = "${macEntitlements}";`),
  );
  expect(withMac.length).toBe(2);
  for (const block of withMac) {
    expect(block).toContain("PRODUCT_BUNDLE_IDENTIFIER = win.siyi.himawari.mac;");
  }
  const release = readFileSync(path.join(app, "../scripts/mac-release.sh"), "utf8");
  expect(release).not.toContain("CODE_SIGN_ENTITLEMENTS");
  expect(existsSync(path.join(app, "macOS/HimawariMac.entitlements"))).toBe(true);
});

it("leaves HIMAWARI_APP_GROUP only in the project-level configurations so clearing it reaches every target", () => {
  const blocks = [...project.matchAll(/buildSettings = \{([\s\S]*?)\n\t\t\t\};/gu)].map(
    (m) => m[1] ?? "",
  );
  const withGroup = blocks.filter((b) => /HIMAWARI_APP_GROUP =/u.test(b));
  expect(withGroup.length).toBe(2);
  for (const block of withGroup) {
    expect(block).toContain("HIMAWARI_ENTITLEMENTS_SUFFIX");
    expect(block).not.toContain("CODE_SIGN_ENTITLEMENTS");
  }
});
