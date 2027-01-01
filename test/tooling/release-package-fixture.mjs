import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const packing = path.resolve(
  import.meta.dirname,
  "../../scripts/delivery-mode/release-package/package.py",
);
export const packageChecks = [
  "source-clean",
  "git-modes",
  "build",
  "build-record",
  "source-inputs",
  "installed-dependencies",
  "python-material",
  "computer-images",
];

export function treeOf(repo, commit = "HEAD") {
  const child = spawnSync("git", ["-C", repo, "rev-parse", `${commit}^{tree}`], {
    encoding: "utf8",
  });
  if (child.status !== 0) throw new Error(child.stderr);
  return child.stdout.trim();
}

export function releasePackage({ tree, commit = "a".repeat(40), arch = "arm64" }) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "release-package-"));
  try {
    const materials = path.join(directory, "materials");
    mkdirSync(materials);
    for (const name of [
      "computer-images.json",
      "context.json",
      "node-modules.json",
      "node-modules.tar.gz",
      "npm-ls.json",
      "source-build-inputs.json",
      "source.bundle",
      "python-3.12.1.tar.gz",
      `linux-${arch}-abi127-${commit}-0.1.0-1.tar.gz`,
    ])
      writeFileSync(path.join(materials, name), `${name}\n`);
    const target = path.join(directory, "release-package.tar");
    const child = spawnSync(
      "python3",
      [
        "-I",
        packing,
        "pack",
        materials,
        target,
        "--commit",
        commit,
        "--tree",
        tree,
        "--base",
        "b".repeat(40),
        "--arch",
        arch,
        ...packageChecks.flatMap((check) => ["--check", check]),
      ],
      { encoding: "utf8" },
    );
    if (child.status !== 0) throw new Error(child.stderr);
    return readFileSync(target);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
