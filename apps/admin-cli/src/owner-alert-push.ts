import { readFile } from "node:fs/promises";
import path from "node:path";
import type {
  ApplePushEnvironment,
  ApplePushSendResult,
  WebPushLocale,
} from "@himawari-agent/application";
import { readActiveAlertRegistrations } from "@himawari-agent/persistence-sqlite";
import {
  APPLE_PUSH_SECRET_PURPOSE,
  createApplePushSender,
  JsonFileConfigurationPort,
  readRestrictedPrivateKeyPem,
} from "@himawari-agent/platform-node";

const EVENT_FILE_MAXIMUM_BYTES = 1_024;

export interface OwnerAlertPaths {
  readonly configurationPath: string;
  readonly secretDirectory: string;
  readonly eventFile: string;
}

export type OwnerAlertOutcome =
  | { readonly skipped: "APPLE_PUSH_NOT_CONFIGURED" }
  | { readonly registrations: number; readonly sent: number; readonly failures: string[] };

function absoluteOption(arguments_: readonly string[], name: string): string {
  const index = arguments_.indexOf(name);
  const value = index >= 0 ? arguments_[index + 1] : undefined;
  if (!value || !path.isAbsolute(value)) throw new Error("PUSH_ARGUMENT_INVALID");
  return value;
}

export function ownerAlertPaths(arguments_: readonly string[], kind: string): OwnerAlertPaths {
  if (arguments_.length !== 8 || arguments_[1] !== kind) throw new Error("PUSH_ARGUMENT_INVALID");
  return {
    configurationPath: absoluteOption(arguments_, "--config"),
    secretDirectory: absoluteOption(arguments_, "--secret-dir"),
    eventFile: absoluteOption(arguments_, "--event-file"),
  };
}

export async function readOwnerAlertEvent(eventFile: string, invalidCode: string): Promise<string> {
  const raw = await readFile(eventFile);
  if (raw.byteLength > EVENT_FILE_MAXIMUM_BYTES) throw new Error(invalidCode);
  return raw.toString("utf8");
}

export function isoTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export async function sendOwnerAlert(
  paths: OwnerAlertPaths,
  alert: {
    readonly collapseId: string;
    readonly expiresAtSeconds: number;
    readonly retryCode: string;
    readonly payload: (locale: WebPushLocale) => string;
  },
  options: { readonly origins?: Readonly<Record<ApplePushEnvironment, string>> } = {},
): Promise<OwnerAlertOutcome> {
  const configuration = await new JsonFileConfigurationPort(paths.configurationPath).load();
  const applePush = configuration.runPolicy?.applePush;
  const secret = applePush
    ? configuration.secretReferences.find(
        ({ ref, purpose }) => ref === applePush.secretRef && purpose === APPLE_PUSH_SECRET_PURPOSE,
      )
    : undefined;
  if (!applePush || !secret) return { skipped: "APPLE_PUSH_NOT_CONFIGURED" };
  const registrations = readActiveAlertRegistrations(
    path.join(configuration.stateRoot, "data", "product.sqlite"),
    { ownerId: configuration.ownerId, agentId: configuration.agentId },
  ).filter(
    (registration) =>
      applePush.topics.includes(registration.topic) &&
      applePush.environments.includes(registration.environment),
  );
  if (registrations.length === 0) return { registrations: 0, sent: 0, failures: [] };
  const sender = createApplePushSender({
    teamId: applePush.teamId,
    keyId: applePush.keyId,
    signingKey: await readRestrictedPrivateKeyPem(
      paths.secretDirectory,
      secret.ref,
      secret.version,
    ),
    requestTimeoutSeconds: applePush.requestTimeoutSeconds,
    ...(options.origins ? { origins: options.origins } : {}),
  });
  const outcomes: ApplePushSendResult[] = [];
  try {
    for (const registration of registrations)
      outcomes.push(
        await sender.send({
          token: registration.token,
          environment: registration.environment,
          topic: registration.topic,
          pushType: "alert",
          priority: 10,
          expiresAtSeconds: alert.expiresAtSeconds,
          collapseId: alert.collapseId,
          payload: alert.payload(registration.locale),
        }),
      );
  } finally {
    sender.close();
  }
  const sent = outcomes.filter((outcome) => outcome.kind === "sent").length;
  const failures = outcomes.flatMap((outcome) => (outcome.kind === "sent" ? [] : [outcome.code]));
  if (
    sent === 0 &&
    outcomes.some((outcome) => outcome.kind === "retry" || outcome.kind === "rate_limited")
  )
    throw new Error(alert.retryCode);
  return { registrations: registrations.length, sent, failures };
}
