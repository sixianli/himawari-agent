import path from "node:path";
import {
  type AgentId,
  DEVICE_ACTION_OPEN_STATES,
  type OwnerId,
  PERCEPTION_CONFIGURATION_DEFAULTS,
  type ToolActionRegistry,
  VaultService,
} from "@himawari-agent/application";
import {
  type DeviceActionHub,
  NodeVaultCrypto,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { ownMailFilePlacer } from "./own-mail-files.js";
import type { OwnerAllowances } from "./owner-allowances.js";
import type { OwnerScopeAuthorization } from "./owner-scope-authorization.js";
import { BROWSER_DOWNLOADS_DIRECTORY } from "./production-browser-files.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import { productionDeviceAccessAsks } from "./production-device-access-asks.js";
import { productionDeviceActionAuthorization } from "./production-device-action-authorization.js";
import { ProductionDeviceActionFiles } from "./production-device-action-files.js";
import { productionDeviceActionRun } from "./production-device-action-run.js";
import { createProductionDeviceActions } from "./production-device-actions.js";
import {
  DEVICE_PHOTOS_DIRECTORY,
  ProductionDeviceLateReads,
} from "./production-device-late-reads.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import { configuredWorkspaceGrant } from "./production-run-policy.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface DeviceWorkNeeds {
  readonly perceptionScope: { ownerId: OwnerId; agentId: AgentId };
  readonly computer: ProductionComputerTools | undefined;
  readonly deviceActionHub: DeviceActionHub;
  readonly ownerScope: OwnerScopeAuthorization;
  readonly toolActions: ToolActionRegistry;
  readonly ownerAllowances: OwnerAllowances;
  readonly modelComposition: ProductionConfiguredModelComposition;
}

export function startDeviceWork(
  tenant: TenantContext,
  {
    perceptionScope,
    computer,
    deviceActionHub,
    ownerScope,
    toolActions,
    ownerAllowances,
    modelComposition,
  }: DeviceWorkNeeds,
) {
  const {
    repository,
    parts,
    clock,
    configuration,
    errorOutput,
    ownerTimeZone,
    payloads,
    protector,
  } = tenant;
  const vault = new VaultService({
    store: repository.vault(),
    crypto: new NodeVaultCrypto(),
    notifier: {
      approvalNeeded: async (input) => {
        await parts.applePush?.requestVaultApproval(input);
      },
      codeNeeded: async (input) => {
        if (!parts.applePush) throw new Error("VAULT_CODE_NO_PUSH");
        await parts.applePush.requestVaultCode(input);
      },
    },
    now: () => new Date(clock.now()),
  });
  const deviceActionStore = repository.deviceActions();
  const requestScope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
  parts.phoneRequests.watch("vault_approval", async () =>
    (await repository.vault().listPendingRequests({ ...requestScope, now: clock.now() })).map(
      ({ id }) => id,
    ),
  );
  parts.phoneRequests.watch("vault_code", async () =>
    vault.pendingCodes(requestScope).map(({ id }) => id),
  );
  parts.phoneRequests.watch("device_action", async () =>
    (
      await deviceActionStore.list({
        ...requestScope,
        deviceId: null,
        states: DEVICE_ACTION_OPEN_STATES,
        limit: 200,
      })
    ).map(({ id }) => id),
  );
  const perceptionConfiguration = () =>
    configuration.runPolicy?.perception ?? PERCEPTION_CONFIGURATION_DEFAULTS;
  const deviceActionFiles = new ProductionDeviceActionFiles({
    directory: path.join(configuration.stateRoot, "data", "device-action-files"),
    action: (id) => deviceActionStore.read({ ...perceptionScope, id }),
    handedOver: async (deviceId, actionId) =>
      parts.deviceActions?.service.sentFile(deviceId, actionId),
    keptMilliseconds: () => perceptionConfiguration().actionExpirySeconds * 1000,
    now: () => Date.parse(clock.now()),
  });
  deviceActionFiles.clearAbandoned();
  const lateFilesGrant = configuredWorkspaceGrant(configuration, repository, clock);
  const placeLateFiles = (directory: string) =>
    ownMailFilePlacer({
      ownerId: configuration.ownerId,
      computer,
      grant: lateFilesGrant,
      inlineTokens: 0,
      directory,
      now: () => new Date(clock.now()),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "device_action.late_file_failed",
          error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
        }),
    });
  const placeLatePhotos = placeLateFiles(DEVICE_PHOTOS_DIRECTORY);
  const placeLateDownloads = placeLateFiles(BROWSER_DOWNLOADS_DIRECTORY);
  const deviceLateReads = new ProductionDeviceLateReads({
    bringFiles: async (record) => {
      const { originals } = await deviceActionFiles.take({
        ownerId: configuration.ownerId,
        deviceId: record.deviceId,
        actionId: record.id,
      });
      const place = record.action.startsWith("photos.") ? placeLatePhotos : placeLateDownloads;
      return place(originals.map((file) => ({ key: record.id, ...file })));
    },
    runs: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
    timeZone: ownerTimeZone,
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "device_action.late_read_failed",
        error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
      }),
  });
  const deviceActions = createProductionDeviceActions({
    lateReads: deviceLateReads,
    access: productionDeviceAccessAsks({
      ownerScope,
      registry: toolActions,
      locale: async () =>
        (await repository.ownerPreferences().read(perceptionScope)).locale ?? "zh-CN",
      deviceName: async (deviceId) =>
        (await repository.pairedDevices().listDevices(perceptionScope)).find(
          ({ id }) => id === deviceId,
        )?.name ?? deviceId,
      wanted: (runId) => deviceLateReads.wantedByOwner(runId),
    }),
    run: productionDeviceActionRun({ ...requestScope, repository, live: () => parts.live }),
    scope: perceptionScope,
    store: deviceActionStore,
    files: deviceActionFiles,
    perception: repository.perception(),
    devices: repository.pairedDevices().listDevices,
    ledger: repository.decisionLedger(),
    payloads,
    protector,
    delivery: deviceActionHub,
    configuration: perceptionConfiguration,
    timeZone: ownerTimeZone,
    now: () => clock.now(),
    authorization: productionDeviceActionAuthorization({ ownerScope, registry: toolActions }),
    standing: {
      active: (ability) => ownerAllowances.activeForAbility(ability),
      withdraw: (ability) => ownerAllowances.withdrawForAbility(ability),
    },
    openRequests: deviceLateReads.opening({
      requestOpen: async (input) => {
        await parts.applePush?.requestOpen(input);
      },
    }),
    onReadFailed: (failure) =>
      writeServiceDiagnostic(errorOutput, { component: "agent-service", ...failure }),
  });
  parts.deviceActions = deviceActions;
  const modelAcceptsImages = async (modelRef: string) => {
    const models = modelComposition?.composition.piModels;
    if (!models || modelRef.length === 0) return false;
    return (await models.resolve(modelRef)).model.input.includes("image");
  };
  return {
    deviceActions,
    perceptionConfiguration,
    modelAcceptsImages,
    vault,
    deviceActionFiles,
    deviceLateReads,
  };
}
