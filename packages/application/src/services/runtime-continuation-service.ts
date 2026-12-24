import type { ProductAuthorityFence } from "@himawari-agent/domain";
import type {
  ClockPort,
  IdGeneratorPort,
  PayloadProtectorPort,
  PayloadStorePort,
  RunPayloadArtifactPort,
  RuntimeContinuationPort,
  RuntimeRequest,
} from "../ports/index.js";
import { runArtifactKey } from "../ports/run-artifact-registry.js";
import {
  type CarriedRunAuthority,
  carriedRunAuthorityKey,
  parseRunAuthority,
} from "./carried-run-authority.js";
import { sameClassification } from "./model-visibility.js";

interface RuntimeContinuationDependencies {
  readonly artifacts: RunPayloadArtifactPort;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly authorizeAuthorityChange?: (
    request: RuntimeRequest,
    ref: string,
    previousAuthority: ProductAuthorityFence,
  ) => Promise<boolean>;
  readonly assertActive: (request: RuntimeRequest) => Promise<void>;
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
}

type ContinuationField = Exclude<keyof RuntimeRequest, "executionLease">;

const RESUME_MUST_MATCH: Readonly<Record<ContinuationField, boolean>> = {
  ownerId: true,
  agentId: true,
  runId: true,
  sessionId: true,
  threadId: true,
  modelRef: true,
  thinkingLevel: true,
  systemInstructionRef: true,
  contextEnvelopeRef: true,
  workerResultRefs: true,
  capabilityHandleRefs: true,
  budget: true,
  correlationId: true,
  dataClassification: true,
  historyFallback: false,
  modelCallsBefore: false,
  continuationRef: false,
  knownToolResult: false,
  executionDeadlineAt: false,
  stepLimitMs: false,
};

function resumeIdentity(scope: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(RESUME_MUST_MATCH)
      .filter(([, mustMatch]) => mustMatch)
      .map(([field]) => [field, scope[field]]),
  );
}

export class RuntimeContinuationService implements RuntimeContinuationPort {
  private readonly dependencies: RuntimeContinuationDependencies;
  constructor(dependencies: RuntimeContinuationDependencies) {
    this.dependencies = dependencies;
  }

  async save(request: RuntimeRequest, value: unknown): Promise<string> {
    await this.dependencies.assertActive(request);
    const ref = this.dependencies.ids.next("runtime-continuation");
    const payload = await this.dependencies.protector.protect({
      ownerId: request.ownerId,
      agentId: request.agentId,
      ref,
      dataClassification: request.dataClassification,
      contentType: "application/json",
      plaintext: new TextEncoder().encode(JSON.stringify({ scope: this.scope(request), value })),
      createdAt: this.dependencies.clock.now(),
    });
    await this.dependencies.assertActive(request);
    const saved = await this.dependencies.artifacts.commit({
      runId: request.runId,
      purpose: "trace",
      operationKey: runArtifactKey("runtime-continuation", ref),
      payload,
    });
    return saved.ref;
  }

  async load(request: RuntimeRequest, ref: string): Promise<unknown> {
    await this.dependencies.assertActive(request);
    const artifact = await this.dependencies.artifacts.lookup({
      runId: request.runId,
      purpose: "trace",
      operationKey: runArtifactKey("runtime-continuation", ref),
    });
    if (
      !artifact ||
      artifact.payloadRef !== ref ||
      artifact.ownerId !== request.ownerId ||
      artifact.agentId !== request.agentId
    )
      throw new Error("RUNTIME_CONTINUATION_SCOPE_INVALID");
    const payload = await this.dependencies.payloads.get(ref);
    if (
      !payload ||
      payload.contentType !== "application/json" ||
      !sameClassification(payload.dataClassification, request.dataClassification)
    )
      throw new Error("RUNTIME_CONTINUATION_PAYLOAD_INVALID");
    const bytes = await this.dependencies.protector.unprotect({
      ownerId: request.ownerId,
      agentId: request.agentId,
      payload,
    });
    const decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as {
      scope: unknown;
      value: unknown;
    };
    if (!decoded.scope || typeof decoded.scope !== "object" || Array.isArray(decoded.scope))
      throw new Error("RUNTIME_CONTINUATION_CONTEXT_CHANGED");
    const { authority: savedAuthority, ...saved } = decoded.scope as Record<string, unknown>;
    const { authority, ...current } = this.scope(request);
    const previousAuthority = parseRunAuthority(savedAuthority);
    const sameAuthority = canonical(savedAuthority) === canonical(authority);
    if (
      !previousAuthority ||
      canonical(resumeIdentity(saved)) !== canonical(resumeIdentity(current)) ||
      (!sameAuthority &&
        !(await this.dependencies.authorizeAuthorityChange?.(request, ref, previousAuthority)))
    )
      throw new Error("RUNTIME_CONTINUATION_CONTEXT_CHANGED");
    if (!sameAuthority)
      await this.carry(request, { runId: request.runId, from: previousAuthority, to: authority });
    await this.dependencies.assertActive(request);
    return decoded.value;
  }

  private async carry(request: RuntimeRequest, record: CarriedRunAuthority): Promise<void> {
    const operationKey = carriedRunAuthorityKey(record.to);
    const carried = await this.dependencies.artifacts.lookup({
      runId: request.runId,
      purpose: "trace",
      operationKey,
    });
    if (carried) return;
    const payload = await this.dependencies.protector.protect({
      ownerId: request.ownerId,
      agentId: request.agentId,
      ref: this.dependencies.ids.next("run-carried-authority"),
      dataClassification: request.dataClassification,
      contentType: "application/json",
      plaintext: new TextEncoder().encode(JSON.stringify(record)),
      createdAt: this.dependencies.clock.now(),
    });
    await this.dependencies.artifacts.commit({
      runId: request.runId,
      purpose: "trace",
      operationKey,
      payload,
    });
  }

  private scope(request: RuntimeRequest) {
    const {
      continuationRef: _continuation,
      knownToolResult: _knownToolResult,
      executionDeadlineAt: _executionDeadlineAt,
      stepLimitMs: _stepLimitMs,
      executionLease,
      ...semantic
    } = request;
    return {
      ...semantic,
      authority: {
        deploymentId: executionLease.deploymentId,
        authorityEpoch: executionLease.authorityEpoch,
        fencingToken: executionLease.fencingToken,
      },
    };
  }
}
