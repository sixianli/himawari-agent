import { describe, expect, it } from "vitest";
import {
  assertCpuMatchesProduction,
  int8Saturates,
} from "../integration/memory-retrieval-eval/gate.ts";

const EPYC_7763 = "flags\t\t: fpu sse4_2 avx avx2 fma bmi2 sha_ni vaes vpclmulqdq";
const XEON_VNNI = "flags\t\t: fpu sse4_2 avx avx2 avx512f avx512_vnni avx_vnni";

describe("记忆检索门槛只在和生产一样不饱和的机器上跑", () => {
  it("没有 VNNI 的 x64 机器会饱和", () => {
    expect(int8Saturates("x64", EPYC_7763)).toBe(true);
    expect(() => assertCpuMatchesProduction("x64", () => EPYC_7763)).toThrow(
      "MEMORY_GATE_CPU_SATURATES",
    );
  });

  it("带 VNNI 的 x64 和 ARM 都照常跑", () => {
    expect(int8Saturates("x64", XEON_VNNI)).toBe(false);
    expect(() => assertCpuMatchesProduction("x64", () => XEON_VNNI)).not.toThrow();
    expect(() =>
      assertCpuMatchesProduction("arm64", () => {
        throw new Error("ARM 上不该读 cpuinfo");
      }),
    ).not.toThrow();
  });

  it("读不到 cpuinfo 的 x64 机器按会饱和处理", () => {
    expect(() =>
      assertCpuMatchesProduction("x64", () => {
        throw new Error("ENOENT");
      }),
    ).toThrow("MEMORY_GATE_CPU_SATURATES");
  });
});
