import { createHash } from "node:crypto";
import {
  ApplicationPortError,
  type ClockPort,
  type DataClassification,
  type HostDirectoryGrant,
  hostDirectoryGrantStateKey,
  type IdGeneratorPort,
  isModelVisible,
  type PayloadProtectorPort,
  PORT_ERROR_CODES,
  type ProductConfiguration,
  type RunExecutionPolicy,
  type RunExecutionSource,
  type RunPayloadArtifactPort,
  runArtifactKey,
  usualThinkingLevel,
  type WebProviderId,
  webProviderChain,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  CHAT_CAPABILITIES_HEADER,
  CHAT_CAPABILITIES_RUNTIME_ENVIRONMENT,
  CHAT_CAPABILITIES_SANDBOX_COMMANDS,
  CHAT_CAPABILITIES_SANDBOX_OFFLINE,
  CHAT_CAPABILITIES_SEARCH,
  CHAT_CAPABILITIES_TWO_COMPUTERS,
  CHAT_CAPABILITIES_WORKSPACE,
  CHAT_CAPABILITIES_WORKSPACE_COMMANDS,
  CHAT_CAPABILITIES_WORKSPACE_FILE_CARDS,
  CHAT_IDENTITY,
  CHAT_LOOK_SECTION,
  CHAT_RUNTIME_ENVIRONMENT_DEVICE_NOW,
  CHAT_RUNTIME_ENVIRONMENT_FETCH,
  CHAT_RUNTIME_ENVIRONMENT_FOOTER,
  CHAT_RUNTIME_ENVIRONMENT_HEADER,
  CHAT_RUNTIME_ENVIRONMENT_NO_CODING,
  CHAT_RUNTIME_ENVIRONMENT_NO_FETCH,
  CHAT_RUNTIME_ENVIRONMENT_NO_SEARCH,
  CHAT_RUNTIME_ENVIRONMENT_NO_WORKSPACE,
  CHAT_RUNTIME_ENVIRONMENT_SANDBOX_COMMANDS,
  CHAT_RUNTIME_ENVIRONMENT_SEARCH,
  CHAT_RUNTIME_ENVIRONMENT_WORKSPACE,
  CHAT_SOUL_SECTION,
  PROJECT_COORDINATOR_IDENTITY,
  renderPrompt,
  SUBTHREAD_IDENTITY,
} from "@himawari-agent/prompt-catalog";
import { COMPUTER_WORKSPACE } from "@himawari-agent/runtime-sandbox/computers";
import type { ComputerCommands } from "./computer-commands.js";
import type { MainModelChoice } from "./main-model.js";

async function ownSections(read: {
  readonly looksLike?: () => Promise<string | undefined>;
  readonly soul?: () => Promise<{ readonly version: number; readonly text: string } | undefined>;
}): Promise<string[]> {
  const [looksLike, soul] = await Promise.all([read.looksLike?.(), read.soul?.()]);
  return [
    ...(looksLike ? [renderPrompt(CHAT_LOOK_SECTION, { looksLike })] : []),
    ...(soul
      ? [renderPrompt(CHAT_SOUL_SECTION, { version: String(soul.version), soul: soul.text })]
      : []),
  ];
}

