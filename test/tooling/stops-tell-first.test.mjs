import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkStopsTellFirst,
  findSilentStops,
  POLICY_FILE,
  WAITING_RESULT_FILE,
} from "../../scripts/check-stops-tell-first.mjs";

const codes = (file, text) => findSilentStops(file, text).map((line) => line.split(" ")[0]);

describe("[I-261223-74o2] every stop that waits for the owner first tells what is already known", () => {
  it("passes on the repository as it is", () => {
    expect(checkStopsTellFirst()).toEqual([]);
  });

  it("[reverse] refuses a permission question that leaves out tellFirst, as every one of them did before", () => {
    const old = `const permission = await this.#policy.evaluate(intent, {
      uiAvailable: true,
      approvalExpiresAt: later(now()),
    });`;
    expect(codes("apps/agent-service/src/owner-scope-authorization.ts", old)).toEqual([
      "STOP_WITHOUT_TELL_FIRST",
    ]);
    expect(
      codes(
        "apps/agent-service/src/owner-scope-authorization.ts",
        old.replace("uiAvailable: true,", "uiAvailable: true, ...(ask ? { tellFirst: ask } : {}),"),
      ),
    ).toEqual([]);
  });

  it("[reverse] refuses an approval card or a waiting result made anywhere else", () => {
    expect(
      codes("apps/agent-service/src/new-tool.ts", "await store.createApproval({ id });"),
    ).toEqual(["STOP_CREATED_OUTSIDE_POLICY"]);
    expect(
      codes(
        "apps/agent-service/src/new-tool.ts",
        'return { outcome: "awaiting_approval", approval };',
      ),
    ).toEqual(["STOP_RESULT_BUILT_ELSEWHERE"]);
    expect(codes(WAITING_RESULT_FILE, 'return { outcome: "awaiting_approval" };')).toEqual([]);
  });

  it("[reverse] refuses a policy that sends the card before looking for untold results", () => {
    const policy = readFileSync(new URL(`../../${POLICY_FILE}`, import.meta.url), "utf8");
    expect(codes(POLICY_FILE, policy)).toEqual([]);
    expect(codes(POLICY_FILE, policy.replace(/options\.tellFirst\?\.\(\)/, "false"))).toEqual([
      "STOP_POLICY_DOES_NOT_HOLD",
    ]);
  });

  it("[reverse] refuses a wait for Face ID or a typed code that does not tell first", () => {
    const file = "apps/agent-service/src/production-browser-tools.ts";
    const text = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
    expect(codes(file, text)).toEqual([]);
    const ask = "hooks.tellBeforeOwnerWait();";
    const beforeTheCode = text.lastIndexOf(ask, text.indexOf(".requestCode("));
    const beforeFaceId = text.lastIndexOf(ask, text.indexOf(".requestRelease("));
    for (const place of [beforeTheCode, beforeFaceId])
      expect(codes(file, text.slice(0, place) + text.slice(place + ask.length))).toEqual([
        "STOP_WAITS_IN_PLACE",
      ]);
    expect(codes(file, text.replaceAll(ask, ""))).toHaveLength(2);
    expect(
      codes("apps/agent-service/src/new-tool.ts", "await vault.requestCode({ origin });"),
    ).toEqual(["STOP_WAITS_IN_PLACE"]);
  });

  it("[reverse] refuses a list entry whose file is gone", () => {
    expect(
      checkStopsTellFirst({ files: [POLICY_FILE], read: () => "tellFirst?.() .createApproval(" }),
    ).toHaveLength(2);
  });
});
