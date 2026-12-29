import { Worker } from "node:worker_threads";
import type { DataPackProgress, DataPackSummary } from "./build-data-pack.js";
import {
  type DataPackCalls,
  type DataPackWorkerData,
  type FromDataPackWorker,
  stableCodeOf,
  type ToDataPackWorker,
} from "./data-pack-messages.js";

export interface RunDataPackInput extends DataPackWorkerData {
  readonly calls: DataPackCalls;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: DataPackProgress) => void;
}

export async function runDataPack(input: RunDataPackInput): Promise<DataPackSummary> {
  const { calls, signal, onProgress, ...workerData } = input;
  signal.throwIfAborted();
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const worker = new Worker(new URL(`./data-pack-worker.${extension}`, import.meta.url), {
    workerData: workerData satisfies DataPackWorkerData,
  });
  const answer = async (call: Extract<FromDataPackWorker, { readonly kind: "call" }>) => {
    let reply: ToDataPackWorker;
    try {
      const value = await (calls[call.name] as (value: unknown) => Promise<unknown>)(call.input);
      reply = { id: call.id, ok: true, value };
    } catch (error) {
      reply = { id: call.id, ok: false, code: stableCodeOf(error, "READ_FAILED") };
    }
    worker.postMessage(reply);
  };
  try {
    return await new Promise<DataPackSummary>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      worker.on("message", (message: FromDataPackWorker) => {
        if (message.kind === "call") void answer(message);
        else if (message.kind === "progress") onProgress(message.progress);
        else if (message.kind === "done") resolve(message.summary);
        else reject(new Error(message.code));
      });
      worker.on("error", reject);
      worker.on("exit", () => reject(new Error("DATA_EXPORT_WORKER_EXITED")));
    });
  } finally {
    await worker.terminate();
  }
}
