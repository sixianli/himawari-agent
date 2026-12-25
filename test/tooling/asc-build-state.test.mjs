import { describe, expect, it } from "vitest";
import { describeBuild, judgeBuild } from "../../clients/apple/scripts/asc-build-state.mjs";

const build = (overrides) => ({
  version: "473",
  uploadedDate: "2026-12-09T01:20:11-08:00",
  processingState: "VALID",
  expired: false,
  usesNonExemptEncryption: false,
  internalBuildState: "IN_BETA_TESTING",
  ...overrides,
});

describe("出包后读回苹果那边这个 build 能不能装", () => {
  it("处理完、内部测试可用、没过期的 build 算能装", () => {
    expect(judgeBuild(build({})).state).toBe("ready");
  });

  it("处理完但还没发给测试组的 build 继续等：513 在 00:17:21 是这样，00:18:54 才发出去", () => {
    expect(judgeBuild(build({ internalBuildState: "READY_FOR_BETA_TESTING" })).state).toBe(
      "waiting",
    );
  });

  it("还在处理、出口合规审核中、刚传还没列出来的 build 继续等", () => {
    expect(judgeBuild(undefined).state).toBe("waiting");
    expect(
      judgeBuild(build({ processingState: "PROCESSING", internalBuildState: "PROCESSING" })).state,
    ).toBe("waiting");
    expect(judgeBuild(build({ internalBuildState: "IN_EXPORT_COMPLIANCE_REVIEW" })).state).toBe(
      "waiting",
    );
  });

  it("处理失败、包无效、过期、缺出口合规、处理异常的 build 判为装不了", () => {
    for (const bad of [
      { processingState: "FAILED" },
      { processingState: "INVALID" },
      { expired: true },
      { internalBuildState: "MISSING_EXPORT_COMPLIANCE" },
      { internalBuildState: "PROCESSING_EXCEPTION" },
      { internalBuildState: "EXPIRED" },
    ]) {
      expect(judgeBuild(build(bad)).state, JSON.stringify(bad)).toBe("failed");
    }
  });

  it("日志行写出处理状态、内部测试状态、是否过期和出口合规", () => {
    expect(describeBuild(build({ internalBuildState: "MISSING_EXPORT_COMPLIANCE" }))).toBe(
      "ASC_BUILD 473 uploaded=2026-12-09T01:20:11-08:00 processing=VALID internal=MISSING_EXPORT_COMPLIANCE expired=false nonExemptEncryption=false",
    );
  });
});
