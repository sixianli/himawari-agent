import { createHash, createHmac } from "node:crypto";
import type {
  ConfiguredCompletionsGenerationModelDescriptor,
  SessionDeviceStatePort,
} from "@himawari-agent/application";
import {
  BrowserTextPayloadReader,
  BrowserThreadFiles,
  RuntimeHealthModel,
  ScopedThreadSearchTokenizer,
} from "@himawari-agent/platform-node";
import type { HttpContext } from "./http-context.js";
import { productionChatFiles } from "./production-chat-files.js";
import { ProductionHttpPayloadAdmission } from "./production-http-composition.js";
import { configuredWorkspaceGrant } from "./production-run-policy.js";

export interface ThreadFilesNeeds {
  readonly sessionsState: SessionDeviceStatePort;
  readonly chatModel: ConfiguredCompletionsGenerationModelDescriptor | undefined;
  readonly searchKeyMaterial: Uint8Array<ArrayBufferLike>;
}

export function openThreadFiles(
  http: HttpContext,
  { sessionsState, chatModel, searchKeyMaterial }: ThreadFilesNeeds,
) {
  const { ownerId, agentId, repository, payloadProtector, clock, configuration, options, now } =
    http;
  const payloadAdmission = new ProductionHttpPayloadAdmission({
    ownerId,
    agentId,
    sessions: sessionsState,
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    clock,
  });
  const payloadRead = new BrowserTextPayloadReader({
    payloads: () => repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
  });
  const chatFiles = productionChatFiles({
    stateRoot: configuration.stateRoot,
    ownerId,
    agentId,
    threads: repository.threadRepository(),
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    admission: payloadAdmission,
    ...(options.computer ? { computer: options.computer } : {}),
    grant: configuredWorkspaceGrant(configuration, repository, { now: clock }),
    contextWindow: chatModel && "contextWindow" in chatModel ? chatModel.contextWindow : undefined,
    now,
  });
  const files = new BrowserThreadFiles({
    ownerId,
    agentId,
    store: repository.threadArtifacts(),
    payloads: () => repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
  });
  const searchKey = createHmac("sha256", searchKeyMaterial)
    .update("himawari.search.key.v2")
    .digest();
  const searchTokenizer = new ScopedThreadSearchTokenizer({
    keys: { resolve: async () => searchKey },
    projectionVersion: `thread-search-v2:${createHash("sha256").update(searchKey).digest("hex").slice(0, 24)}`,
  });
  const health = options.health ?? new RuntimeHealthModel({ publicMode: true, now: clock });
  const memoryPayloads = repository.payloadStore(ownerId, agentId);
  return {
    memoryPayloads,
    chatFiles,
    payloadAdmission,
    searchTokenizer,
    health,
    payloadRead,
    files,
  };
}
