import { parentPort, workerData } from "node:worker_threads";
import { createDataExportTextPolicy } from "@himawari-agent/platform-node/export-text-policy";
import { buildDataPack, type DataPackProgress } from "./build-data-pack.ts";
import {
  type DataPackCallName,
  type DataPackCalls,
  type DataPackWorkerData,
  type FromDataPackWorker,
  stableCodeOf,
  type ToDataPackWorker,
} from "./data-pack-messages.ts";

const PROGRESS_INTERVAL_MS = 200;

if (parentPort) {
  const port = parentPort;
  const input = workerData as DataPackWorkerData;
  const waiting = new Map<
    number,
    { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void }
  >();
  let calls = 0;
  const post = (message: FromDataPackWorker) => port.postMessage(message);
  let latest: DataPackProgress | null = null;
  let resting: NodeJS.Timeout | null = null;
  const flush = () => {
    if (latest) post({ kind: "progress", progress: latest });
    resting = latest ? setTimeout(flush, PROGRESS_INTERVAL_MS) : null;
    latest = null;
  };
  port.on("message", (reply: ToDataPackWorker) => {
    const call = waiting.get(reply.id);
    waiting.delete(reply.id);
    if (reply.ok) call?.resolve(reply.value);
    else call?.reject(new Error(reply.code));
  });
  const ask = <Name extends DataPackCallName>(name: Name) =>
    ((value: unknown) =>
      new Promise((resolve, reject) => {
        calls += 1;
        waiting.set(calls, { resolve, reject });
        post({ kind: "call", id: calls, name, input: value });
      })) as DataPackCalls[Name];
  try {
    const summary = await buildDataPack({
      databasePath: input.databasePath,
      scope: { ownerId: input.ownerId, agentId: input.agentId },
      policy: createDataExportTextPolicy(),
      ports: {
        protector: { unprotect: ask("unprotect") },
        readPayload: ask("readPayload"),
        openSkill: ask("openSkill"),
        documentText: ask("documentText"),
        copyFromComputer: ask("copyFromComputer"),
      },
      workDirectory: input.workDirectory,
      target: input.target,
      now: () => input.exportedAt,
      onProgress: (progress) => {
        latest = progress;
        if (!resting) flush();
      },
    });
    post({ kind: "done", summary });
  } catch (error) {
    post({ kind: "failed", code: stableCodeOf(error, "DATA_EXPORT_FAILED") });
  } finally {
    if (resting) clearTimeout(resting);
    port.close();
  }
}
