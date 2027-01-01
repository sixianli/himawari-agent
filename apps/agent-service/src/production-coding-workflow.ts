import { createHash } from "node:crypto";
import {
  ACTION_KIND_RISK_BASELINE,
  computeActionRisk,
  DEFAULT_WEB_PROVIDERS,
  type GovernedActionIntent,
  type HostDirectoryGrant,
  isModelVisible,
  type PermissionDecision,
  type RuntimeToolExecutionResult,
  type RuntimeToolInvocation,
  type RuntimeToolSettledResult,
  resolveHostFileReadPath,
  runtimeToolAuthorizationResult,
  type ThreadArtifactSource,
  WEB_FETCH_MAXIMUM_OFFSET,
  webProviderEgress,
  webProviderRecipients,
} from "@himawari-agent/application";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
import { stableErrorCode, validatePublicFetchUrl } from "@himawari-agent/platform-node";
import { PICTURE_COMPUTER_UNAVAILABLE } from "@himawari-agent/prompt-catalog";
import { redactForExternalText, redactForExternalUrl } from "@himawari-agent/sensitive-capture";
import { callAsFingerprinted } from "./parameter-fingerprint.js";
import {
  computerWorkspaceTarget,
  isComputerTool,
  type ProductionComputerToolResult,
  type ProductionDraftSettled,
} from "./production-computer-tools.js";
import { conflictNote, heldNote, newsNote } from "./production-file-changes.js";
import {
  approvalCardExpiry,
  type CodingBinding,
  executionBound,
  type FileReadExecutionContext,
  type ProductionFileReadServices,
  type WorkflowAuthority,
} from "./production-file-read-workflow.js";
import {
  invalidPicturePart,
  type PictureLookInput,
  type ProductionPictures,
  picturePart,
  type SeenPicture,
} from "./production-pictures.js";
import { stageTiming } from "./production-stage-timing.js";
import { type WebToolOutcome, withKeptPath } from "./web-tool-run.js";

type Tool =
  | "read"
  | "write"
  | "edit"
  | "bash"
  | "find"
  | "grep"
  | "ls"
  | "web_search"
  | "web_fetch";
const webTool = (tool: Tool) => tool === "web_search" || tool === "web_fetch";
const hash = (value: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(value, (_key, entry: unknown) =>
        entry !== null && typeof entry === "object" && !Array.isArray(entry)
          ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
          : entry,
      ),
    )
    .digest("hex");
function stableCall(call: RuntimeToolInvocation, authority?: WorkflowAuthority) {
  if (!call.context) throw new Error("CODING_CONTEXT_UNAVAILABLE");
  const { executionLease, continuationRef: _continuation, ...context } = call.context;
  const stable = callAsFingerprinted(call);
  return {
    ...stable,
    context: {
      ...context,
      authority: authority ?? {
        deploymentId: executionLease.deploymentId,
        authorityEpoch: executionLease.authorityEpoch,
        fencingToken: executionLease.fencingToken,
      },
    },
  };
}
const failed = (code: ToolFailureCode): RuntimeToolSettledResult => ({
  dispatchState: "not_sent",
  outcome: "failed",
  resultRef: null,
  errorCode: code,
  externalActionId: null,
  modelContent: `工具未执行：${code}`,
});

async function commitDispatch(
  services: ProductionFileReadServices,
  permission: PermissionDecision,
  dispatchRef: string,
): Promise<boolean> {
  try {
    await services.commitDispatch(permission, dispatchRef);
    return true;
  } catch {
    return false;
  }
}

function targetsGrantRoot(grant: HostDirectoryGrant, target: string): boolean {
  const root = grant.displayPath.replace(/\/+$/, "") || "/";
  const candidate = target.replace(/\/+$/, "");
  return candidate === "." || (candidate.length > 0 && candidate === root);
}

