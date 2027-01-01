import {
  type ClockPort,
  createProactiveSeal,
  type IdGeneratorPort,
  type PayloadProtectorPort,
  type ProductConfiguration,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  APP_CONNECTION_CLIENT_SECRET_PURPOSE,
  type AppConnectionDefinition,
  ProductionAppConnections,
  type ProductionAppConnectionsOptions,
  withReadyApps,
} from "@himawari-agent/platform-node";

export async function createConfiguredAppConnections(input: {
  readonly configuration: ProductConfiguration;
  readonly repository: SqliteProductStateRepository;
  readonly protector: PayloadProtectorPort;
  readonly ids: IdGeneratorPort;
  readonly clock: ClockPort;
  readonly resolveSecret: (ref: string, version: string) => Promise<string>;
  readonly onFailure: NonNullable<ProductionAppConnectionsOptions["onFailure"]>;
  readonly onToolsListed?: NonNullable<ProductionAppConnectionsOptions["onToolsListed"]>;
  readonly profiles?: NonNullable<ProductionAppConnectionsOptions["profiles"]>;
  readonly fetch?: NonNullable<ProductionAppConnectionsOptions["fetch"]>;
}): Promise<ProductionAppConnections> {
  const { configuration, repository, protector, ids, clock } = input;
  const definitions: AppConnectionDefinition[] = [];
  for (const entry of configuration.runPolicy?.appConnections ?? []) {
    const secret =
      entry.clientSecretRef === undefined
        ? undefined
        : configuration.secretReferences.find(
            ({ ref, purpose }) =>
              ref === entry.clientSecretRef && purpose === APP_CONNECTION_CLIENT_SECRET_PURPOSE,
          );
    if (entry.clientSecretRef !== undefined && !secret) continue;
    definitions.push({
      name: entry.name,
      title: entry.title,
      serverUrl: entry.serverUrl,
      ...(entry.clientId === undefined ? {} : { clientId: entry.clientId }),
      ...(secret === undefined
        ? {}
        : { clientSecret: await input.resolveSecret(secret.ref, secret.version) }),
    });
  }
  return new ProductionAppConnections({
    scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
    store: repository.appConnections(),
    pending: repository.pendingAuthorizations(),
    seal: createProactiveSeal({
      payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
      protector,
      ids,
    }),
    definitions: withReadyApps(definitions),
    publicOrigin: configuration.publicOrigin,
    now: () => clock.now(),
    onFailure: input.onFailure,
    ...(input.onToolsListed ? { onToolsListed: input.onToolsListed } : {}),
    ...(input.profiles ? { profiles: input.profiles } : {}),
    ...(input.fetch ? { fetch: input.fetch } : {}),
  });
}
