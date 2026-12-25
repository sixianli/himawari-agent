import {
  type GovernedActionIntent,
  hostDirectoryGrantStateKey,
  type ProductConfiguration,
  type RunArtifactKey,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { createThreadId } from "@himawari-agent/domain";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { configuredModelDisclosureIdentity } from "../../apps/agent-service/src/production-model-disclosure.ts";
import {
  AGENT_ID,
  capability,
  grantApproval,
  OWNER_ID,
  openSandboxJournal,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
  T2,
} from "./sqlite-capability-invocation-fixture.ts";

export async function codingAuthorizationScope(operation: "read" | "write") {
  const f = await openSandboxJournal(false, [], true);
  const declaration = capability().declaration;
  const directory = {
    ...f.directoryGrant,
    disclosure: "model" as const,
    operations: ["read", "create", "update"] as const,
  };
  f.database
    .prepare(
      "INSERT INTO product_state_records (key,owner_id,agent_id,revision,value_json,updated_at) VALUES (?,?,?,1,?,?)",
    )
    .run(
      hostDirectoryGrantStateKey(directory.id),
      OWNER_ID,
      AGENT_ID,
      JSON.stringify(directory),
      T1,
    );
  f.database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot: f.resource.stateRoot,
    minimumFreeBytes: 0,
    now: () => T1,
  });
  const model: ProductConfiguration["modelDescriptors"][number] = {
    ref: "model-fixture",
    role: "primary",
    provider: "deterministic",
    model: "fixture",
    version: "1",
    disclosure: "local_only",
    secretRef: null,
    capabilities: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    priority: 1,
    name: "Fixture",
    api: "openai-completions",
    reasoning: false,
    input: ["text"],
    contextWindow: 8192,
    maxTokens: 1024,
  };
  const threadId = createThreadId(f.plan.identity.threadId ?? "");
  const intent: GovernedActionIntent = {
    ...grantApproval().intentSnapshot,
    contractVersion: "authorization.v2",
    capabilityVersion: declaration.version,
    threadId,
    actionKind: "READ",
    operation,
    targets: [
      { type: "directory-grant", ref: directory.id },
      { type: "host", ref: directory.hostId },
    ],
    resourceRefs: [directory.id],
    disclosure: "named_recipients",
    recipients: [configuredModelDisclosureIdentity(model)],
    credentialOrAccessChange: false,
    expiresAt: T2,
    modelClassification: { actionKind: "READ", suggestedRisk: "LOW", reasonCode: "fixture" },
    deterministicFacts: [],
    finalRisk: "LOW",
  };
  const call: RuntimeToolInvocation = {
    runId: RUN_ID,
    toolCallId: `tool-${operation}`,
    capabilityRef: `${declaration.ref}.${operation}`,
    capabilityHandleRef: null,
    arguments: {},
    dataClassification: "private",
    executionDeadlineAt: T2,
    context: {
      threadId,
      modelRef: model.ref,
      executionLease: f.plan.executionLease as NonNullable<
        RuntimeToolInvocation["context"]
      >["executionLease"],
    },
  };
  let payloads = 0;
  const persist = async (operationKey: string, value: unknown) =>
    repository.runPayloadArtifactPort(OWNER_ID, AGENT_ID, SERVICE_AUTHORITY).commit({
      runId: RUN_ID,
      purpose: "trace",
      operationKey: operationKey as RunArtifactKey,
      payload: await f.protector.protect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        ref: `scope-test:${++payloads}`,
        dataClassification: "private",
        contentType: "application/json",
        plaintext: Buffer.from(JSON.stringify(value)),
        createdAt: T1,
      }),
    });
  return {
    repository,
    databasePath: `${f.resource.stateRoot}/product.sqlite`,
    directory,
    capabilityRef: declaration.ref,
    capabilityVersion: declaration.version,
    model,
    intent,
    call,
    persist,
    close: async () => {
      await repository.close();
      await f.close();
    },
  };
}
