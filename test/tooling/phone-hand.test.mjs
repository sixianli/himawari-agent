import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { parse } from "yaml";
import { TOOL_RESULT_DEVICE_ACTION_USAGE_PHONE_APPS_LOOK_UP as USAGE } from "../../packages/prompt-catalog/src/phone-apps.ts";
import { requiredContexts } from "../../scripts/ci/merge-queue.mjs";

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

test("every change to the board's program is walked by a virtual iPhone before the merge queue lets it in", () => {
  const walk = parse(
    readFileSync(path.join(HAND, "../../.github/workflows/phone-hand.yml"), "utf8"),
  );
  expect(walk.on.pull_request.paths).toContain("hardware/phone-hand/**");
  const runs = walk.jobs.walk.steps.map((step) => step.run ?? "").join("\n");
  expect(runs).toContain("run --project-dir hardware/phone-hand");
  expect(runs).toContain("hardware/phone-hand/virtual/build.sh hardware/phone-hand/.pio/");
  expect(runs).toContain("hardware/phone-hand/virtual/phone.py");
  expect(requiredContexts).toContainEqual(
    expect.objectContaining({
      name: walk.jobs.walk.name,
      workflow: "phone-hand.yml",
      entryJob: walk.jobs.walk.name,
      optional: true,
    }),
  );
});

test("every reason the app gives for a missing board is explained to the model, and only an answer it cannot read counts as an old program", () => {
  const trouble = readFileSync(
    path.join(HAND, "../../clients/apple/Sources/HimawariCore/PhoneApps/PhoneHandTrouble.swift"),
    "utf8",
  );
  const reasons = [...trouble.matchAll(/^ {4}case (\w+)$/gmu)].map((match) => match[1]);
  const why = USAGE.text.split("\n").find((line) => line.startsWith("why 的意思")) ?? "";
  expect(reasons).toContain("notPaired");
  expect(
    reasons.filter((reason) => reason !== "leftWhileConnecting" && !why.includes(`${reason} `)),
  ).toEqual([]);
  expect(why).toContain("只有 oldProgram 才说要给板子换程序");
  expect(USAGE.text).toContain("跟用户说话时换成平常的话，不要写出来");
});