export function createProductionRunPolicy(options: {
  readonly configuration: ProductConfiguration;
  readonly artifacts: RunPayloadArtifactPort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly mainModel?: { forRun(): Promise<MainModelChoice> };
  readonly thinkingLevelsOf?: (modelRef: string) => readonly string[];
  readonly workspaceRoot?: () => Promise<string | null>;
  readonly computerCommands?: () => ComputerCommands | undefined;
  readonly statusBoard?: (input: {
    readonly threadId: string;
    readonly dataClassification: DataClassification;
  }) => Promise<string | undefined>;
  readonly proposalBoard?: (threadId: string) => Promise<string | undefined>;
  readonly unneededBoard?: (threadId: string) => Promise<string | undefined>;
  readonly conditionBoard?: (
    threadId: string,
    wokenByEvent: boolean,
  ) => Promise<string | undefined>;
  readonly approvalBoard?: (threadId: string) => Promise<string | undefined>;
  readonly unhandledBoard?: (threadId: string) => Promise<string | undefined>;
  readonly missedBoard?: (threadId: string) => Promise<string | undefined>;
  readonly reviewBoard?: (threadId: string) => Promise<string | undefined>;
  readonly onlineComputers?: boolean;
  readonly owedBoard?: (threadId: string) => Promise<string | undefined>;
  readonly recoveryBoard?: (threadId: string) => Promise<string | undefined>;
  readonly skillIndex?: (
    contextWindow: number | undefined,
    runId: RunExecutionSource["runId"],
  ) => Promise<string | undefined>;
  readonly projectBoard?: (threadId: string) => Promise<string | undefined>;
  readonly looksLike?: () => Promise<string | undefined>;
  readonly soul?: () => Promise<{ readonly version: number; readonly text: string } | undefined>;
  readonly runsInSubthread?: (runId: RunExecutionSource["runId"]) => Promise<boolean>;
}): (source: RunExecutionSource) => Promise<RunExecutionPolicy> {
  const { configuration } = options;
  const policy = configuration.runPolicy;
  const primary = configuration.modelDescriptors.find(({ role }) => role === "primary");
  if (!policy || !primary)
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "RUN_POLICY_CONFIGURATION_INCOMPLETE",
    );
  return async (source) => {
    if (source.ownerId !== configuration.ownerId || source.agentId !== configuration.agentId)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "RUN_POLICY_SCOPE_MISMATCH",
      );
    const chosen = source.modelSelection
      ? configuration.modelDescriptors.find(
          (model) => model.ref === source.modelSelection?.modelRef && model.role !== "embedding",
        )
      : undefined;
    const selection =
      chosen || !source.modelSelection?.inherited ? source.modelSelection : undefined;
    const requested = selection ? chosen : primary;
    const automatic =
      requested?.ref === primary.ref ? await options.mainModel?.forRun() : undefined;
    const selected =
      (automatic && configuration.modelDescriptors.find(({ ref }) => ref === automatic.modelRef)) ??
      requested;
    if (!selected || !isModelVisible(source.dataClassification))
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "RUN_POLICY_MODEL_DISCLOSURE_DENIED",
      );
    const project = source.threadId ? await options.projectBoard?.(source.threadId) : undefined;
    const skillIndex = options.skillIndex
      ? await options.skillIndex(
          "contextWindow" in selected ? selected.contextWindow : undefined,
          source.runId,
        )
      : undefined;
    const capabilities = runCapabilityNotice({
      coding: policy.coding !== undefined,
      online: options.onlineComputers === true,
      ...(skillIndex === undefined ? {} : { skillIndex }),
    });
    const board =
      source.threadId && options.statusBoard
        ? await options.statusBoard({
            threadId: source.threadId,
            dataClassification: source.dataClassification,
          })
        : undefined;
    const commands = policy.coding ? options.computerCommands?.() : undefined;
    const modelRef = automatic?.modelRef ?? selected.ref;
    const levels = options.thinkingLevelsOf?.(modelRef) ?? [];
    const thinkingLevel = usualThinkingLevel(levels, {
      byOwner: selection?.thinkingLevel,
      byExam: automatic?.thinkingLevel,
    });
    const notice = runtimeEnvironmentNotice({
      coding: policy.coding !== undefined,
      workspaceRoot: policy.coding && options.workspaceRoot ? await options.workspaceRoot() : null,
      ...(commands ? { computerCommands: commands } : {}),
      ...(policy.publicSearch
        ? { publicSearch: { providers: policy.publicSearch.providers } }
        : {}),
      ...(policy.publicFetch
        ? {
            publicFetch: {
              providers: policy.publicFetch.providers,
              maximumBytes: policy.publicFetch.maximumBytes,
            },
          }
        : {}),
    });
    const proposals =
      source.threadId && options.proposalBoard
        ? await options.proposalBoard(source.threadId)
        : undefined;
    const unneeded =
      source.threadId && options.unneededBoard
        ? await options.unneededBoard(source.threadId)
        : undefined;
    const conditions =
      source.threadId && options.conditionBoard
        ? await options.conditionBoard(source.threadId, source.sourceType !== "user_message")
        : undefined;
    const approvals =
      source.threadId && options.approvalBoard
        ? await options.approvalBoard(source.threadId)
        : undefined;
    const unhandled =
      source.threadId && options.unhandledBoard
        ? await options.unhandledBoard(source.threadId)
        : undefined;
    const missed =
      source.threadId && options.missedBoard
        ? await options.missedBoard(source.threadId)
        : undefined;
    const reviews =
      source.threadId && options.reviewBoard
        ? await options.reviewBoard(source.threadId)
        : undefined;
    const owed =
      source.threadId && options.owedBoard ? await options.owedBoard(source.threadId) : undefined;
    const recovery =
      source.threadId && options.recoveryBoard
        ? await options.recoveryBoard(source.threadId)
        : undefined;
    const everything = [
      notice,
      board,
      proposals,
      unneeded,
      missed,
      conditions,
      reviews,
      owed,
      recovery,
      approvals,
      unhandled,
    ];
    const environment = (
      project === undefined ? everything : [CHAT_RUNTIME_ENVIRONMENT_DEVICE_NOW.text, project]
    )
      .filter(Boolean)
      .join("\n\n");
    const inSubthread =
      project === undefined && (await options.runsInSubthread?.(source.runId)) === true;
    const sections =
      project === undefined
        ? [
            inSubthread ? SUBTHREAD_IDENTITY.text : HIMAWARI_IDENTITY,
            capabilities,
            ...(inSubthread ? [] : await ownSections(options)),
          ]
        : [PROJECT_COORDINATOR_IDENTITY.text];
    const identity = {
      runId: source.runId,
      purpose: "context" as const,
      operationKey: runArtifactKey(
        "run-system-instruction",
        `v7:${createHash("sha256").update(JSON.stringify(sections)).digest("hex")}`,
      ),
    };
    let instruction = await options.artifacts.lookup(identity);
    if (!instruction) {
      const payload = await options.protector.protect({
        ownerId: source.ownerId,
        agentId: source.agentId,
        ref: options.ids.next("run-system-instruction"),
        plaintext: new TextEncoder().encode(sections.join("\n\n")),
        dataClassification: source.dataClassification,
        contentType: "text/plain",
        createdAt: options.clock.now(),
      });
      instruction = (await options.artifacts.commit({ ...identity, payload })).artifact;
    }
    const environmentIdentity = {
      runId: source.runId,
      purpose: "context" as const,
      operationKey: runArtifactKey(
        "run-runtime-environment",
        `v1:${createHash("sha256").update(environment).digest("hex")}`,
      ),
    };
    let environmentArtifact = await options.artifacts.lookup(environmentIdentity);
    if (!environmentArtifact) {
      const payload = await options.protector.protect({
        ownerId: source.ownerId,
        agentId: source.agentId,
        ref: options.ids.next("run-runtime-environment"),
        plaintext: new TextEncoder().encode(environment),
        dataClassification: source.dataClassification,
        contentType: "text/plain",
        createdAt: options.clock.now(),
      });
      environmentArtifact = (await options.artifacts.commit({ ...environmentIdentity, payload }))
        .artifact;
    }
    return Object.freeze({
      modelRef,
      ...(thinkingLevel ? { thinkingLevel } : {}),
      systemInstructionRef: instruction.payloadRef,
      policyVersion: policy.version,
      policies: [],
      capabilities: [],
      runtimeEnvironmentRef: environmentArtifact.payloadRef,
      memoryLimit: policy.memoryLimit,
      ...(project === undefined ? {} : { ownThreadOnly: true as const }),
    });
  };
}

