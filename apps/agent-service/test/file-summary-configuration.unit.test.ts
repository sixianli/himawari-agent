import { mkdtemp, readFile, rm } from "node:fs/promises";
import { embeddingQueryText, JINA_V5_SMALL_INT8_PROFILE } from "@himawari-agent/application";
import { parseProductConfiguration } from "@himawari-agent/platform-node";
import {
  admissionCostForConfiguredPiModel,
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
} from "@himawari-agent/runtime-pi";
import { inMemoryMemoryIndex, testModelEgress } from "@himawari-agent/testing";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { describe, expect, it, vi } from "vitest";
import {
  createProductionLocalEmbeddingRuntime,
  createProductionMemoryCompositionFromConfiguration,
} from "../src/production-memory-composition.js";
import { resolveConfiguredModelDescriptorSet } from "../src/production-model-composition.js";
import { embeddingAdmissionDescriptor } from "../src/production-run-memory.js";
import {
  embeddingLoaderFor,
  installLocalEmbeddingModel,
  LOCAL_EMBEDDING_DIMENSIONS,
} from "./local-embedding.fixture.js";

const fixture = new URL("../../../test/integration/fixtures/file-summary/", import.meta.url);

async function configuration() {
  return parseProductConfiguration(
    JSON.parse(await readFile(new URL("configuration.json", fixture), "utf8")),
    "2026-09-07T00:00:00.000Z",
  );
}

