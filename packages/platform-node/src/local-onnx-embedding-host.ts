import type { EmbeddingProfile } from "@himawari-agent/application";
import {
  type LocalOnnxLoader,
  type LocalOnnxModel,
  loadOnnxRuntimeModel,
} from "./local-onnx-runtime-model.ts";

interface LocalOnnxHostSetup {
  readonly op: "load";
  readonly directory: string;
  readonly profile: EmbeddingProfile;
  readonly dimensions: number;
  readonly threads: number;
  readonly loaderModule?: string;
}

type HostRequest =
  | LocalOnnxHostSetup
  | { readonly id: number; readonly op: "tokenize"; readonly text: string }
  | { readonly id: number; readonly op: "run"; readonly ids: readonly number[] }
  | { readonly id: number; readonly op: "close" };

if (!process.send) throw new Error("EMBEDDING_LOCAL_HOST_REQUIRES_PARENT");
const send = (message: unknown) => process.send?.(message, undefined, undefined, () => {});
process.on("disconnect", () => process.exit(0));

function errorCode(error: unknown, fallback: string): string {
  const code = error instanceof Error ? (error.message.split(" ")[0] ?? "") : "";
  return /^[A-Z][A-Z0-9_]{0,127}$/u.test(code) ? code : fallback;
}

async function loaderFor(setup: LocalOnnxHostSetup): Promise<LocalOnnxLoader> {
  if (setup.loaderModule === undefined) return loadOnnxRuntimeModel;
  const module = (await import(setup.loaderModule)) as { readonly load: LocalOnnxLoader };
  return module.load;
}

let model: LocalOnnxModel | undefined;

async function load(setup: LocalOnnxHostSetup) {
  try {
    model = await (await loaderFor(setup))({
      directory: setup.directory,
      profile: setup.profile,
      dimensions: setup.dimensions,
      threads: setup.threads,
    });
    send({ id: 0, ok: true });
  } catch (error) {
    send({ id: 0, ok: false, code: errorCode(error, "EMBEDDING_LOCAL_LOAD_FAILED") });
  }
}

process.on("message", async (request: HostRequest) => {
  if (request.op === "load") return load(request);
  const loaded = model;
  try {
    if (!loaded) throw new Error("EMBEDDING_LOCAL_NOT_READY");
    if (request.op === "tokenize") {
      send({ id: request.id, ok: true, value: [...(await loaded.tokenize(request.text))] });
    } else if (request.op === "run") {
      send({ id: request.id, ok: true, value: new Float32Array(await loaded.run(request.ids)) });
    } else {
      model = undefined;
      await loaded.close();
      send({ id: request.id, ok: true });
    }
  } catch (error) {
    send({ id: request.id, ok: false, code: errorCode(error, "EMBEDDING_LOCAL_FAILED") });
  }
});