type RunPolicy = ReturnType<typeof createProductionRunPolicy>;

export function observingRunPolicy(
  policy: RunPolicy,
  observe: (
    source: Parameters<RunPolicy>[0],
    decided: Awaited<ReturnType<RunPolicy>>,
  ) => Promise<void>,
): RunPolicy {
  return async (source) => {
    const decided = await policy(source);
    await observe(source, decided);
    return decided;
  };
}

export const HIMAWARI_IDENTITY = CHAT_IDENTITY.text;

export function runCapabilityNotice(input: {
  readonly coding: boolean;
  readonly online?: boolean;
  readonly skillIndex?: string;
}): string {
  return [
    CHAT_CAPABILITIES_HEADER.text,
    CHAT_CAPABILITIES_RUNTIME_ENVIRONMENT.text,
    ...(input.coding
      ? [
          (input.online ? CHAT_CAPABILITIES_TWO_COMPUTERS : CHAT_CAPABILITIES_SANDBOX_OFFLINE).text,
          CHAT_CAPABILITIES_SANDBOX_COMMANDS.text,
          CHAT_CAPABILITIES_WORKSPACE.text,
          CHAT_CAPABILITIES_WORKSPACE_COMMANDS.text,
          CHAT_CAPABILITIES_WORKSPACE_FILE_CARDS.text,
        ]
      : []),
    ...(input.skillIndex ? [input.skillIndex] : []),
    CHAT_CAPABILITIES_SEARCH.text,
  ].join("\n");
}