const directoryTargetResult = (): RuntimeToolExecutionResult => ({
  dispatchState: "not_sent",
  outcome: "failed",
  resultRef: null,
  errorCode: "CODING_PATH_IS_DIRECTORY",
  externalActionId: null,
  modelContent:
    "工具未执行：CODING_PATH_IS_DIRECTORY。这个路径是目录（可能是授权工作目录本身），不是文件。查看目录内容请用 ls；请在 ls 的结果里找到具体文件后，再对那个文件路径调用 read。",
});

async function outboundWebArguments(
  args: RuntimeToolInvocation["arguments"],
  services: ProductionFileReadServices,
): Promise<RuntimeToolInvocation["arguments"]> {
  const query = args["query"];
  const url = args["url"];
  if (typeof query !== "string" && typeof url !== "string") return args;
  const tag = await services.externalTag?.();
  const options = tag === undefined ? {} : { tag };
  return {
    ...args,
    ...(typeof query === "string" ? { query: redactForExternalText(query, options).text } : {}),
    ...(typeof url === "string" ? { url: redactForExternalUrl(url, options).text } : {}),
  };
}

export async function executeProductionCodingRequest(
  call: RuntimeToolInvocation,
  tool: Tool,
  services: ProductionFileReadServices,
  ctx: FileReadExecutionContext,
): Promise<RuntimeToolExecutionResult> {
  const timing = stageTiming("tool.workflow.timing", {
    runId: call.runId,
    toolCallId: call.toolCallId,
    tool,
  });
  await ctx.assertActive();
  const binding = await services.binding(call);
  timing.mark("binding");
  if (
    !binding ||
    !call.context ||
    !call.executionDeadlineAt ||
    `${binding.capabilityRef}.${tool}` !== call.capabilityRef ||
    binding.threadId !== call.context.threadId ||
    binding.modelRef !== call.context.modelRef
  )
    return failed("CODING_BINDING_UNAVAILABLE");
  const grant = binding.grant;
  if (!isModelVisible(call.dataClassification) || (grant === null && !webTool(tool)))
    return failed("CODING_DIRECTORY_UNAVAILABLE");
  const write = ["write", "edit", "bash"].includes(tool);
  const required =
    tool === "write" || tool === "bash"
      ? ["read", "create", "update"]
      : tool === "edit"
        ? ["read", "update"]
        : ["read"];
  if (
    grant !== null &&
    (grant.hostId !== binding.hostId ||
      grant.revokedAt !== null ||
      required.some((op) => !grant.operations.some((allowed) => allowed === op)) ||
      grant.pathPolicy !== "same_filesystem_no_links" ||
      grant.mountPolicy !== "fixed_device" ||
      !Number.isSafeInteger(grant.revision) ||
      grant.revision < 1 ||
      !Number.isFinite(Date.parse(grant.expiresAt)) ||
      !["model", "external_approved"].includes(grant.disclosure) ||
      !isModelVisible(grant.dataClassification))
  )
    return failed("CODING_DIRECTORY_UNAVAILABLE");
  if (Buffer.byteLength(JSON.stringify(call.arguments)) > 49152)
    return failed("CODING_INPUT_TOO_LARGE");
  let args: RuntimeToolInvocation["arguments"];
  try {
    args = webTool(tool) ? await outboundWebArguments(call.arguments, services) : call.arguments;
  } catch {
    return failed(tool === "web_search" ? "WEB_SEARCH_UNAVAILABLE" : "WEB_FETCH_UNAVAILABLE");
  }
  if (Buffer.byteLength(JSON.stringify(args)) > 49152) return failed("CODING_INPUT_TOO_LARGE");
  if (
    tool === "web_search" &&
    (typeof args["query"] !== "string" ||
      !args["query"].trim() ||
      Buffer.byteLength(args["query"]) > 4096 ||
      Object.keys(args).some((key) => !["query", "limit"].includes(key)) ||
      (args["limit"] !== undefined &&
        (!Number.isInteger(args["limit"]) ||
          Number(args["limit"]) < 1 ||
          Number(args["limit"]) > 10)))
  )
    return failed("WEB_SEARCH_INPUT_INVALID");
  if (tool === "web_fetch") {
    if (
      typeof args["url"] !== "string" ||
      Object.keys(args).some((key) => !["url", "offset"].includes(key)) ||
      (args["offset"] !== undefined &&
        (!Number.isSafeInteger(args["offset"]) ||
          Number(args["offset"]) < 0 ||
          Number(args["offset"]) > WEB_FETCH_MAXIMUM_OFFSET))
    )
      return failed("WEB_FETCH_INPUT_INVALID");
    try {
      validatePublicFetchUrl(args["url"]);
    } catch {
      return failed("WEB_FETCH_INPUT_INVALID");
    }
  }
  if (tool !== "bash" && !webTool(tool)) {
    if (!grant) return failed("CODING_DIRECTORY_UNAVAILABLE");
    const requested =
      args["path"] ?? (tool === "ls" || tool === "find" || tool === "grep" ? "." : undefined);
    if (typeof requested !== "string") return failed("CODING_PATH_REQUIRED");
    const target = computerWorkspaceTarget(requested);
    if (["read", "write", "edit"].includes(tool) && targetsGrantRoot(grant, target))
      return directoryTargetResult();
    try {
      const rootQuery =
        ["ls", "find", "grep"].includes(tool) && (target === "." || target === grant.displayPath);
      if (!rootQuery) resolveHostFileReadPath(grant, target);
    } catch {
      return failed("CODING_PATH_OUTSIDE_SCOPE");
    }
  }
  const wantedPart = tool === "read" && args["picture"] !== undefined;
  const part = wantedPart ? picturePart(args["picture"]) : null;
  if (wantedPart && part === null)
    return { ...failed("PICTURE_PART_INVALID"), modelContent: pictureReport(invalidPicturePart) };
  const now = ctx.now();
  if (
    !Number.isFinite(Date.parse(call.executionDeadlineAt)) ||
    Date.parse(call.executionDeadlineAt) <= Date.parse(now)
  )
    return failed("CODING_REQUEST_EXPIRED");
  const expiresAt = approvalCardExpiry(services, now, grant?.expiresAt);
  if (expiresAt <= now) return failed("CODING_REQUEST_EXPIRED");
  const proposed = {
    call: stableCall(call),
    binding,
    tool,
    authorityFence: ctx.authorityFence(),
    requestedAt: now,
    expiresAt,
  };
  const frozen = (await ctx.save("context", proposed)).value as typeof proposed;
  const previousAuthority = frozen.call.context.authority;
  const rebound =
    frozen.authorityFence === previousAuthority.fencingToken &&
    (await ctx.canResumeAuthority?.(previousAuthority));
  const activeFence = rebound ? ctx.authorityFence() : frozen.authorityFence;
  if (
    hash({
      ...proposed,
      ...(rebound
        ? { call: stableCall(call, previousAuthority), authorityFence: frozen.authorityFence }
        : {}),
      requestedAt: frozen.requestedAt,
      expiresAt: frozen.expiresAt,
    }) !== hash(frozen)
  )
    return failed("CODING_CONTEXT_CHANGED");
  const active = async () => {
    await ctx.assertActive();
    if (
      ctx.now() >= executionBound(frozen.expiresAt, call) ||
      ctx.authorityFence() !== activeFence ||
      hash(await services.binding(call)) !== hash(binding)
    )
      throw new Error("CODING_CONTEXT_CHANGED");
  };
  const resourceRef = `coding:${hash([call.runId, call.toolCallId, tool, args, binding])}`;
  const actionKind =
    tool === "bash" ? "INSTALL_OR_EXECUTE_CODE" : write ? "CREATE_OR_UPDATE" : "READ";
  const unrated: Omit<GovernedActionIntent, "finalRisk"> = {
    contractVersion: "authorization.v2",
    id: resourceRef,
    ownerId: ctx.ownerId,
    agentId: ctx.agentId,
    threadId: binding.threadId,
    runId: call.runId,
    capabilityRef: binding.capabilityRef,
    capabilityVersion: binding.capabilityVersion,
    operation: tool,
    resourceRef,
    resourceRefs: [resourceRef],
    targets: [
      { type: "host", ref: binding.hostId },
      ...(grant
        ? [
            { type: "directory-grant", ref: grant.id },
            { type: "directory-path", ref: grant.displayPath },
          ]
        : []),
      { type: "tool", ref: tool },
      { type: "input-digest", ref: hash(args) },
      { type: "model", ref: binding.modelIdentity },
      ...(webTool(tool)
        ? webProviderEgress(binding.providers).map((ref) => ({ type: "network-domain", ref }))
        : []),
      ...(typeof args["path"] === "string" ? [{ type: "file-path", ref: args["path"] }] : []),
    ],
    dataClassification: "private",
    sideEffect: tool === "bash" ? "irreversible" : write ? "reversible" : "none",
    estimatedCostMicros: 0,
    frequency: { count: 1, intervalMs: null },
    idempotencyKey: resourceRef as GovernedActionIntent["idempotencyKey"],
    reversible: tool !== "bash",
    requestedAt: frozen.requestedAt,
    expiresAt: frozen.expiresAt,
    actionKind,
    disclosure: "named_recipients",
    recipients: [
      binding.modelIdentity,
      ...(webTool(tool) ? webProviderRecipients(binding.providers) : []),
    ],
    credentialOrAccessChange: false,
    modelClassification: {
      actionKind,
      suggestedRisk: ACTION_KIND_RISK_BASELINE[actionKind],
      reasonCode: "product_governed_coding",
    },
    deterministicFacts: [
      { code: "external_model_disclosure", minimumRisk: "LOW", source: "product" },
      ...(webTool(tool)
        ? [
            {
              code: "external_provider_disclosure",
              minimumRisk: "MEDIUM" as const,
              source: "product" as const,
            },
          ]
        : []),
    ],
  };
  const intent: GovernedActionIntent = {
    ...unrated,
    finalRisk: computeActionRisk({ ...unrated, finalRisk: "LOW" }),
  };
  await active();
  timing.mark("prepare");
  const display = services.approvalDisplay?.({
    threadId: binding.threadId,
    tool,
    arguments: args,
  });
  const permission = await services.authorize(intent, ctx.signal, display, ctx.tellFirst);
  timing.mark("authorize");
  if (permission.decision !== "ALLOW") {
    const result = runtimeToolAuthorizationResult(permission);
    return result.outcome === "failed" ? { ...result, dispatchState: "not_sent" } : result;
  }
  await active();
  if (!webTool(tool) && (!services.computer || grant === null || !isComputerTool(tool)))
    return failed("CODING_COMPUTER_UNAVAILABLE");
  if (services.computer && grant !== null && isComputerTool(tool)) {
    const finished = (await ctx.load("computer-result")) as RuntimeToolSettledResult | undefined;
    if (finished) {
      await recordFileChanges(services, ctx, call, binding.threadId, grant, tool, undefined);
      return finished;
    }
    const target = { services, ctx, call, threadId: binding.threadId, grant, tool };
    const dispatched = (await ctx.load("computer-dispatched")) as { at: string } | undefined;
    if (dispatched) {
      if (tool === "bash" && services.computer.attach)
        return followDispatchedCommand(target, {
          startedAt: dispatched.at,
          maximumOutputBytes: binding.maximumBytes,
          deadlineAt: executionBound(frozen.expiresAt, call),
        });
      return saveUnknownResult(target);
    }
    let relativePath: string | null = null;
    if (tool !== "bash") {
      const target = typeof args["path"] === "string" ? computerWorkspaceTarget(args["path"]) : ".";
      try {
        relativePath =
          target === "." || target === grant.displayPath
            ? ""
            : resolveHostFileReadPath(grant, target);
      } catch {
        return failed("CODING_PATH_OUTSIDE_SCOPE");
      }
    }
    if (!(await commitDispatch(services, permission, intent.id)))
      return failed("AUTHORIZATION_COMMIT_FAILED");
    await ctx.save("computer-dispatched", { at: ctx.now() });
    const startedAt = ctx.now();
    const deadlineAt = executionBound(frozen.expiresAt, call);
    const ran: ProductionComputerToolResult = part
      ? { modelContent: "", isError: false, errorCode: null, picture: true }
      : await services.computer.execute({
          ownerId: ctx.ownerId,
          runId: call.runId,
          tool,
          toolCallId: call.toolCallId,
          heard:
            call.toolBatchRef === undefined || ctx.movedToBackground?.()
              ? []
              : (services.computer.files?.heardBefore(call.runId, call.toolBatchRef) ?? []),
          hostId: binding.hostId,
          grant,
          parameters: args,
          relativePath,
          maximumOutputBytes: binding.maximumBytes,
          deadlineAt,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
    const executed = ran.picture
      ? await openPicture(services.pictures?.(), {
          runId: call.runId,
          modelRef: binding.modelRef,
          relativePath: relativePath ?? "",
          shownPath: String(args["path"]),
          ...(part ? { part } : {}),
          deadlineAt,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        })
      : ran;
    if (tool === "bash" && ctx.assertAuthority) await assertStillOurs(target);
    else await active();
    return executed.errorCode === "COMPUTER_COMMAND_UNKNOWN"
      ? saveUnknownResult(target)
      : saveComputerResult(target, executed, startedAt);
  }
  const memory = webTool(tool) ? services.webMemory : undefined;
  const providers = binding.providers ?? DEFAULT_WEB_PROVIDERS;
  const memoryKey = memory?.key({
    ownerId: ctx.ownerId,
    agentId: ctx.agentId,
    tool: tool as "web_search" | "web_fetch",
    providers,
    arguments: args,
  });
  if (services.hostWeb && webTool(tool)) {
    const previous = (await ctx.load("host-result")) as RuntimeToolSettledResult | undefined;
    if (previous) return previous;
    const hit = memory && memoryKey ? memory.cached(memoryKey) : undefined;
    if (hit) {
      const current = await withKeptFile(services, hit);
      await active();
      await ctx.save("host-result", current);
      return current;
    }
    if (!(await commitDispatch(services, permission, intent.id)))
      return failed("AUTHORIZATION_COMMIT_FAILED");
    const startedAt = ctx.now();
    const pictures = services.pictures?.();
    const executed = await services.hostWeb.execute({
      tool: tool as "web_search" | "web_fetch",
      arguments: args,
      providers: memory ? memory.order(providers) : providers,
      secrets: binding.providerSecrets ?? [],
      maximumBytes: binding.maximumBytes,
      ...(pictures && ctx.saveCopy && tool === "web_fetch"
        ? { pictureBytes: pictures.maximumBytes() }
        : {}),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    const { image, ...answered } = await withPicture(executed, pictures, ctx, call, {
      threadId: binding.threadId,
      modelRef: binding.modelRef,
      deadlineAt: executionBound(frozen.expiresAt, call),
    });
    await active();
    const settled: RuntimeToolSettledResult = {
      dispatchState: "accepted",
      executionTiming: { startedAt, endedAt: ctx.now() },
      outcome: answered.ok ? "succeeded" : "failed",
      resultRef: null,
      errorCode: answered.code,
      externalActionId: null,
      modelContent: answered.output,
      ...(image ? { modelImages: [image] } : {}),
    };
    if (memory && memoryKey && !executed.withoutProvider) {
      memory.observe(providers, settled);
      memory.remember(memoryKey, tool as "web_search" | "web_fetch", settled);
    }
    const current = await withKeptFile(services, settled);
    await ctx.save("host-result", current);
    return current;
  }
  return failed(tool === "web_search" ? "WEB_SEARCH_UNAVAILABLE" : "WEB_FETCH_UNAVAILABLE");
}

const computerUnavailable: SeenPicture = Object.freeze({
  code: "COMPUTER_UNAVAILABLE",
  note: PICTURE_COMPUTER_UNAVAILABLE.text,
});

const pictureReport = ({ code, note }: SeenPicture): string =>
  JSON.stringify({ ...(code === null ? {} : { error: code }), note });

async function openPicture(
  pictures: ProductionPictures | undefined,
  input: PictureLookInput,
): Promise<ProductionComputerToolResult> {
  const seen = pictures ? await pictures.look(input) : computerUnavailable;
  return {
    modelContent: pictureReport(seen),
    isError: seen.code !== null,
    errorCode: seen.code,
    ...(seen.image ? { image: seen.image } : {}),
  };
}

async function withPicture(
  outcome: WebToolOutcome,
  pictures: ProductionPictures | undefined,
  ctx: FileReadExecutionContext,
  call: RuntimeToolInvocation,
  at: { readonly threadId: string; readonly modelRef: string; readonly deadlineAt: string },
): Promise<Pick<WebToolOutcome, "ok" | "code" | "output"> & Pick<SeenPicture, "image">> {
  const { picture, ok, code, output } = outcome;
  if (!picture) return { ok, code, output };
  const answered = ({ code: problem, note, image }: SeenPicture, path?: string) => {
    const failure = problem === "PICTURE_MODEL_CANNOT_SEE" ? null : problem;
    return {
      ok: failure === null,
      code: failure,
      output: JSON.stringify({
        ...(JSON.parse(output) as Record<string, unknown>),
        ...(path === undefined ? {} : { file: path }),
        ...(failure === null ? {} : { error: failure }),
        note,
      }),
      ...(image ? { image } : {}),
    };
  };
  try {
    if (!pictures || !ctx.saveCopy) return answered(computerUnavailable);
    const kept = await pictures.keep({
      runId: call.runId,
      threadId: at.threadId,
      toolCallId: call.toolCallId,
      deadlineAt: at.deadlineAt,
      dataClassification: call.dataClassification,
      name: picture.name,
      version: picture.url,
      source: picture.file,
      saveCopy: ctx.saveCopy,
    });
    const seen = await pictures.look({
      ...kept,
      runId: call.runId,
      modelRef: at.modelRef,
      deadlineAt: at.deadlineAt,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    return answered(seen, kept.shownPath);
  } catch (error) {
    ctx.signal?.throwIfAborted();
    console.error(
      JSON.stringify({
        event: "web.picture_not_kept",
        runId: call.runId,
        toolCallId: call.toolCallId,
        code: stableErrorCode(error),
        at: ctx.now(),
      }),
    );
    return answered(computerUnavailable);
  } finally {
    await picture.discard();
  }
}

interface ComputerCallTarget {
  readonly services: ProductionFileReadServices;
  readonly ctx: FileReadExecutionContext;
  readonly call: RuntimeToolInvocation;
  readonly threadId: string;
  readonly grant: HostDirectoryGrant;
  readonly tool: Tool;
}

async function assertStillOurs({ services, ctx, grant }: ComputerCallTarget): Promise<void> {
  ctx.signal?.throwIfAborted();
  await ctx.assertAuthority?.();
  const current = await services.directoryGrant(grant);
  if (hash(current?.grant ?? null) !== hash(grant)) throw new Error("CODING_CONTEXT_CHANGED");
  ctx.signal?.throwIfAborted();
}

async function saveComputerResult(
  { services, ctx, call, threadId, grant, tool }: ComputerCallTarget,
  executed: ProductionComputerToolResult,
  startedAt: string,
): Promise<RuntimeToolSettledResult> {
  const changes = await settleChanges(services, ctx, call, tool);
  const unsaved = changes ? conflictNote(changes) : null;
  const news = await tellNews(services, ctx, call, changes);
  const saveError =
    changes === null
      ? "COMPUTER_DRAFT_FAILED"
      : unsaved === null
        ? null
        : "COMPUTER_FILES_NOT_SAVED";
  const settled: RuntimeToolSettledResult = {
    dispatchState: "accepted",
    executionTiming: { startedAt, endedAt: ctx.now() },
    outcome: executed.isError || saveError !== null ? "failed" : "succeeded",
    resultRef: null,
    errorCode: saveError ?? executed.errorCode,
    externalActionId: null,
    modelContent: [
      unsaved,
      news,
      executed.modelContent,
      changes === null ? draftFailureNote : changes ? heldNote(changes) : null,
    ]
      .filter((part) => part !== null)
      .join("\n\n"),
    ...(executed.image ? { modelImages: [executed.image] } : {}),
  };
  await ctx.save("computer-result", settled);
  await recordFileChanges(services, ctx, call, threadId, grant, tool, changes);
  return settled;
}

async function saveUnknownResult({
  services,
  ctx,
  call,
  threadId,
  grant,
  tool,
}: ComputerCallTarget): Promise<RuntimeToolSettledResult> {
  const changes = await settleChanges(services, ctx, call, tool);
  const unsaved = changes ? conflictNote(changes) : null;
  const news = await tellNews(services, ctx, call, changes);
  const unknown: RuntimeToolSettledResult = {
    dispatchState: "possibly_sent",
    outcome: "result_unknown",
    resultRef: null,
    errorCode: "COMPUTER_RESULT_UNKNOWN",
    externalActionId: null,
    modelContent: [
      unsaved,
      news,
      "这次工具调用已经发到你的电脑里，但服务中途重启，没拿到结果，不知道有没有执行完。没有自动重做；需要的话先检查现状再决定。",
    ]
      .filter((line) => line !== null)
      .join("\n\n"),
  };
  await ctx.save("computer-result", unknown);
  await recordFileChanges(services, ctx, call, threadId, grant, tool, changes);
  return unknown;
}

async function followDispatchedCommand(
  target: ComputerCallTarget,
  command: {
    readonly startedAt: string;
    readonly maximumOutputBytes: number;
    readonly deadlineAt: string;
  },
): Promise<RuntimeToolSettledResult> {
  const { services, ctx, call } = target;
  const followed = await services.computer?.attach?.({
    ownerId: ctx.ownerId,
    runId: call.runId,
    toolCallId: call.toolCallId,
    maximumOutputBytes: command.maximumOutputBytes,
    deadlineAt: command.deadlineAt,
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  });
  await assertStillOurs(target);
  return followed
    ? saveComputerResult(target, followed, command.startedAt)
    : saveUnknownResult(target);
}

export async function resumeProductionComputerCommand(
  call: RuntimeToolInvocation,
  services: ProductionFileReadServices,
  ctx: FileReadExecutionContext,
): Promise<RuntimeToolSettledResult | undefined> {
  const context = (await ctx.load("context")) as
    | { readonly binding: CodingBinding; readonly tool: Tool; readonly expiresAt: string }
    | undefined;
  const grant = context?.binding.grant;
  if (!context || !grant || context.tool !== "bash" || !services.computer) return undefined;
  const threadId = context.binding.threadId;
  const target = { services, ctx, call, threadId, grant, tool: context.tool };
  await assertStillOurs(target);
  const finished = (await ctx.load("computer-result")) as RuntimeToolSettledResult | undefined;
  if (finished) {
    await recordFileChanges(services, ctx, call, threadId, grant, context.tool, undefined);
    return finished;
  }
  const dispatched = (await ctx.load("computer-dispatched")) as { at: string } | undefined;
  if (!dispatched) return undefined;
  return followDispatchedCommand(target, {
    startedAt: dispatched.at,
    maximumOutputBytes: context.binding.maximumBytes,
    deadlineAt: executionBound(context.expiresAt, call),
  });
}

async function withKeptFile(
  services: ProductionFileReadServices,
  result: RuntimeToolSettledResult,
): Promise<RuntimeToolSettledResult> {
  const { keptFile } = services;
  if (!keptFile || result.outcome !== "succeeded") return result;
  return { ...result, modelContent: await withKeptPath(result.modelContent, keptFile) };
}

const CHANGING_TOOLS: ReadonlySet<string> = new Set(["write", "edit", "bash"]);
const draftFailureNote =
  "这次改动还在这一轮的草稿里，没能收进真文件（COMPUTER_DRAFT_FAILED）。先别当它已经改好；可以再试一次，或者告诉用户。";

async function settleChanges(
  services: ProductionFileReadServices,
  ctx: FileReadExecutionContext,
  call: RuntimeToolInvocation,
  tool: string,
): Promise<ProductionDraftSettled | null | undefined> {
  const files = services.computer?.files;
  if (!files || !CHANGING_TOOLS.has(tool)) return undefined;
  try {
    const hold = await services.fileChanges?.holdFor(call.runId);
    return await files.settle({
      ownerId: ctx.ownerId,
      runId: call.runId,
      settleId: call.toolCallId,
      ...(hold ? { hold } : {}),
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "computer.draft_settle_failed",
        runId: call.runId,
        toolCallId: call.toolCallId,
        code: error instanceof Error ? error.message : "COMPUTER_DRAFT_FAILED",
        at: ctx.now(),
      }),
    );
    return null;
  }
}

async function tellNews(
  services: ProductionFileReadServices,
  ctx: FileReadExecutionContext,
  call: RuntimeToolInvocation,
  settled: ProductionDraftSettled | null | undefined,
): Promise<string | null> {
  const files = services.computer?.files;
  if (!files || ctx.answerNow?.() === false) return null;
  try {
    return newsNote(
      await files.tell({
        ownerId: ctx.ownerId,
        runId: call.runId,
        batch: call.toolBatchRef ?? call.toolCallId,
        ...(settled ? { settled } : {}),
      }),
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "computer.draft_news_failed",
        runId: call.runId,
        toolCallId: call.toolCallId,
        code: error instanceof Error ? error.message : "COMPUTER_DRAFT_FAILED",
        at: ctx.now(),
      }),
    );
    return null;
  }
}

async function recordFileChanges(
  services: ProductionFileReadServices,
  ctx: FileReadExecutionContext,
  call: RuntimeToolInvocation,
  threadId: string,
  grant: HostDirectoryGrant,
  tool: string,
  known: ProductionDraftSettled | null | undefined,
): Promise<void> {
  const files = services.computer?.files;
  const saveCopy = ctx.saveCopy;
  const recorder = services.fileChanges;
  if (!files || !saveCopy || !recorder || !CHANGING_TOOLS.has(tool) || known === null) return;
  const source = tool as ThreadArtifactSource;
  recorder.remember(call.runId, {
    threadId,
    grant,
    source,
    saveCopy,
    dataClassification: call.dataClassification,
  });
  if (await ctx.load("computer-artifacts")) return;
  const deadlineAt = new Date(Date.parse(ctx.now()) + 60_000).toISOString();
  try {
    const settled =
      known ??
      (await files.settle({ ownerId: ctx.ownerId, runId: call.runId, settleId: call.toolCallId }));
    await recorder.record({
      threadId,
      runId: call.runId,
      toolCallId: call.toolCallId,
      source,
      grant,
      settled,
      reader: files.reader(ctx.ownerId, deadlineAt),
      saveCopy,
      files,
    });
    await ctx.save("computer-artifacts", { at: ctx.now() });
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "thread.artifact.computer_record_failed",
        runId: call.runId,
        toolCallId: call.toolCallId,
        code: error instanceof Error ? error.message : "THREAD_ARTIFACT_COMPUTER_RECORD_FAILED",
        at: ctx.now(),
      }),
    );
  }
}
