import { randomBytes, randomUUID } from "node:crypto";
import {
  type ConfiguredCompletionsGenerationModelDescriptor,
  createProactiveSeal,
  MailAllowance,
} from "@himawari-agent/application";
import {
  AppConnectionProfiles,
  connectOracleCloud,
  createOracleMail,
  createOracleMailPrice,
  GOOGLE_OAUTH_CLIENT_SECRET_PURPOSE,
  type OracleMail,
  publicAppIconFetch,
  ServiceLogos,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { isPublicEgressAddress } from "@himawari-agent/runtime-sandbox/public-address";
import { createConfiguredAppConnections } from "./configured-app-connections.js";
import { ownMailFilePlacer } from "./own-mail-files.js";
import { productionChatAppAdapters } from "./production-chat-app-connections.js";
import { chatFileInlineTokens } from "./production-chat-files.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import { OWN_MAIL_NAME, ProductionOwnMailSending } from "./production-own-mail-sending.js";
import { ProductionOwnMailbox } from "./production-own-mailbox.js";
import { configuredWorkspaceGrant } from "./production-run-policy.js";
import { retiredMailAddresses } from "./retired-mail-addresses.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { hostModelSources } from "./tenant-runtime-support.js";

export interface MailAndAppsNeeds {
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly ownerAddresses: () => Promise<readonly string[]>;
  readonly computer: ProductionComputerTools | undefined;
  readonly primaryModel: ConfiguredCompletionsGenerationModelDescriptor | undefined;
}

export async function startMailAndApps(
  tenant: TenantContext,
  { modelComposition, ownerAddresses, computer, primaryModel }: MailAndAppsNeeds,
) {
  const { configuration, repository, protector, ids, clock, errorOutput, ownerTimeZone, parts } =
    tenant;
  const proactiveConfiguration = configuration.runPolicy?.proactive;
  const proactiveGmail = proactiveConfiguration?.gmail;
  const proactiveSecret = proactiveGmail
    ? configuration.secretReferences.find(
        ({ ref, purpose }) =>
          ref === proactiveGmail.clientSecretRef && purpose === GOOGLE_OAUTH_CLIENT_SECRET_PURPOSE,
      )
    : undefined;
  const proactiveDescriptor = proactiveConfiguration
    ? modelComposition.descriptors.generation.find(
        ({ ref }) => ref === proactiveConfiguration.modelRef,
      )
    : undefined;
  const proactiveScope = {
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
  };
  const proactiveStore =
    proactiveConfiguration && proactiveSecret && proactiveDescriptor
      ? repository.proactive()
      : undefined;
  const proactiveSeal = proactiveStore
    ? createProactiveSeal({
        payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
        protector,
        ids,
      })
    : undefined;
  const fetchIcon = publicAppIconFetch(isPublicEgressAddress);
  const appProfiles = new AppConnectionProfiles({
    scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
    store: repository.appConnections(),
    fetchIcon,
    now: () => clock.now(),
    onFailure: (failure) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "connection.failed",
        ...failure,
      }),
  });
  const serviceLogos = new ServiceLogos({
    profiles: appProfiles,
    chatApps: productionChatAppAdapters(),
    fetchIcon,
    nowMs: () => Date.parse(clock.now()),
  });
  const mailboxConfiguration = configuration.runPolicy?.mailbox;
  let ownMailSending: ProductionOwnMailSending | undefined;
  let ownMailbox: ProductionOwnMailbox | undefined;
  if (mailboxConfiguration) {
    const mailboxFailed = (step: string, error: unknown) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "own_mailbox.failed",
        step,
        code: stableErrorCode(error),
      });
    try {
      const mailbox = new ProductionOwnMailbox({
        scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
        address: mailboxConfiguration,
        store: repository.ownMailbox(),
        payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
        protector,
        clock,
        newId: () => randomUUID(),
        randomName: () => `h${randomBytes(6).toString("hex")}`,
        timeZone: ownerTimeZone,
        ownerAddresses,
        placeFiles: ownMailFilePlacer({
          ownerId: configuration.ownerId,
          computer,
          grant: configuredWorkspaceGrant(configuration, repository, clock),
          inlineTokens: chatFileInlineTokens(
            primaryModel && "contextWindow" in primaryModel
              ? primaryModel.contextWindow
              : undefined,
          ),
          now: () => new Date(clock.now()),
          onFailure: (error) => mailboxFailed("place_file", error),
        }),
        onFailure: mailboxFailed,
        retired: await retiredMailAddresses(configuration.stateRoot),
      });
      await mailbox.prepare();
      ownMailbox = mailbox;
      const mailScope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
      const preferences = repository.ownerPreferences();
      let oracle: Promise<OracleMail> | undefined;
      ownMailSending = new ProductionOwnMailSending({
        scope: mailScope,
        name: OWN_MAIL_NAME,
        mailbox,
        allowance: new MailAllowance({
          store: repository.mailAllowance(),
          clock,
          readFreeMails: createOracleMailPrice().freeMails,
        }),
        service:
          mailboxConfiguration.sendingService === "oracle"
            ? () => {
                const connecting = oracle ?? connectOracleCloud().then(createOracleMail);
                oracle = connecting;
                connecting.catch(() => {
                  if (oracle === connecting) oracle = undefined;
                });
                return connecting;
              }
            : undefined,
        ownerName: async () => (await preferences.read(mailScope)).name,
        clock,
        newId: () => randomUUID(),
        onFailure: mailboxFailed,
      });
    } catch (error) {
      mailboxFailed("prepare", error);
    }
  }
  parts.ownMailSending = ownMailSending;
  parts.ownMailbox = ownMailbox;
  const appConnections = await createConfiguredAppConnections({
    configuration,
    repository,
    protector,
    ids,
    clock,
    ...(appProfiles ? { profiles: appProfiles } : {}),
    onToolsListed: (app, tools) => parts.appToolsListed?.(app, tools),
    resolveSecret: (ref, version) => hostModelSources(configuration).provider.resolve(ref, version),
    onFailure: (failure) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "connection.failed",
        app: failure.app ?? "unknown",
        reason: failure.reason,
      }),
  });
  await appConnections.restore();
  parts.appConnections = appConnections;
  return {
    proactiveConfiguration,
    proactiveDescriptor,
    proactiveSecret,
    proactiveStore,
    proactiveSeal,
    proactiveScope,
    ownMailSending,
    appConnections,
    appProfiles,
    serviceLogos,
    ownMailbox,
  };
}