export function webProviderNames(providers: readonly WebProviderId[] | undefined): string {
  const [first, ...rest] = webProviderChain(providers).map((provider) => provider.displayName);
  return rest.length ? `${first}（失败时依次改用 ${rest.join("、")}）` : `${first}`;
}

export function runtimeEnvironmentNotice(input: {
  readonly coding: boolean;
  readonly workspaceRoot: string | null;
  readonly computerCommands?: ComputerCommands;
  readonly publicSearch?: { readonly providers?: readonly WebProviderId[] | undefined };
  readonly publicFetch?: {
    readonly providers?: readonly WebProviderId[] | undefined;
    readonly maximumBytes: number;
  };
}): string {
  const lines = [CHAT_RUNTIME_ENVIRONMENT_HEADER.text];
  if (input.coding) {
    if (input.computerCommands)
      lines.push(
        renderPrompt(CHAT_RUNTIME_ENVIRONMENT_SANDBOX_COMMANDS, {
          available: input.computerCommands.available.join("、"),
          unavailable: input.computerCommands.unavailable.join("、"),
        }),
      );
    lines.push(
      input.workspaceRoot
        ? renderPrompt(CHAT_RUNTIME_ENVIRONMENT_WORKSPACE, { workspaceRoot: input.workspaceRoot })
        : CHAT_RUNTIME_ENVIRONMENT_NO_WORKSPACE.text,
    );
  } else lines.push(CHAT_RUNTIME_ENVIRONMENT_NO_CODING.text);
  lines.push(
    CHAT_RUNTIME_ENVIRONMENT_DEVICE_NOW.text,
    input.publicSearch
      ? renderPrompt(CHAT_RUNTIME_ENVIRONMENT_SEARCH, {
          providers: webProviderNames(input.publicSearch.providers),
        })
      : CHAT_RUNTIME_ENVIRONMENT_NO_SEARCH.text,
    input.publicFetch
      ? renderPrompt(CHAT_RUNTIME_ENVIRONMENT_FETCH, {
          providers: webProviderNames(input.publicFetch.providers),
          maximumKib: String(Math.floor(input.publicFetch.maximumBytes / 1024)),
        })
      : CHAT_RUNTIME_ENVIRONMENT_NO_FETCH.text,
    CHAT_RUNTIME_ENVIRONMENT_FOOTER.text,
  );
  return lines.join("\n");
}

export function configuredWorkspaceGrant(
  configuration: ProductConfiguration,
  repository: Pick<SqliteProductStateRepository, "readScopedState">,
  clock: ClockPort,
): () => Promise<HostDirectoryGrant | null> {
  return async () => {
    const route = configuration.runPolicy?.coding;
    if (!route) return null;
    const stored = await repository.readScopedState(
      configuration.ownerId,
      configuration.agentId,
      hostDirectoryGrantStateKey(route.grantId),
    );
    const grant = stored?.value as unknown as HostDirectoryGrant | undefined;
    if (
      !grant ||
      grant.id !== route.grantId ||
      grant.hostId !== route.hostId ||
      grant.revokedAt ||
      grant.expiresAt <= clock.now() ||
      typeof grant.displayPath !== "string"
    )
      return null;
    return grant;
  };
}

export function configuredWorkspaceRoot(
  configuration: ProductConfiguration,
  repository: Pick<SqliteProductStateRepository, "readScopedState">,
  clock: ClockPort,
): () => Promise<string | null> {
  const grant = configuredWorkspaceGrant(configuration, repository, clock);
  const computer = Boolean(configuration.runPolicy?.userComputers);
  return async () => {
    const found = await grant();
    if (!found) return null;
    return computer ? COMPUTER_WORKSPACE : found.displayPath;
  };
}