describe("file summary qualification configuration", () => {
  it("accepts routing references without granting authority and rejects expanded route fields", async () => {
    const raw = JSON.parse(await readFile(new URL("configuration.json", fixture), "utf8"));
    const fileRead = {
      hostId: "mac:test",
      workerInstanceId: "worker:test",
      grantId: "directory:test",
      capabilityRef: "file:test",
      capabilityVersion: "1.0.0",
      maximumBytes: 4096,
    };
    raw.runPolicy.fileRead = fileRead;
    expect(parseProductConfiguration(raw, "2026-09-07T00:00:00.000Z").runPolicy?.fileRead).toEqual(
      fileRead,
    );
    for (const changed of [
      { ...fileRead, approved: true },
      { ...fileRead, maximumBytes: 49153 },
      { ...fileRead, maximumBytes: 0 },
    ]) {
      raw.runPolicy.fileRead = changed;
      expect(() => parseProductConfiguration(raw, "2026-09-07T00:00:00.000Z")).toThrow();
    }
  });

  it("registers the configured generation models in real Pi without resolving credentials", async () => {
    const config = await configuration();
    const descriptors = resolveConfiguredModelDescriptorSet(config);
    const generation = descriptors.generation.filter(
      (descriptor): descriptor is ConfiguredPiModelDescriptor =>
        descriptor.api === "openai-completions",
    );
    const resolve = vi.fn(async () => {
      throw new Error("offline preparation must not read a provider credential");
    });
    const bindings = new ConfiguredPiModelBindingPort({
      descriptors: generation,
      secretSource: { productionSuitable: true, resolve },
    });
    try {
      for (const descriptor of generation) {
        const binding = await bindings.resolve(descriptor.ref);
        expect(binding.model.id).toBe(descriptor.model);
        expect(binding.model.baseUrl).toBe("http://127.0.0.1:3425/v1");
        expect(binding.model.maxTokens).toBe(2048);
      }
      expect(resolve).not.toHaveBeenCalled();
    } finally {
      await bindings.close();
    }
  });

  it("prices generation and embedding reservations for usage accounting", async () => {
    const config = await configuration();
    const descriptors = resolveConfiguredModelDescriptorSet(config);
    const generationDescriptors = descriptors.generation.filter(
      (descriptor): descriptor is ConfiguredPiModelDescriptor =>
        descriptor.api === "openai-completions",
    );
    const embedding = embeddingAdmissionDescriptor(config);
    const generation = Math.max(
      ...generationDescriptors.map(
        (descriptor) => admissionCostForConfiguredPiModel(descriptor).estimatedCostMicros,
      ),
    );
    expect(embedding.estimatedCostMicros).toBe(0);
    expect(generation).toBeGreaterThan(0);
    expect("budgets" in config).toBe(false);
    expect(embedding.secretRequirement).toBeNull();
    expect(descriptors.embedding.dimensions).toBe(config.memory.dimensions);
    expect(config.memory.storagePath.startsWith(`${config.stateRoot}/`)).toBe(true);
  });

  it("rejects a vector dimension mismatch before model composition", async () => {
    const config = await configuration();
    expect(() =>
      resolveConfiguredModelDescriptorSet({
        ...config,
        memory: { ...config.memory, dimensions: 512 },
      }),
    ).toThrow("MODEL_EMBEDDING_DIMENSIONS_MISMATCH");
  });

  it("passes the candidate embedding identity and dimensions through the production memory engine", async () => {
    const config = await configuration();
    const stateRoot = await mkdtemp(`${testTemporaryRoot()}/hma-config-`);
    const embedded: string[] = [];
    try {
      const artifactSha256 = await installLocalEmbeddingModel(stateRoot);
      const installed = {
        ...config,
        stateRoot,
        memory: { ...config.memory, storagePath: `${stateRoot}/data/memory` },
        modelDescriptors: config.modelDescriptors.map((descriptor) =>
          descriptor.role === "embedding" ? { ...descriptor, artifactSha256 } : descriptor,
        ),
      };
      const memory = await createProductionMemoryCompositionFromConfiguration({
        onVectorFailure: () => {},
        egress: testModelEgress(),
        configuration: installed,
        localRuntime: createProductionLocalEmbeddingRuntime(
          installed,
          embeddingLoaderFor((text) => {
            embedded.push(text);
            return Array.from({ length: LOCAL_EMBEDDING_DIMENSIONS }, () => 1);
          }),
        ),
        index: inMemoryMemoryIndex(),
      });
      memory.bindEmbeddingBoundary((_request, send) => send(), 1000);
      await memory.localRuntime.start();
      await memory.projection.search({
        ownerId: config.ownerId,
        agentId: config.agentId,
        query: "图书角",
        limit: 1,
      });
      expect(embedded).toEqual([embeddingQueryText(JINA_V5_SMALL_INT8_PROFILE, "图书角")]);
      await memory.close();
    } finally {
      await rm(stateRoot, { recursive: true, force: true });
    }
  });

  it("carries memory.retrieval settings and the unknown-relevance report into the memory engine", async () => {
    const config = await configuration();
    const stateRoot = await mkdtemp(`${testTemporaryRoot()}/hma-config-`);
    const index = inMemoryMemoryIndex();
    const unknown = vi.fn();
    try {
      const memory = await createProductionMemoryCompositionFromConfiguration({
        egress: testModelEgress(),
        configuration: {
          ...config,
          stateRoot,
          memory: {
            ...config.memory,
            storagePath: `${stateRoot}/data/memory`,
            retrieval: { keywordWeight: 0.2, cutoffMargin: 0.1, dedupeSameSource: false },
          },
        },
        index: {
          ...index,
          search: async () => ({
            vector: [],
            lexical: [
              {
                memoryId: "memory-without-vector" as never,
                revision: 1,
                importancePermille: 500,
                confidencePermille: 1000,
                updatedAt: "2026-11-11T00:00:00.000Z",
                lastUsedAt: null,
                signal: 1,
                startsAt: "2026-11-11T00:00:00.000Z",
                endsAt: null,
                current: true,
              },
            ],
            entity: [],
            vectorEngine: "javascript",
          }),
        },
        onVectorFailure: () => {},
        onRelevanceUnknown: unknown,
      });
      memory.bindEmbeddingBoundary((_request, send) => send(), 1000);
      expect(memory.dedupeSameSource).toBe(false);
      expect(memory.projection.relevance).toEqual({
        keywordWeight: 0.2,
        entityWeight: 0.15,
        cutoffMargin: 0.1,
      });
      const hits = await memory.projection.search({
        ownerId: config.ownerId,
        agentId: config.agentId,
        query: "图书角",
        limit: 1,
        relevanceCutoff: true,
      });
      expect(hits).toHaveLength(1);
      expect(unknown).toHaveBeenCalledWith(1, { ownerId: config.ownerId, agentId: config.agentId });
      await memory.close();
    } finally {
      await rm(stateRoot, { recursive: true, force: true });
    }
  });

  it("keeps the answer facts in the file and out of the system instruction", async () => {
    const config = await configuration();
    const content = await readFile(new URL("project-brief.txt", fixture), "utf8");
    expect(Buffer.byteLength(content)).toBeLessThan(4096);
    for (const fact of ["向日葵-海盐-4827", "37", "25", "12", "不采购新书"]) {
      expect(content).toContain(fact);
      expect(JSON.stringify(config.runPolicy)).not.toContain(fact);
    }
  });
});
