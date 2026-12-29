import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

const startupStage = (stage) =>
  process.stdout.write(`${JSON.stringify({ event: "test.startup", stage })}\n`);
startupStage("imports_started");
const root = process.env.HIMAWARI_TEST_RUNTIME_ROOT;
if (!root) throw new Error("INSTALLED_RUNTIME_REQUIRED");
const loadPackage = (name) =>
  import(pathToFileURL(path.join(root, "node_modules", name, "dist/index.js")).href);
const [agent, platform] = await Promise.all([
  loadPackage("@himawari-agent/agent-service"),
  loadPackage("@himawari-agent/platform-node"),
]);
startupStage("imports_completed");

const sources = {
  provider: new platform.RestrictedProviderSecretSource(process.env.HIMAWARI_TEST_SECRET_DIRECTORY),
  keys: new platform.RestrictedSecretFileSource(process.env.HIMAWARI_TEST_SECRET_DIRECTORY),
};
const providerUrl = process.env.HIMAWARI_TEST_MODEL_URL;
if (!providerUrl?.startsWith("http://127.0.0.1:")) throw new Error("LOCAL_PROVIDER_REQUIRED");
const embeddingUrl = process.env.HIMAWARI_TEST_EMBEDDING_URL ?? providerUrl;
if (!embeddingUrl.startsWith("http://127.0.0.1:")) throw new Error("LOCAL_EMBEDDING_REQUIRED");
const githubUrl = process.env.HIMAWARI_TEST_GITHUB_URL;
if (githubUrl) {
  if (!githubUrl.startsWith("http://127.0.0.1:")) throw new Error("LOCAL_GITHUB_GATEWAY_REQUIRED");
  const throughNetwork = globalThis.fetch;
  globalThis.fetch = (target, init) =>
    throughNetwork(
      typeof target === "string" && target.startsWith(`${platform.GITHUB_API_ORIGIN}/`)
        ? `${githubUrl}${target.slice(platform.GITHUB_API_ORIGIN.length)}`
        : target,
      init,
    );
}
const localEmbeddingLoader = (configuration) => async () => {
  const { model, dimensions } = configuration.modelDescriptors.find(
    ({ role }) => role === "embedding",
  );
  const inputs = [];
  return {
    tokenize: (input) => [inputs.push(input) - 1],
    run: async ([index]) => {
      const response = await fetch(`${embeddingUrl}/embeddings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, input: inputs[index], dimensions }),
      });
      if (!response.ok) throw new Error(`LOCAL_EMBEDDING_HTTP_${response.status}`);
      return Float32Array.from((await response.json()).data[0].embedding);
    },
    close: async () => {},
  };
};
const output = {
  write: (data) => {
    process.stdout.write(data);
    const line = String(data)
      .split("\n")
      .find((candidate) => candidate.includes('"event":"service.ready"'));
    if (line) {
      const diagnostic = JSON.parse(line);
      process.stdout.write(
        `HIMAWARI_PRODUCTION_HTTP_READY ${JSON.stringify({ address: `http://127.0.0.1:${diagnostic.listenPort}` })}\n`,
      );
    }
    return true;
  },
};
startupStage("service_starting");
process.exitCode = await agent.runAgentService(process.argv.slice(2), output, process.stderr, {
  secretSources: sources,
  modelCompositionFactory: async ({ configuration, repository }) => {
    startupStage("model_composition");
    const clock = { now: () => new Date().toISOString() };
    const ids = { next: (scope) => `${scope}:${randomUUID()}` };
    const handles = new platform.EphemeralSecretPort({ clock, ids });
    const descriptors = agent.resolveConfiguredModelDescriptorSet(configuration);
    const composition = agent.createProductionModelComposition({
      egress: agent.createProductionModelEgress(configuration, sources),
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      descriptors: descriptors.generation.map((model) => ({
        ...model,
        baseUrl: providerUrl,
      })),
      handles,
      secretSource: sources.provider,
      payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
      protector: new platform.EnvelopePayloadProtector({
        keys: sources.keys,
        activeKey: { keyRef: "payload-kek", kekVersion: "v1", dekVersion: "dek-v1" },
      }),
      ids,
      clock,
      requestTimeoutMs: configuration.deadlines.providerRequestMs,
    });
    return {
      descriptors,
      composition: {
        ...composition,
        close: async () => {
          try {
            await composition.close();
          } finally {
            handles.clear();
          }
        },
      },
    };
  },
  memoryCompositionFactory: async ({ configuration, repository }) => {
    startupStage("memory_composition_started");
    const composition = await agent.createProductionMemoryCompositionFromConfiguration({
      egress: agent.createProductionModelEgress(configuration, sources),
      configuration,
      localRuntime: agent.createProductionLocalEmbeddingRuntime(
        configuration,
        localEmbeddingLoader(configuration),
      ),
      index: repository.memoryIndex(),
      onVectorFailure: agent.retrievalDegradeRecorder({
        ledger: repository.decisionLedger(),
        now: () => new Date().toISOString(),
        onFailure: () => {},
      }),
    });
    startupStage("memory_composition_completed");
    return composition;
  },
});
