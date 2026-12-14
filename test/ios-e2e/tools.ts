import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type ClockPort,
  type HostDirectoryGrant,
  type RuntimeToolDescriptor,
  type RuntimeToolExecutionResult,
  type RuntimeToolInvocation,
  type RuntimeToolPort,
  runtimeToolAuthorizationResult,
} from "@himawari-agent/application";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.ts";
import { ProductionThreadArtifacts } from "../../apps/agent-service/src/production-thread-artifacts.ts";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.ts";
import { saveToolDisplayImage } from "../../apps/agent-service/src/tool-display-images.ts";
import {
  agentId,
  authority,
  authorityLease,
  type Harness,
  ownerId,
} from "../fixtures/device-api-harness.ts";
import {
  APPROVAL_TOOL,
  BROWSE_PAGE_JPEG,
  BROWSE_TOOL,
  FILE_BODY,
  FILE_TOOL,
  TOOL_NAME,
  VAULT_REQUEST,
  WRITE_FILE_ACTIVITY,
} from "./answers.ts";

const HANDLE = "ios-e2e-handle";
const LOOKUP_CAPABILITY = "ios-e2e-lookup";
const FILE_CAPABILITY = "ios-e2e-write-file";
const BROWSE_CAPABILITY = "ios-e2e-browse";

export interface E2eTools {
  readonly port: RuntimeToolPort;
  readonly written: () => readonly string[];
}

