import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

const APPLE = path.resolve(import.meta.dirname, "../../clients/apple");
const RULES = path.join(APPLE, "Sources/HimawariCore/PhoneApps");
const FAKE = path.join(APPLE, "FakePhone");
const HOSTED = "/usr/share/swift/usr/bin";

const swiftc = [...(process.env["PATH"] ?? "").split(path.delimiter), HOSTED]
  .map((directory) => path.join(directory, "swiftc"))
  .find((file) => existsSync(file));

const sources = (directory) =>
  readdirSync(directory)
    .filter((file) => file.endsWith(".swift"))
    .map((file) => path.join(directory, file));

test(
  "a made-up phone is tapped where it should be 100 times out of 100, and never where or when it should not",
  { timeout: 240_000 },
  () => {
    if (!swiftc && !process.env["GITHUB_ACTIONS"]) return;
    const place = mkdtempSync(path.join(tmpdir(), "phone-errand-"));
    try {
      const program = path.join(place, "fake-phone");
      execFileSync(
        swiftc ?? "swiftc",
        ["-swift-version", "6", "-O", "-o", program, ...sources(RULES), ...sources(FAKE)],
        { stdio: ["ignore", "inherit", "inherit"] },
      );
      const said = execFileSync(program, { encoding: "utf8" });
      expect(said.split("\n").filter((line) => line.startsWith("错"))).toEqual([]);
      expect(said.trimEnd().endsWith("PHONE_ERRAND_OK")).toBe(true);
    } finally {
      rmSync(place, { recursive: true, force: true });
    }
  },
);
