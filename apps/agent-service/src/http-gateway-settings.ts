import type { DeviceConfiguration, RecentAuthenticationGuard } from "@himawari-agent/application";
import type { PairedDeviceService } from "@himawari-agent/platform-node";
import { DomainExpiry } from "./domain-expiry.js";
import type { HttpContext } from "./http-context.js";
import type { createProductionApprovalGateway } from "./production-approval-gateway.js";
import { ProductionDeviceControl } from "./production-device-control.js";
import { ProductionLoginDevicesControl } from "./production-login-devices-control.js";
import { ProductionMailboxControl } from "./production-mailbox-control.js";
import { ProductionMcpConnectionsControl } from "./production-mcp-connections-control.js";
import { flushSensitiveInterceptions } from "./production-model-egress.js";
import type { ProductionOwnMailbox } from "./production-own-mailbox.js";
import { ProductionOwnerPreferencesControl } from "./production-owner-preferences-control.js";
import { ProductionPushControl } from "./production-push-control.js";
import type { ProductionQuietHours } from "./production-quiet-hours.js";
import { ProductionQuietHoursControl } from "./production-quiet-hours-control.js";
import { ProductionSensitiveInterceptionsControl } from "./production-sensitive-interceptions-control.js";

export interface GatewaySettingControlsNeeds {
  readonly quietHours: ProductionQuietHours | undefined;
  readonly pairedDevices: PairedDeviceService;
  readonly deviceConfiguration: DeviceConfiguration;
  readonly ownMailbox: ProductionOwnMailbox | undefined;
  readonly recentAuthentication: RecentAuthenticationGuard;
}

export function gatewaySettingControls(
  http: HttpContext,
  {
    quietHours,
    pairedDevices,
    deviceConfiguration,
    ownMailbox,
    recentAuthentication,
  }: GatewaySettingControlsNeeds,
) {
  const { configuration, repository, clock, options, ownerId, agentId } = http;
  return {
    pushControl: new ProductionPushControl({
      configuration,
      store: repository.pushOutbox(),
      clock: { now: clock },
    }),
    ...(quietHours
      ? {
          quietHoursControl: new ProductionQuietHoursControl({
            configuration,
            quietHours,
            clock: { now: clock },
          }),
        }
      : {}),
    ownerPreferencesControl: new ProductionOwnerPreferencesControl({
      configuration,
      store: repository.ownerPreferences(),
      clock: { now: clock },
    }),
    sensitiveInterceptionsControl: new ProductionSensitiveInterceptionsControl({
      configuration,
      store: repository.sensitiveInterceptions(),
      clock: { now: clock },
      beforeRead: () => flushSensitiveInterceptions(repository),
    }),
    deviceControl: new ProductionDeviceControl({
      configuration,
      devices: pairedDevices,
      deviceConfiguration: () => deviceConfiguration,
      ...(options.deviceActions ? { abilities: options.deviceActions.service } : {}),
      clock: { now: clock },
    }),
    ...(ownMailbox
      ? {
          mailboxControl: new ProductionMailboxControl({
            scope: { ownerId, agentId },
            mailbox: ownMailbox,
            ...(options.vault ? { vault: options.vault } : {}),
            signature: async () => {
              const { locale } = await repository.ownerPreferences().read({ ownerId, agentId });
              return (await options.ownMailbox?.sending?.signature(locale ?? "zh-CN")) ?? null;
            },
            expiry: new DomainExpiry({
              domain: ownMailbox.domain,
              now: () => Date.parse(clock()),
            }),
            clock: { now: clock },
          }),
        }
      : {}),
    loginDevicesControl: new ProductionLoginDevicesControl({
      configuration,
      state: repository.sessionDeviceState(),
      recentAuthentication,
      clock: { now: clock },
    }),
    ...(options.mcpRead
      ? {
          mcpConnectionsControl: new ProductionMcpConnectionsControl({
            configuration,
            store: repository.mcpConnections(),
            ...(options.memory?.externalProposals
              ? { proposals: options.memory.externalProposals }
              : {}),
            ...(options.memory?.mcpSync ? { projects: options.memory.mcpSync } : {}),
            authorization: options.mcpRead.authorization,
            minute: (connectionId) =>
              options.mcpRead?.read.minuteUsage(connectionId) ?? {
                reads: 0,
                hookReads: 0,
              },
            hookReadsPerMinute: options.mcpRead.read.hookReadsPerMinute,
            timeZone: options.ownerTimeZone,
            clock: { now: clock },
          }),
        }
      : {}),
  } satisfies Partial<Parameters<typeof createProductionApprovalGateway>[0]>;
}