export function e2eTools(input: {
  readonly h: Harness;
  readonly clock: ClockPort;
  readonly workspace: string;
  readonly ids: { next(namespace: string): string };
}): E2eTools {
  const { h, clock, workspace, ids } = input;
  const registry = productionToolActionRegistry();
  const approvalRow = registry.forTool(APPROVAL_TOOL);
  if (!approvalRow?.capabilityRef) throw new Error("IOS_E2E_APPROVAL_TOOL_NOT_REGISTERED");
  const approvalCapability = approvalRow.capabilityRef;
  const ownerScope = new OwnerScopeAuthorization({
    configuration: { ownerId, agentId },
    store: h.repository.authorizationStore(),
    audit: h.repository.auditLedger(),
    state: h.repository,
    authority: () => authorityLease as never,
    source: h.repository.runExecutionSource(ownerId, agentId),
    installedCapabilities: { inspect: async () => undefined },
    registry,
    clock,
    ids,
    intentLifetimeMs: 600_000,
  });
  const frozen = new Map<string, unknown>();
  const freeze = async (key: string, value: unknown) => {
    if (!frozen.has(key)) frozen.set(key, value);
    return frozen.get(key);
  };
  const artifacts = new ProductionThreadArtifacts({
    store: h.repository.threadArtifacts(),
    files: {
      readFile: async ({ relativePath }) =>
        new Uint8Array(await readFile(path.join(workspace, relativePath))),
      inspectEntry: async ({ relativePath }) =>
        (await stat(path.join(workspace, relativePath))).isDirectory() ? "directory" : "file",
    },
    ids,
    now: () => clock.now(),
  });
  const grant: HostDirectoryGrant = {
    id: "ios-e2e-workspace",
    revision: 1,
    hostId: "ios-e2e",
    canonicalRootId: workspace,
    displayPath: workspace,
    operations: ["read"],
    dataClassification: "private",
    disclosure: "model",
    pathPolicy: "same_filesystem_no_links",
    mountPolicy: "fixed_device",
    authorizationRef: "ios-e2e-workspace",
    expiresAt: "2999-12-31T23:59:59.999Z",
    revokedAt: null,
  };
  const written: string[] = [];
  const succeeded = (modelContent: string): RuntimeToolExecutionResult => ({
    outcome: "succeeded",
    resultRef: null,
    errorCode: null,
    externalActionId: null,
    modelContent,
  });
  const descriptors: readonly RuntimeToolDescriptor[] = [
    {
      name: TOOL_NAME,
      capabilityRef: LOOKUP_CAPABILITY,
      capabilityHandleRef: HANDLE,
      description: "Look something up for the end-to-end test.",
      parameters: { type: "object", properties: { query: { type: "string" } } },
    },
    {
      name: APPROVAL_TOOL,
      capabilityRef: approvalCapability,
      capabilityHandleRef: HANDLE,
      description: "Send an email for the end-to-end test once the owner agrees.",
      parameters: { type: "object", properties: { subject: { type: "string" } } },
    },
    {
      name: BROWSE_TOOL,
      capabilityRef: BROWSE_CAPABILITY,
      capabilityHandleRef: HANDLE,
      description: "Look at a web page for the end-to-end test.",
      parameters: { type: "object", properties: { query: { type: "string" } } },
    },
    {
      name: FILE_TOOL,
      capabilityRef: FILE_CAPABILITY,
      capabilityHandleRef: HANDLE,
      description: "Write a file for the end-to-end test.",
      parameters: { type: "object", properties: { name: { type: "string" } } },
    },
  ];
  const send = async (
    invocation: RuntimeToolInvocation,
    signal?: AbortSignal,
  ): Promise<RuntimeToolExecutionResult> => {
    const permission = await ownerScope.authorize(invocation, approvalRow, freeze, signal);
    if (permission.decision !== "ALLOW") return runtimeToolAuthorizationResult(permission);
    return succeeded("邮件已经发出。");
  };
  const writeFileTool = async (
    invocation: RuntimeToolInvocation,
  ): Promise<RuntimeToolExecutionResult> => {
    const name = String(invocation.arguments["name"] ?? "");
    const threadId = invocation.context?.threadId;
    if (!/^[\w-]+\.txt$/u.test(name) || !threadId)
      return {
        outcome: "failed",
        resultRef: null,
        errorCode: "IOS_E2E_FILE_INVALID",
        externalActionId: null,
        modelContent: "文件没写成。",
      };
    const relative = `notes/${name}`;
    await mkdir(path.join(workspace, "notes"), { recursive: true });
    await writeFile(path.join(workspace, relative), `${FILE_BODY}\n${name}\n`);
    await artifacts.record({
      ownerId,
      agentId,
      threadId,
      runId: invocation.runId,
      toolCallId: invocation.toolCallId,
      source: "bash",
      grant,
      candidates: [{ path: relative }],
      overlapped: false,
      saveCopy: async (key, bytes, mediaType) => {
        const ref = `ios-e2e-copy:${key}`;
        await h.repository.payloadStore(ownerId, agentId).put(
          await h.protector.protect({
            ownerId,
            agentId,
            ref,
            dataClassification: invocation.dataClassification,
            contentType: mediaType,
            plaintext: bytes,
            createdAt: clock.now(),
          }),
        );
        return { ref };
      },
    });
    written.push(relative);
    return succeeded(`${WRITE_FILE_ACTIVITY}：${relative}`);
  };
  return {
    written: () => [...written],
    port: {
      listAuthorized: async () => descriptors,
      preflight: async () => ({
        allowed: true,
        permissionDecisionRef: "ios-e2e-policy",
        reasonCode: "ios_e2e",
      }),
      execute: async (invocation, options) => {
        if (invocation.capabilityRef === approvalCapability)
          return send(invocation, options?.signal);
        if (invocation.capabilityRef === FILE_CAPABILITY) return writeFileTool(invocation);
        if (invocation.capabilityRef === BROWSE_CAPABILITY) {
          const displayImageRef = await saveToolDisplayImage(
            {
              ownerId,
              agentId,
              protector: h.protector,
              artifacts: h.repository.runPayloadArtifactPort(ownerId, agentId, {
                product: authority,
                lease: authorityLease,
              }),
              ids,
              clock,
            },
            invocation,
            { mimeType: "image/jpeg", data: BROWSE_PAGE_JPEG },
            invocation.dataClassification,
          );
          return { ...succeeded("网页打开了。"), ...(displayImageRef ? { displayImageRef } : {}) };
        }
        if (String(invocation.arguments["query"] ?? "").startsWith(VAULT_REQUEST))
          return { ...succeeded("保险箱里有这个账号。"), contentClassification: "sensitive" };
        return succeeded("查到了。");
      },
    },
  };
}
