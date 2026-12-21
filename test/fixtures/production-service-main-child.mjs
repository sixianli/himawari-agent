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
if (!providerUrl?.startsWith("https://127.0.0.1:")) throw new Error("LOCAL_PROVIDER_REQUIRED");
const magpieUrl = process.env.HIMAWARI_TEST_MAGPIE_URL;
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
    if (descriptors.generation.some((model) => model.provider === "magpie") && !magpieUrl)
      throw new Error("LOCAL_MAGPIE_REQUIRED");
    const composition = agent.createProductionModelComposition({
      egress: agent.createProductionModelEgress(configuration, sources),
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      descriptors: descriptors.generation.map((model) => ({
        ...model,
        baseUrl: model.provider === "magpie" ? magpieUrl : providerUrl,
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
    const gatewayUrl = "https://ai-gateway.vercel.sh/v1";
    const composition = await agent.createProductionMemoryCompositionFromConfiguration({
      egress: agent.createProductionModelEgress(configuration, sources),
      configuration,
      secretSource: sources.provider,
      index: repository.memoryIndex(),
      onVectorFailure: agent.retrievalDegradeRecorder({
        ledger: repository.decisionLedger(),
        now: () => new Date().toISOString(),
        onFailure: () => {},
      }),
      fetch: (url, init) =>
        fetch(
          String(url).startsWith(gatewayUrl)
            ? `${providerUrl}${String(url).slice(gatewayUrl.length)}`
            : url,
          init,
        ),
    });
    startupStage("memory_composition_completed");
    return composition;
  },
});
