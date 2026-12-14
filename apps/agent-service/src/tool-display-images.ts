import {
  type AgentId,
  type ClockPort,
  type DataClassification,
  type IdGeneratorPort,
  type OwnerId,
  type PayloadProtectorPort,
  type PayloadRef,
  type RunPayloadArtifactPort,
  type RuntimeToolInvocation,
  TOOL_DISPLAY_IMAGE_MEDIA_TYPES,
  toolDisplayImageKey,
} from "@himawari-agent/application";

export interface ToolDisplayImageStore {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly protector: Pick<PayloadProtectorPort, "protect">;
  readonly artifacts: Pick<RunPayloadArtifactPort, "commit">;
  readonly ids: IdGeneratorPort;
  readonly clock: ClockPort;
}

export async function saveToolDisplayImage(
  store: ToolDisplayImageStore,
  invocation: Pick<RuntimeToolInvocation, "runId" | "toolCallId">,
  image: { readonly mimeType: string; readonly data: string } | undefined,
  dataClassification: DataClassification,
): Promise<PayloadRef | null> {
  if (
    !image ||
    !(TOOL_DISPLAY_IMAGE_MEDIA_TYPES as readonly string[]).includes(image.mimeType) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
  )
    return null;
  const payload = await store.protector.protect({
    ownerId: store.ownerId,
    agentId: store.agentId,
    ref: store.ids.next("runtime-tool-record"),
    dataClassification,
    contentType: image.mimeType,
    plaintext: new Uint8Array(Buffer.from(image.data, "base64")),
    createdAt: store.clock.now(),
  });
  const committed = await store.artifacts.commit({
    runId: invocation.runId,
    purpose: "trace",
    operationKey: toolDisplayImageKey(invocation.runId, invocation.toolCallId),
    payload,
  });
  return committed.ref;
}
