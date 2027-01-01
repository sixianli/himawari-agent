import {
  DEVICE_HARD_LIMITS,
  type GatewayAuthenticationContext,
  type PairedDeviceScope,
} from "@himawari-agent/application";
import type { FastifyInstance } from "fastify";
import { registerAccountRoutes } from "./device-api/account.js";
import { registerApprovalsRoutes } from "./device-api/approvals.js";
import { registerBrowserRoutes } from "./device-api/browser.js";
import { registerChatAppsRoutes } from "./device-api/chat-apps.js";
import { registerConnectionsRoutes } from "./device-api/connections.js";
import { type DeviceRoutes, onlyFields } from "./device-api/context.js";
import { registerDownloadsRoutes } from "./device-api/downloads.js";
import { type HeldDeviceStreams, streamHolder } from "./device-api/held-streams.js";
import { registerHomeRoutes } from "./device-api/home.js";
import { registerLooksRoutes } from "./device-api/looks.js";
import { registerMessagesRoutes } from "./device-api/messages.js";
import { registerPasswordsRoutes } from "./device-api/passwords.js";
import { registerPhoneActionsRoutes } from "./device-api/phone-actions.js";
import { registerPicturesAndSpeechRoutes } from "./device-api/pictures-and-speech.js";
import {
  DEVICE_API_PREFIX,
  type DeviceApiRouteOptions,
  ESCAPED_SLASH_CHARACTERS,
  SHARE_BESIDE_FILE_BYTES,
} from "./device-api/ports.js";
import { handleDeviceRequests } from "./device-api/requests.js";
import { registerSensesRoutes } from "./device-api/senses.js";
import { registerServiceLogosRoutes } from "./device-api/service-logos.js";
import { registerSettingsRoutes } from "./device-api/settings.js";
import { registerSharesAndFilesRoutes } from "./device-api/shares-and-files.js";
import { registerStreamRoutes } from "./device-api/stream.js";
import { registerThreadsRoutes } from "./device-api/threads.js";
import { registerVaultRoutes } from "./device-api/vault.js";
import { DEVICE_SHARE_PATH } from "./device-shares.js";

export * from "./device-api/ports.js";

export function registerDeviceApiRoutes(app: FastifyInstance, options: DeviceApiRouteOptions) {
  const heldStreams: HeldDeviceStreams = new Map();
  const holdStream = streamHolder(options, heldStreams);
  const scope = (authentication: GatewayAuthenticationContext): PairedDeviceScope =>
    ({
      ownerId: authentication.ownerId,
      agentId: options.authority.agentId,
    }) as PairedDeviceScope;
  const now = () => (options.now ?? (() => new Date()))();

  app.register(
    async (device) => {
      device.addHook("onRoute", (route) => {
        route.bodyLimit = route.url.endsWith(`/${DEVICE_SHARE_PATH}`)
          ? DEVICE_HARD_LIMITS["device.upload.file_bytes"].maximum + SHARE_BESIDE_FILE_BYTES
          : DEVICE_HARD_LIMITS["device.request.body_bytes"].maximum * ESCAPED_SLASH_CHARACTERS;
      });
      const { authenticate, json, signed, uploads } = handleDeviceRequests(device, options);
      const api: DeviceRoutes = {
        authenticate,
        device,
        json,
        now,
        only: onlyFields(options),
        options,
        perception: () => options.perception ?? options.rejectNotAllowed(),
        scope,
      };

      registerAccountRoutes(api, { heldStreams });

      registerSettingsRoutes(api);

      registerSensesRoutes(api, { uploads });

      registerDownloadsRoutes(api);

      registerPicturesAndSpeechRoutes(api);

      registerPhoneActionsRoutes(api);

      registerVaultRoutes(api);

      registerBrowserRoutes(api);

      registerPasswordsRoutes(api);

      registerConnectionsRoutes(api);

      registerServiceLogosRoutes(api);

      registerLooksRoutes(api);

      registerChatAppsRoutes(api);

      registerThreadsRoutes(api, { holdStream });

      const submitOwnerMessage = registerMessagesRoutes(api);

      registerSharesAndFilesRoutes(api, { signed, submitOwnerMessage });

      registerApprovalsRoutes(api);

      registerHomeRoutes(api);

      registerStreamRoutes(api, { holdStream });
    },
    { prefix: DEVICE_API_PREFIX },
  );
}
