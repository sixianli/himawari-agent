import type { AgentId, OwnerId, PairedDeviceStorePort } from "@himawari-agent/application";
import { chatSettingsCatalog } from "@himawari-agent/gateway-contracts";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { ComputerCommands } from "./computer-commands.js";
import {
  appAbilitySource,
  builtInAbilitySources,
  ProductionAbilities,
} from "./production-abilities.js";
import type { InboxRunRegistry } from "./production-inbox-delivery.js";
import { ProductionOwed } from "./production-owed.js";
import type { ProductionPerceptionToolsOptions } from "./production-perception-tools.js";
import { toolsThatCount } from "./production-phone-practice.js";
import type { ProductionSkills } from "./production-skill-composition.js";
import type { ThreadId } from "./tenant-runtime-parts.js";
import { builtPart, type TenantContext } from "./tenant-runtime-parts.js";
import type { CodingNetworkFacts } from "./workspace-auto-authorization.js";

export interface OwedNeeds {
  readonly skills: ProductionSkills;
  readonly pairedDevices: PairedDeviceStorePort;
  readonly perceptionScope: { ownerId: OwnerId; agentId: AgentId };
  readonly deviceActionTools: Required<
    Pick<ProductionPerceptionToolsOptions, "actions" | "offered" | "turnedOff" | "perform">
  > &
    Pick<ProductionPerceptionToolsOptions, "handOver">;
  readonly computerCommands: (() => ComputerCommands | undefined) | undefined;
  readonly workspaceNetwork: CodingNetworkFacts | undefined;
  readonly mainThreadOf: { read: () => Promise<ThreadId | undefined> };
  readonly inboxRuns: InboxRunRegistry;
}

export function startOwed(
  tenant: TenantContext,
  {
    skills,
    pairedDevices,
    perceptionScope,
    deviceActionTools,
    computerCommands,
    workspaceNetwork,
    mainThreadOf,
    inboxRuns,
  }: OwedNeeds,
) {
  const {
    configuration,
    repository,
    parts,
    clock,
    errorOutput,
    payloads,
    protector,
    ownerTimeZone,
    lifecycle,
  } = tenant;
  const owed: ProductionOwed = new ProductionOwed({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    store: repository.owed(),
    abilities: new ProductionAbilities({
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      store: repository.owed(),
      sources: [
        ...builtInAbilitySources({
          tools: async () =>
            toolsThatCount(
              await builtPart(parts, "tools").mainConversationTools(),
              configuration.runPolicy?.phone?.line.endpoint,
            ),
          skills: () => skills.book.usable(),
          devices: () => pairedDevices.listDevices(perceptionScope),
          deviceActions: () => deviceActionTools.actions(),
          offered: (device) => deviceActionTools.offered(device),
          mailAccounts: async () => (await parts.proactive?.mailAccounts()) ?? [],
          ownMailbox: () =>
            parts.ownMailbox && {
              address: parts.ownMailbox.address,
              sends: configuration.runPolicy?.mailbox?.sendingService !== undefined,
            },
          settings: chatSettingsCatalog,
          commands: async () =>
            configuration.runPolicy?.coding ? (computerCommands?.()?.available ?? []) : [],
          networkDomains: () => workspaceNetwork?.allowedDomains ?? [],
          browserOnMac: () => parts.macChrome?.connected() === true,
          model: () => parts.mainConversationModel,
        }),
        appAbilitySource({
          connections: {
            list: async () => (await parts.appConnections?.list()) ?? [],
            tools: async (name) => parts.appConnections?.tools(name),
          },
          now: () => Date.parse(clock.now()),
          onToolsFailure: (error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "abilities.app_tools_failed",
              code: stableErrorCode(error),
            }),
        }),
      ],
      clock: { now: () => clock.now() },
      onSourceFailure: (source, error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "abilities.source_failed",
          source,
          code: stableErrorCode(error),
        }),
    }),
    payloads,
    protector,
    clock: { now: () => clock.now() },
    timeZone: ownerTimeZone,
    mainThread: mainThreadOf,
    runs: inboxRuns,
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "owed.failed",
        code: stableErrorCode(error),
      }),
  });
  parts.owedThings = owed;
  lifecycle.register({
    name: "owed-things",
    stopAccepting: () => owed.stop(),
    close: () => undefined,
  });
  return owed;
}
