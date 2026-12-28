import { rm } from "node:fs/promises";
import path from "node:path";
import {
  type GovernedActionIntent,
  hostDirectoryGrantStateKey,
  type ProductConfiguration,
  type RunArtifactKey,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { createRunExecutionLeaseId, createThreadId } from "@himawari-agent/domain";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { configuredModelDisclosureIdentity } from "../../apps/agent-service/src/production-model-disclosure.ts";
import {
  AGENT_ID,
  EXECUTION_CONSUMER_ID,
  EXECUTION_LEASE_ID,
  grantApproval,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
  T2,
} from "./sqlite-capability-invocation-fixture.ts";

const CAPABILITY = { ref: "capability-invocation", version: "1.0.0" };
const DIRECTORY = {
  id: "grant-fixture",
  revision: 1,
  hostId: "fixture-host",
  canonicalRootId: "root-fixture",
  displayPath: "/synthetic-workspace",
  operations: ["read", "create", "update"],
  dataClassification: "private",
  disclosure: "model",
  pathPolicy: "same_filesystem_no_links",
  mountPolicy: "fixed_device",
  authorizationRef: "directory-authorization",
  expiresAt: T2,
  revokedAt: null,
} as const;

export async function codingAuthorizationScope(operation: "read" | "write") {
  const { repository, stateRoot } = await openRepository(true);
  const databasePath = path.join(stateRoot, "product.sqlite");
  const directory = DIRECTORY;
  const database = openQualifiedDatabase(databasePath);
  database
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
  database.close();
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({ "scope-test@v1": new Uint8Array(32).fill(42) }),
    activeKey: { keyRef: "scope-test", kekVersion: "v1", dekVersion: "dek-v1" },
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
  const threadId = createThreadId("thread-capability-invocation");
  const intent: GovernedActionIntent = {
    ...grantApproval().intentSnapshot,
    contractVersion: "authorization.v2",
    capabilityVersion: CAPABILITY.version,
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
    capabilityRef: `${CAPABILITY.ref}.${operation}`,
    capabilityHandleRef: null,
    arguments: {},
    dataClassification: "private",
    executionDeadlineAt: T2,
    context: {
      threadId,
      modelRef: model.ref,
      executionLease: {
        executionLeaseId: createRunExecutionLeaseId(EXECUTION_LEASE_ID),
        expectedLeaseRevision: 1,
        authorityLeaseId: SERVICE_AUTHORITY.lease.leaseId,
        authorityFencingToken: SERVICE_AUTHORITY.lease.fencingToken,
        ...SERVICE_AUTHORITY.product,
        consumerId: EXECUTION_CONSUMER_ID,
      },
    },
  };
  let payloads = 0;
  const persist = async (operationKey: string, value: unknown) =>
    repository.runPayloadArtifactPort(OWNER_ID, AGENT_ID, SERVICE_AUTHORITY).commit({
      runId: RUN_ID,
      purpose: "trace",
      operationKey: operationKey as RunArtifactKey,
      payload: await protector.protect({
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
    databasePath,
    directory,
    capabilityRef: CAPABILITY.ref,
    capabilityVersion: CAPABILITY.version,
    model,
    intent,
    call,
    persist,
    close: async () => {
      await repository.close();
      await rm(stateRoot, { recursive: true, force: true });
    },
  };
}
