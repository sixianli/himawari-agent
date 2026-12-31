import { describe, expect, it } from "vitest";
import { PhoneVoiceUsedUp, phoneVoiceFits, type VoiceMachine } from "../src/index.js";

const SMALL: VoiceMachine = {
  gpu: "L4",
  cpu: 4,
  memoryMiB: 24_576,
  regionMultiplier: 1,
  idleSeconds: 0,
};
const HOURLY: Readonly<Record<string, number>> = { L4: 900_000, A10G: 1_800_000 };

function fits(
  meteredMicros: number,
  billedMicros = 0,
  machines = [SMALL, { ...SMALL, gpu: "A10G" }],
) {
  const since: string[] = [];
  const answer = phoneVoiceFits({
    host: {
      spending: async (from) => {
        since.push(from);
        return { meteredMicros, billedMicros };
      },
      hourlyMicros: async ({ gpu }) => HOURLY[gpu] ?? 0,
    },
    machines,
    creditMicros: 10_000_000,
    mostSecondsACall: 1_200,
    clock: { now: () => "2026-12-24T03:00:00.000Z" },
  });
  return { answer, since };
}

describe("phoneVoiceFits", () => {
  it("[ADR-0402] lets a call start when even the dearest machine stays inside the free credit", async () => {
    const { answer, since } = fits(9_400_000);
    await expect(answer).resolves.toBeUndefined();
    expect(since).toEqual(["2026-12-01T00:00:00.000Z"]);
  });

  it.each([
    { name: "the dearest machine would go over it", metered: 9_400_001, billed: 0 },
    { name: "the owner already pays himself", metered: 0, billed: 1 },
  ])("[ADR-0402] refuses when $name", async ({ metered, billed }) => {
    await expect(fits(metered, billed).answer).rejects.toBeInstanceOf(PhoneVoiceUsedUp);
  });

  it("does not take an empty list of machines for a free call", async () => {
    await expect(fits(0, 0, []).answer).rejects.toThrow("PHONE_VOICE_MACHINE_MISSING");
  });
});
