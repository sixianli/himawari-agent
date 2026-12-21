import type { ExecutionTransportPort } from "@himawari-agent/application";
import {
  EXECUTION_V2_SCHEMA_VERSION,
  type ExecutionV2Event,
  type ExecutionV2Request,
  type ExecutionV2Response,
  executionV2MessageSchema,
} from "@himawari-agent/execution-contracts";

export const PRODUCTION_WORKER_ERROR_CODES = Object.freeze({
  ADAPTER_NOT_REGISTERED: "WORKER_ADAPTER_NOT_REGISTERED",
  BOOT_TOKEN_REJECTED: "WORKER_BOOT_TOKEN_REJECTED",
  CURSOR_NOT_FOUND: "WORKER_CURSOR_NOT_FOUND",
  HANDSHAKE_REQUIRED: "WORKER_HANDSHAKE_REQUIRED",
  NOT_READY: "WORKER_NOT_READY",
  SCHEMA_UNSUPPORTED: "WORKER_SCHEMA_UNSUPPORTED",
  STALE_FENCE: "WORKER_STALE_FENCE",
} as const);

type ProductionWorkerErrorCode =
  (typeof PRODUCTION_WORKER_ERROR_CODES)[keyof typeof PRODUCTION_WORKER_ERROR_CODES];

export class ProductionExecutionWorkerError extends Error {
  readonly code: ProductionWorkerErrorCode;

  constructor(code: ProductionWorkerErrorCode) {
    super(code);
    this.name = "ProductionExecutionWorkerError";
    this.code = code;
  }
}

export interface ProductionExecutionWorkerOptions {
  readonly workerInstanceId: string;
  readonly workerBootId: string;
  readonly bootTokenRef: string;
  readonly deploymentId: string;
  readonly authorityEpoch: number;
  readonly fencingToken: number;
  readonly now: () => string;
  readonly nextId: (scope: string) => string;
}

type HandshakeRequest = Extract<ExecutionV2Request, { type: "worker.handshake" }>;
type ReadinessRequest = Extract<ExecutionV2Request, { type: "worker.readiness.query" }>;
type HandshakeAccepted = Extract<ExecutionV2Response, { type: "worker.handshake.accepted" }>;
type ReadinessSnapshot = Extract<ExecutionV2Response, { type: "worker.readiness.snapshot" }>;

export class ProductionExecutionWorker implements ExecutionTransportPort {
  private readonly options: ProductionExecutionWorkerOptions;
  private handshakeAccepted = false;
  private ready = true;

  constructor(options: ProductionExecutionWorkerOptions) {
    this.options = options;
  }

  async request(message: ExecutionV2Request): Promise<ExecutionV2Response | null> {
    const parsed = executionV2MessageSchema.parse(message);
    if (parsed.kind !== "request") {
      throw new TypeError("Execution Worker accepts request messages only");
    }
    if (parsed.type === "worker.handshake") return this.handshake(parsed);
    if (parsed.type === "worker.readiness.query") return this.readiness(parsed);
    if (!this.ready)
      throw new ProductionExecutionWorkerError(PRODUCTION_WORKER_ERROR_CODES.NOT_READY);
    if (!this.handshakeAccepted)
      throw new ProductionExecutionWorkerError(PRODUCTION_WORKER_ERROR_CODES.HANDSHAKE_REQUIRED);
    this.assertAuthority(parsed);
    if (parsed.type === "work.events.replay") return null;
    throw new ProductionExecutionWorkerError(PRODUCTION_WORKER_ERROR_CODES.ADAPTER_NOT_REGISTERED);
  }

  async *events(afterCursor: string | null): AsyncIterable<ExecutionV2Event> {
    if (afterCursor !== null)
      throw new ProductionExecutionWorkerError(PRODUCTION_WORKER_ERROR_CODES.CURSOR_NOT_FOUND);
    yield* [] as readonly ExecutionV2Event[];
  }

  shutdown(): void {
    this.ready = false;
    this.handshakeAccepted = false;
  }

  private handshake(request: HandshakeRequest): HandshakeAccepted {
    this.assertAuthority(request);
    if (request.payload.bootTokenRef !== this.options.bootTokenRef) {
      throw new ProductionExecutionWorkerError(PRODUCTION_WORKER_ERROR_CODES.BOOT_TOKEN_REJECTED);
    }
    if (!request.payload.supportedSchemaVersions.includes(EXECUTION_V2_SCHEMA_VERSION)) {
      throw new ProductionExecutionWorkerError(PRODUCTION_WORKER_ERROR_CODES.SCHEMA_UNSUPPORTED);
    }
    this.handshakeAccepted = true;
    return executionV2MessageSchema.parse({
      ...this.responseEnvelope(request, "worker.handshake.accepted"),
      payload: {
        workerInstanceId: this.options.workerInstanceId,
        workerBootId: this.options.workerBootId,
        selectedSchemaVersion: EXECUTION_V2_SCHEMA_VERSION,
        ready: this.ready,
        acceptedAt: this.options.now(),
      },
    }) as HandshakeAccepted;
  }

  private readiness(request: ReadinessRequest): ReadinessSnapshot {
    this.assertAuthority(request);
    return executionV2MessageSchema.parse({
      ...this.responseEnvelope(request, "worker.readiness.snapshot"),
      payload: {
        workerInstanceId: this.options.workerInstanceId,
        live: this.ready,
        ready: this.ready && this.handshakeAccepted,
        supportedSchemaVersions: [EXECUTION_V2_SCHEMA_VERSION],
        reasonCodes: this.handshakeAccepted
          ? []
          : [PRODUCTION_WORKER_ERROR_CODES.HANDSHAKE_REQUIRED],
        observedAt: this.options.now(),
      },
    }) as ReadinessSnapshot;
  }

  private assertAuthority(request: ExecutionV2Request): void {
    if (
      request.scope.deploymentId !== this.options.deploymentId ||
      request.scope.authorityEpoch !== this.options.authorityEpoch ||
      request.scope.fencingToken !== this.options.fencingToken
    ) {
      throw new ProductionExecutionWorkerError(PRODUCTION_WORKER_ERROR_CODES.STALE_FENCE);
    }
  }

  private responseEnvelope(
    request: HandshakeRequest | ReadinessRequest,
    type: "worker.handshake.accepted" | "worker.readiness.snapshot",
  ) {
    return {
      schemaVersion: EXECUTION_V2_SCHEMA_VERSION,
      kind: "response" as const,
      type,
      messageId: this.options.nextId("worker-response"),
      correlationId: request.correlationId,
      causationId: request.messageId,
      dataClassification: request.dataClassification,
      risk: request.risk,
      authorizationRef: request.authorizationRef,
      scope: request.scope,
    };
  }
}
