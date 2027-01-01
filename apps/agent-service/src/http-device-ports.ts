import type { PairedDeviceScope, ThreadExecutionProjection } from "@himawari-agent/application";
import {
  type buildHttpGatewayServer,
  type DevicePasswordsPort,
  ImagesApiPictureMaker,
} from "@himawari-agent/platform-node";
import { UserComputerClient } from "@himawari-agent/runtime-sandbox/computers";
import { deviceConnections } from "./http-app.js";
import type { HttpContext } from "./http-context.js";
import { MadeLooks } from "./made-looks.js";
import { leftHandOvers } from "./production-browser-hand-overs.js";
import { deviceBrowser, deviceBrowserLive } from "./production-browser-tools.js";
import type { ProductionChatApps } from "./production-chat-apps.js";
import { ProductionLooks } from "./production-looks.js";
import type { MacChromeBridge, MacChromeIdentity } from "./production-mac-chrome.js";
import { resolveConfiguredSecretRequirement } from "./production-model-composition.js";
import type { SecretReader } from "./production-speech.js";
import type { ProductionVoice } from "./production-voice.js";

export interface DeviceWorkPortsNeeds {
  readonly execution: ThreadExecutionProjection;
  readonly passwords: DevicePasswordsPort;
  readonly chatApps: ProductionChatApps | undefined;
  readonly voice: ProductionVoice | null;
  readonly secrets: SecretReader;
}

function createMadeLooks(
  { configuration, options, ownerId, agentId, repository, clock, payloadProtector }: HttpContext,
  secrets: SecretReader,
): MadeLooks | undefined {
  const { pictureMaker } = configuration;
  const { judge } = options;
  if (!pictureMaker || !judge) return undefined;
  const secret = resolveConfiguredSecretRequirement(configuration, pictureMaker.secretRef);
  if (secret === null) throw new Error("PICTURE_MAKER_SECRET_MISSING");
  return new MadeLooks({
    configuration,
    maker: new ImagesApiPictureMaker({
      configuration: pictureMaker,
      key: async () => (await secrets.resolve(secret.secretRef, secret.secretVersion)).trim(),
    }),
    drawing: pictureMaker,
    judge,
    store: repository.madeLooks(),
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    clock: { now: clock },
    onPictures: () => options.threadSignals?.lookChanged(),
    onFailure: (failure) => options.onHomeDiagnostic?.({ event: "look.not_drawn", ...failure }),
  });
}

export function deviceWorkPorts(
  http: HttpContext,
  { execution, passwords, chatApps, voice, secrets }: DeviceWorkPortsNeeds,
) {
  const { configuration, options, ownerId, agentId, repository, clock } = http;
  const made = createMadeLooks(http, secrets);
  const looks = new ProductionLooks({
    configuration,
    ...(made ? { made } : {}),
    store: repository.ownerLooks(),
    clock: { now: clock },
    onChanged: () => options.threadSignals?.lookChanged(),
  });
  return {
    ...(configuration.runPolicy?.userComputers &&
    configuration.runPolicy.browser &&
    options.browserTools
      ? {
          ...(options.macChrome
            ? {
                openBrowserChrome: (identity: MacChromeIdentity) =>
                  (options.macChrome as MacChromeBridge).open(identity),
              }
            : {}),
          openBrowserLive: deviceBrowserLive({
            ownerId,
            agentId,
            threads: execution,
            computers: new UserComputerClient(configuration.runPolicy.userComputers.socketPath),
            leftHandOvers: leftHandOvers({
              ownerId,
              agentId,
              store: repository.authorizationStore(),
            }),
            openingAgain: options.browserTools.openingAgain.bind(options.browserTools),
            control: {
              limitMs: configuration.runPolicy.browser.handOver.controlSeconds * 1000,
              warnMs: configuration.runPolicy.browser.handOver.warnSeconds * 1000,
            },
            onMac: options.browserTools.onMac.bind(options.browserTools),
            noticeTrouble: options.browserTools.noticeTrouble,
            shownSession: options.browserTools.shownSession.bind(options.browserTools),
          }),
        }
      : {}),
    ...(options.deviceNotifications
      ? {
          notifications: {
            hub: options.deviceNotifications.hub,
            presence: options.deviceNotifications.presence,
            settled: async ({ scope, ids }) =>
              scope.ownerId === ownerId && scope.agentId === agentId
                ? ((await options.deviceNotifications?.settled(ids)) ?? [])
                : [],
          },
        }
      : {}),
    ...(options.deviceActions
      ? {
          actions: {
            service: (scope) =>
              scope.ownerId === ownerId && scope.agentId === agentId
                ? options.deviceActions?.service
                : undefined,
            hub: options.deviceActions.hub,
          },
        }
      : {}),
    ...(options.vault
      ? {
          vault: (scope: PairedDeviceScope) =>
            scope.ownerId === ownerId && scope.agentId === agentId ? options.vault : undefined,
        }
      : {}),
    passwords: (scope: PairedDeviceScope) =>
      scope.ownerId === ownerId && scope.agentId === agentId ? passwords : undefined,
    ...(options.browserTools
      ? (() => {
          const port = deviceBrowser({
            ownerId,
            agentId,
            threads: execution,
            tools: options.browserTools,
            ...(options.macChrome
              ? { chrome: () => (options.macChrome as MacChromeBridge).status() }
              : {}),
          });
          return {
            browser: (scope: PairedDeviceScope) =>
              scope.ownerId === ownerId && scope.agentId === agentId ? port : undefined,
          };
        })()
      : {}),
    ...(options.proactive || options.appConnections
      ? {
          connections: (scope: PairedDeviceScope) =>
            scope.ownerId === ownerId && scope.agentId === agentId
              ? deviceConnections(options.proactive, options.appConnections, options.appProfiles)
              : undefined,
        }
      : {}),
    looks: (scope: PairedDeviceScope) =>
      scope.ownerId === ownerId && scope.agentId === agentId ? looks : undefined,
    ...(options.serviceLogos
      ? {
          serviceLogos: (scope: PairedDeviceScope) =>
            scope.ownerId === ownerId && scope.agentId === agentId
              ? options.serviceLogos
              : undefined,
        }
      : {}),
    ...(chatApps
      ? {
          chatApps: (scope: PairedDeviceScope) =>
            scope.ownerId === ownerId && scope.agentId === agentId
              ? chatApps.devicePort()
              : undefined,
        }
      : {}),
    ...(voice
      ? {
          voice: {
            open: (request) => voice.calls.open(request),
            show: (from, picture) => voice.calls.show(from, picture),
            read: (from, takenAtMs, words) => voice.calls.read(from, takenAtMs, words),
            close: () => voice.calls.close(),
          },
        }
      : {}),
  } satisfies Partial<NonNullable<Parameters<typeof buildHttpGatewayServer>[0]["devices"]>>;
}
