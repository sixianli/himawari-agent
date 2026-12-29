import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const IMAGE = /\.(?:png|jpe?g|heic)$/iu;
const ORDER_AND_ID = /_\d+_[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}(?=\.\w+$)/iu;
const BACKEND_LOG = "backend.log";
const UNSAFE = /[^\p{L}\p{N} ._-]+/gu;

export function resultBundles(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const found = path.join(directory, entry.name);
      return entry.name.endsWith(".xcresult") ? [found] : resultBundles(found);
    })
    .sort();
}

export function backendLogs(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const found = path.join(directory, entry.name);
      if (!entry.isDirectory()) return entry.name === BACKEND_LOG ? [found] : [];
      return entry.name.endsWith(".xcresult") ? [] : backendLogs(found);
    })
    .sort();
}

export function keepBackendLogs({ suite, out }) {
  return (existsSync(suite) ? backendLogs(suite) : []).map((log) => {
    const kept = path.relative(suite, log);
    mkdirSync(path.dirname(path.join(out, kept)), { recursive: true });
    copyFileSync(log, path.join(out, kept));
    return kept;
  });
}

export function screenshotsIn(manifest) {
  return manifest.flatMap(({ testIdentifier, attachments = [] }) =>
    attachments
      .filter(({ exportedFileName }) => IMAGE.test(exportedFileName ?? ""))
      .sort((one, other) => one.timestamp - other.timestamp)
      .map(({ exportedFileName, suggestedHumanReadableName }, index) => ({
        from: exportedFileName,
        to: path.join(
          testIdentifier.replace(/\(\)$/u, "").replace("/", ".").replace(UNSAFE, "-"),
          `${String(index + 1).padStart(2, "0")} ${(suggestedHumanReadableName ?? exportedFileName)
            .replace(ORDER_AND_ID, "")
            .replace(UNSAFE, "-")}`,
        ),
      })),
  );
}

export function exportScreenshots({ suite, out, run = spawnSync }) {
  const kept = [];
  const unreadable = [];
  for (const bundle of existsSync(suite) ? resultBundles(suite) : []) {
    const name = path
      .relative(suite, bundle)
      .replace(/\.xcresult$/u, "")
      .replaceAll(path.sep, ".");
    const scratch = mkdtempSync(path.join(tmpdir(), "suite-screenshots-"));
    const exported = path.join(scratch, "exported");
    try {
      const { status, stderr } = run(
        "xcrun",
        ["xcresulttool", "export", "attachments", "--path", bundle, "--output-path", exported],
        { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      );
      if (status !== 0) throw new Error(String(stderr).trim());
      const manifest = JSON.parse(readFileSync(path.join(exported, "manifest.json"), "utf8"));
      for (const { from, to } of screenshotsIn(manifest)) {
        const target = path.join(out, name, to);
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(path.join(exported, from), target);
        kept.push(path.join(name, to));
      }
    } catch (error) {
      unreadable.push({ name, why: error.message });
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  return { kept, unreadable };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [suite, out] = process.argv.slice(2);
  if (!suite || !out) {
    process.stderr.write("usage: suite-screenshots.mjs <suite directory> <output directory>\n");
    process.exit(64);
  }
  const { kept, unreadable } = exportScreenshots({ suite, out });
  for (const each of keepBackendLogs({ suite, out }))
    process.stdout.write(`SUITE_BACKEND_LOG ${each}\n`);
  for (const each of kept) process.stdout.write(`SUITE_SCREENSHOT ${each}\n`);
  for (const { name, why } of unreadable)
    process.stdout.write(`SUITE_SCREENSHOTS_UNREADABLE ${name} ${why}\n`);
  process.stdout.write(`SUITE_SCREENSHOTS kept=${kept.length} unreadable=${unreadable.length}\n`);
  process.exitCode = unreadable.length === 0 ? 0 : 1;
}
