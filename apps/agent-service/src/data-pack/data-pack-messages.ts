import type { ProductConfiguration } from "@himawari-agent/application";
import type { DataPackPorts, DataPackProgress, DataPackSummary } from "./build-data-pack.js";

export interface DataPackCalls {
  readonly unprotect: DataPackPorts["protector"]["unprotect"];
  readonly readPayload: DataPackPorts["readPayload"];
  readonly openSkill: DataPackPorts["openSkill"];
  readonly documentText: DataPackPorts["documentText"];
  readonly copyFromComputer: DataPackPorts["copyFromComputer"];
}

export type DataPackCallName = keyof DataPackCalls;

export interface DataPackWorkerData {
  readonly databasePath: string;
  readonly ownerId: ProductConfiguration["ownerId"];
  readonly agentId: ProductConfiguration["agentId"];
  readonly workDirectory: string;
  readonly target: string;
  readonly exportedAt: string;
}

export type FromDataPackWorker =
  | {
      readonly kind: "call";
      readonly id: number;
      readonly name: DataPackCallName;
      readonly input: unknown;
    }
  | { readonly kind: "progress"; readonly progress: DataPackProgress }
  | { readonly kind: "done"; readonly summary: DataPackSummary }
  | { readonly kind: "failed"; readonly code: string };

export type ToDataPackWorker =
  | { readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly id: number; readonly ok: false; readonly code: string };

const STABLE_CODE = /^[A-Z][A-Z0-9_]{2,63}$/u;

export function stableCodeOf(error: unknown, otherwise: string): string {
  if (!(error instanceof Error)) return otherwise;
  if (STABLE_CODE.test(error.message)) return error.message;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" && STABLE_CODE.test(code) ? code : otherwise;
}
