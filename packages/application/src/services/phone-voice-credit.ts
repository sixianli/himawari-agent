import { PhoneVoiceUsedUp } from "../ports/phone-call.js";
import type { ClockPort } from "../ports/system.js";
import type { VoiceFrontHostPort, VoiceMachine } from "../ports/voice-credit.js";
import { voiceMonth } from "./voice-credit.js";

const SECONDS_PER_HOUR = 3600;

export interface PhoneVoiceCreditOptions {
  readonly host: Pick<VoiceFrontHostPort, "spending" | "hourlyMicros">;
  readonly machines: readonly VoiceMachine[];
  readonly creditMicros: number;
  readonly mostSecondsACall: number;
  readonly clock: ClockPort;
}

export async function phoneVoiceFits(options: PhoneVoiceCreditOptions): Promise<void> {
  const { host, machines, creditMicros, mostSecondsACall, clock } = options;
  const [{ meteredMicros, billedMicros }, ...prices] = await Promise.all([
    host.spending(voiceMonth(clock.now()).start),
    ...machines.map(async (machine) => {
      const hourly = await host.hourlyMicros(machine);
      return Math.ceil(((mostSecondsACall + machine.idleSeconds) / SECONDS_PER_HOUR) * hourly);
    }),
  ]);
  if (prices.length === 0) throw new Error("PHONE_VOICE_MACHINE_MISSING");
  if (billedMicros > 0 || meteredMicros + Math.max(...prices) > creditMicros)
    throw new PhoneVoiceUsedUp();
}
