import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

const HAND = path.resolve(import.meta.dirname, "../../hardware/phone-hand");

test("the board does each whole order once, stays on the screen and leaves the phone by itself", () => {
  const place = mkdtempSync(path.join(tmpdir(), "phone-hand-"));
  try {
    const program = path.join(place, "hand-test");
    execFileSync("c++", [
      "-std=c++17",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-o",
      program,
      path.join(HAND, "test/hand_test.cpp"),
    ]);
    expect(execFileSync(program, { encoding: "utf8" })).toBe("PHONE_HAND_OK\n");
  } finally {
    rmSync(place, { recursive: true, force: true });
  }
});
