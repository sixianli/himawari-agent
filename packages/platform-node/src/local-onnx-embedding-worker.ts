import { parentPort, workerData } from "node:worker_threads";
import type { EmbeddingProfile } from "@himawari-agent/application";
import {
  type LocalOnnxLoader,
  type LocalOnnxModel,
  loadOnnxRuntimeModel,
} from "./local-onnx-runtime-model.ts";

interface LocalOnnxWorkerData {
  readonly directory: string;
  readonly profile: EmbeddingProfile;
  readonly dimensions: number;
  readonly threads: number;
  readonly loaderModule?: string;
}

type WorkerRequest =
  | { readonly id: number; readonly op: "tokenize"; readonly text: string }
  | { readonly id: number; readonly op: "run"; readonly ids: readonly number[] }
  | { readonly id: number; readonly op: "close" };

const port = parentPort;
if (!port) throw new Error("EMBEDDING_LOCAL_WORKER_REQUIRES_PARENT");
const input = workerData as LocalOnnxWorkerData;

function errorCode(error: unknown, fallback: string): string {
  const code = error instanceof Error ? (error.message.split(" ")[0] ?? "") : "";
  return /^[A-Z][A-Z0-9_]{0,127}$/u.test(code) ? code : fallback;
}

async function loaderFor(data: LocalOnnxWorkerData): Promise<LocalOnnxLoader> {
  if (data.loaderModule === undefined) return loadOnnxRuntimeModel;
  const module = (await import(data.loaderModule)) as { readonly load: LocalOnnxLoader };
  return module.load;
}

let model: LocalOnnxModel | undefined;
try {
  model = await (await loaderFor(input))({
    directory: input.directory,
    profile: input.profile,
    dimensions: input.dimensions,
    threads: input.threads,
  });
  port.postMessage({ id: 0, ok: true });
} catch (error) {
  port.postMessage({ id: 0, ok: false, code: errorCode(error, "EMBEDDING_LOCAL_LOAD_FAILED") });
}

port.on("message", async (request: WorkerRequest) => {
  const loaded = model;
  try {
    if (!loaded) throw new Error("EMBEDDING_LOCAL_NOT_READY");
    if (request.op === "tokenize") {
      port.postMessage({
        id: request.id,
        ok: true,
        value: [...(await loaded.tokenize(request.text))],
      });
    } else if (request.op === "run") {
      const vector = await loaded.run(request.ids);
      const copy = new Float32Array(vector);
      port.postMessage({ id: request.id, ok: true, value: copy }, [copy.buffer]);
    } else {
      model = undefined;
      await loaded.close();
      port.postMessage({ id: request.id, ok: true });
    }
  } catch (error) {
    port.postMessage({
      id: request.id,
      ok: false,
      code: errorCode(error, "EMBEDDING_LOCAL_FAILED"),
    });
  }
});
