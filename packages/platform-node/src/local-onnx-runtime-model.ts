import { readFile } from "node:fs/promises";
import path from "node:path";
import type { EmbeddingProfile } from "@himawari-agent/application";

export interface LocalOnnxModel {
  tokenize(text: string): readonly number[] | Promise<readonly number[]>;
  run(ids: readonly number[]): Promise<Float32Array>;
  interrupt?(): Promise<void>;
  close(): Promise<void>;
}

export type LocalOnnxLoader = (input: {
  readonly directory: string;
  readonly profile: EmbeddingProfile;
  readonly dimensions: number;
  readonly threads: number;
}) => Promise<LocalOnnxModel>;

export const loadOnnxRuntimeModel: LocalOnnxLoader = async ({
  directory,
  profile,
  dimensions,
  threads,
}) => {
  const [ort, { Tokenizer }] = await Promise.all([
    import("onnxruntime-node"),
    import("@huggingface/tokenizers"),
  ]);
  const tokenizer = new Tokenizer(
    JSON.parse(await readFile(path.join(directory, "tokenizer.json"), "utf8")),
    JSON.parse(await readFile(path.join(directory, "tokenizer_config.json"), "utf8")),
  );
  const session = await ort.InferenceSession.create(path.join(directory, "model.onnx"), {
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    executionMode: "sequential",
    graphOptimizationLevel: "all",
  });
  const output =
    profile.pooling === "last_token" ? "last_hidden_state" : ("sentence_embedding" as const);
  if (!session.outputNames.includes(output)) throw new Error("EMBEDDING_MODEL_OUTPUT_MISSING");
  return {
    tokenize: (text) => tokenizer.encode(text).ids,
    async run(ids) {
      const length = ids.length;
      const feeds: Record<string, InstanceType<typeof ort.Tensor>> = {};
      for (const name of session.inputNames) {
        const values =
          name === "input_ids"
            ? ids
            : name === "attention_mask"
              ? ids.map(() => 1)
              : name === "position_ids"
                ? ids.map((_, index) => index)
                : null;
        if (values === null) throw new Error("EMBEDDING_MODEL_INPUT_UNSUPPORTED");
        feeds[name] = new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [1, length]);
      }
      const result = await session.run(feeds, [output]);
      const tensor = result[output];
      if (!tensor || !(tensor.data instanceof Float32Array))
        throw new Error("EMBEDDING_MODEL_OUTPUT_INVALID");
      const width = tensor.dims.at(-1);
      if (width !== dimensions) throw new Error("EMBEDDING_MODEL_DIMENSIONS_MISMATCH");
      const offset = profile.pooling === "last_token" ? (length - 1) * dimensions : 0;
      return tensor.data.slice(offset, offset + dimensions);
    },
    close: () => session.release(),
  };
};
