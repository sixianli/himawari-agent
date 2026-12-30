import type {
  VoiceFrontHostPort,
  VoiceFrontStarted,
  VoiceMachine,
  VoiceSpending,
} from "@himawari-agent/application";
import { type FunctionCall, ModalClient } from "modal";

const MICROS_PER_USD = 1_000_000;
const MIB_PER_GIB = 1024;
const MODAL_TIMEOUT_MS = 20_000;

export interface ModalVoiceHostOptions {
  readonly app: string;
  readonly method: string;
  readonly environment?: string;
  readonly credential: () => Promise<string>;
}

export class ModalVoiceHostFailure extends Error {
  constructor(code: string) {
    super(code);
    this.name = "ModalVoiceHostFailure";
  }
}

export function modalCredential(value: string): { tokenId: string; tokenSecret: string } {
  const [tokenId, tokenSecret, ...rest] = value.trim().split(":");
  if (!tokenId?.startsWith("ak-") || !tokenSecret?.startsWith("as-") || rest.length > 0)
    throw new ModalVoiceHostFailure("MODAL_CREDENTIAL_INVALID");
  return { tokenId, tokenSecret };
}

function usd(value: string | undefined, name: string): number {
  const amount = value === undefined || value.trim() === "" ? Number.NaN : Number(value);
  if (!Number.isFinite(amount)) throw new ModalVoiceHostFailure(`MODAL_AMOUNT_MISSING_${name}`);
  return amount;
}

export function modalHourlyMicros(
  rates: Readonly<Record<string, string>>,
  machine: VoiceMachine,
): number {
  const gpu = usd(rates[`gpu_hour_cost_${machine.gpu.toLowerCase()}`], "GPU");
  const cpu = usd(rates["cpu_hour_cost"], "CPU") * machine.cpu;
  const memory = (usd(rates["mem_gib_hour_cost"], "MEMORY") * machine.memoryMiB) / MIB_PER_GIB;
  return Math.ceil((gpu + cpu + memory) * machine.regionMultiplier * MICROS_PER_USD);
}

function started(call: FunctionCall): VoiceFrontStarted {
  return {
    over: call.get().then(() => undefined),
    stop: () => call.cancel({ terminateContainers: true }),
  };
}

export class ModalVoiceHost implements VoiceFrontHostPort {
  readonly #options: ModalVoiceHostOptions;
  #client: Promise<ModalClient> | null = null;

  constructor(options: ModalVoiceHostOptions) {
    this.#options = options;
  }

  async start(input: Parameters<VoiceFrontHostPort["start"]>[0]) {
    const { app, method, environment } = this.#options;
    const client = await this.#connected();
    const front = await client.cls.fromName(
      app,
      input.className,
      environment ? { environment } : {},
    );
    const instance = await front.instance();
    return started(await instance.method(method).spawn([input.url, input.ticket]));
  }

  async spending(since: string): Promise<VoiceSpending> {
    const { cpClient } = await this.#connected();
    const month = await cpClient.workspaceBillingSummary({ startTimestamp: new Date(since) });
    return {
      meteredMicros: Math.ceil(usd(month.meteredCost, "METERED") * MICROS_PER_USD),
      billedMicros: Math.ceil(usd(month.billedCost, "BILLED") * MICROS_PER_USD),
    };
  }

  async hourlyMicros(machine: VoiceMachine): Promise<number> {
    const { cpClient } = await this.#connected();
    return modalHourlyMicros((await cpClient.workspaceBillingRates({})).rates, machine);
  }

  async close(): Promise<void> {
    const client = await this.#client?.catch(() => null);
    this.#client = null;
    client?.close();
  }

  #connected(): Promise<ModalClient> {
    this.#client ??= this.#options.credential().then(
      (credential) =>
        new ModalClient({
          ...modalCredential(credential),
          timeoutMs: MODAL_TIMEOUT_MS,
          logLevel: "error",
        }),
    );
    this.#client.catch(() => {
      this.#client = null;
    });
    return this.#client;
  }
}

const MACHINE_NUMBERS = ["cpu", "memoryMiB", "regionMultiplier", "idleSeconds"] as const;

export function readVoiceMachine(frame: string | Uint8Array): VoiceMachine | null {
  if (typeof frame !== "string") return null;
  let message: unknown;
  try {
    message = JSON.parse(frame);
  } catch {
    return null;
  }
  if (message === null || typeof message !== "object") return null;
  const fields = message as Readonly<Record<string, unknown>>;
  if (fields["type"] !== "machine" || typeof fields["gpu"] !== "string") return null;
  const numbers = MACHINE_NUMBERS.map((name) => fields[name]);
  if (numbers.some((value) => typeof value !== "number" || !Number.isFinite(value) || value < 0))
    return null;
  const [cpu, memoryMiB, regionMultiplier, idleSeconds] = numbers as [
    number,
    number,
    number,
    number,
  ];
  return { gpu: fields["gpu"], cpu, memoryMiB, regionMultiplier, idleSeconds };
}
