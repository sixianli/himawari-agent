import type { ServiceStart } from "@himawari-agent/domain";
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
import { sameClassification } from "./model-visibility.js";

interface RuntimeContinuationDependencies {
  readonly artifacts: RunPayloadArtifactPort;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly start: () => ServiceStart;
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
  budget: true,
  correlationId: true,
  dataClassification: true,
  historyFallback: false,
  modelCallsBefore: false,
  continuationRef: false,
  executionDeadlineAt: false,
  stepLimitMs: false,
};

function resumeIdentity(
  scope: Readonly<Partial<Record<ContinuationField, unknown>>>,
): Record<string, unknown> {
  return Object.fromEntries(
    (Object.keys(RESUME_MUST_MATCH) as ContinuationField[])
      .filter((field) => RESUME_MUST_MATCH[field])
      .map((field) => [field, scope[field]]),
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
    const saved = decoded.scope as Record<string, unknown>;
    if (canonical(resumeIdentity(saved)) !== canonical(resumeIdentity(request)))
      throw new Error("RUNTIME_CONTINUATION_CONTEXT_CHANGED");
    await this.dependencies.assertActive(request);
    return decoded.value;
  }

  private scope(request: RuntimeRequest) {
    const {
      continuationRef: _continuation,
      executionDeadlineAt: _executionDeadlineAt,
      stepLimitMs: _stepLimitMs,
      executionLease: _executionLease,
      ...semantic
    } = request;
    return { ...semantic, authority: this.dependencies.start() };
  }
}
