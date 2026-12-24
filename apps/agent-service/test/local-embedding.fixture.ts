import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JINA_V5_SMALL_INT8_PROFILE } from "@himawari-agent/application";
import {
  LOCAL_ONNX_MANIFEST_FILE,
  LOCAL_ONNX_MANIFEST_SCHEMA,
  LOCAL_ONNX_REQUIRED_FILES,
  type LocalOnnxLoader,
  localOnnxArtifactDirectory,
} from "@himawari-agent/platform-node";

export const LOCAL_EMBEDDING_MODEL = JINA_V5_SMALL_INT8_PROFILE.model;
export const LOCAL_EMBEDDING_DIMENSIONS = 1024;

const SMALL_MODEL = fileURLToPath(
  new URL("../../../test/fixtures/local-onnx-embedding/", import.meta.url),
);
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

export async function installLocalEmbeddingModel(stateRoot: string): Promise<string> {
  await mkdir(stateRoot, { recursive: true });
  const staging = await mkdtemp(path.join(stateRoot, "embedding-staging-"));
  const files: Record<string, string> = {};
  for (const name of LOCAL_ONNX_REQUIRED_FILES) {
    await copyFile(path.join(SMALL_MODEL, name), path.join(staging, name));
    files[name] = sha256(await readFile(path.join(staging, name)));
  }
  const manifest = `${JSON.stringify({
    schema: LOCAL_ONNX_MANIFEST_SCHEMA,
    model: LOCAL_EMBEDDING_MODEL,
    dimensions: LOCAL_EMBEDDING_DIMENSIONS,
    files,
  })}\n`;
  await writeFile(path.join(staging, LOCAL_ONNX_MANIFEST_FILE), manifest);
  const artifactSha256 = sha256(manifest);
  const directory = localOnnxArtifactDirectory(stateRoot, LOCAL_EMBEDDING_MODEL, artifactSha256);
  await mkdir(path.dirname(directory), { recursive: true });
  await rename(staging, directory);
  return artifactSha256;
}

export function localEmbeddingDescriptor(artifactSha256 = "a".repeat(64)) {
  return {
    ref: "model-embedding",
    role: "embedding" as const,
    provider: "local-onnx",
    model: LOCAL_EMBEDDING_MODEL,
    version: "fixture-1",
    capabilities: ["embedding"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    dimensions: LOCAL_EMBEDDING_DIMENSIONS,
    disclosure: "local_only" as const,
    secretRef: null,
    artifactSha256,
  };
}

export function embeddingLoaderFor(
  vectorOf: (text: string) => readonly number[] | Promise<readonly number[]>,
): LocalOnnxLoader {
  return async () => {
    const texts: string[] = [];
    return {
      tokenize: (text) => [texts.push(text) - 1],
      run: async ([index]) => Float32Array.from(await vectorOf(texts[index ?? 0] ?? "")),
      close: async () => {},
    };
  };
}

export function localEmbeddingResponse(vector = Array.from({ length: 1024 }, () => 0.1)) {
  return {
    model: LOCAL_EMBEDDING_MODEL,
    data: [{ index: 0, embedding: vector }],
    usage: { prompt_tokens: 8, total_tokens: 8, cost: 0 },
    providerMetadata: { local: { runtime: "onnxruntime-node" } },
  };
}
