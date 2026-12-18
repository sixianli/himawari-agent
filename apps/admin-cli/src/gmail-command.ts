import path from "node:path";
import { openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";
import {
  createGoogleOAuth,
  EnvelopePayloadProtector,
  GMAIL_MCP_ENDPOINT,
  GMAIL_MCP_SELF_ENDPOINT,
  type GmailMcpInspection,
  GOOGLE_OAUTH_CLIENT_SECRET_PURPOSE,
  inspectGmailMcp,
  JsonFileConfigurationPort,
  RestrictedProviderSecretSource,
  RestrictedSecretFileSource,
  stableErrorCode,
} from "@himawari-agent/platform-node";
import { payloadOf } from "./run-trace-export.js";

const GOOGLE_TOKEN_INFO_ENDPOINT = "https://oauth2.googleapis.com/tokeninfo";
const CONSUMER_DOMAINS = new Set(["gmail.com", "googlemail.com"]);
const FLAGS = ["--config", "--secret-dir"] as const;

export interface GmailCommandOptions {
  readonly fetch?: typeof fetch;
  readonly endpoints?: readonly string[];
  readonly tokenInfoEndpoint?: string;
}

function flags(arguments_: readonly string[]) {
  if (arguments_[1] !== "mcp-probe" || arguments_.length !== 2 + FLAGS.length * 2)
    throw new Error("GMAIL_ARGUMENT_INVALID");
  const values = new Map<string, string>();
  for (let index = 2; index < arguments_.length; index += 2) {
    const name = arguments_[index] as string;
    const value = arguments_[index + 1];
    if (
      !FLAGS.includes(name as (typeof FLAGS)[number]) ||
      values.has(name) ||
      !value ||
      !path.isAbsolute(value)
    )
      throw new Error("GMAIL_ARGUMENT_INVALID");
    values.set(name, value);
  }
  return {
    configurationPath: values.get("--config") as string,
    secretDirectory: values.get("--secret-dir") as string,
  };
}

async function grantedScopes(
  send: typeof fetch,
  endpoint: string,
  accessToken: string,
): Promise<readonly string[] | string> {
  try {
    const answer = await send(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ access_token: accessToken }).toString(),
      signal: AbortSignal.timeout(20_000),
    });
    if (!answer.ok) return `http_${answer.status}`;
    const json = (await answer.json()) as { scope?: unknown };
    return typeof json.scope === "string"
      ? json.scope
          .split(" ")
          .filter((scope) => /^https:\/\/www\.googleapis\.com\/auth\/[a-z.]+$/u.test(scope))
      : "no_scope";
  } catch (error) {
    return stableErrorCode(error);
  }
}

export async function runGmailCommand(
  arguments_: readonly string[],
  options: GmailCommandOptions = {},
): Promise<unknown> {
  const { configurationPath, secretDirectory } = flags(arguments_);
  const send = options.fetch ?? fetch;
  const configuration = await new JsonFileConfigurationPort(configurationPath).load();
  const gmail = configuration.runPolicy?.proactive?.gmail;
  const header = { outputSchemaVersion: 1, command: "gmail.mcp-probe" };
  if (!gmail) return Object.freeze({ ...header, skipped: "gmail_not_configured" });
  const clientSecretReference = configuration.secretReferences.find(
    ({ ref, purpose }) =>
      ref === gmail.clientSecretRef && purpose === GOOGLE_OAUTH_CLIENT_SECRET_PURPOSE,
  );
  const payloadKeys = configuration.secretReferences.filter(
    ({ purpose }) => purpose === "payload-encryption",
  );
  const payloadKey = payloadKeys[0];
  if (!clientSecretReference || payloadKeys.length !== 1 || !payloadKey)
    throw new Error("GMAIL_CONFIGURATION_INCOMPLETE");
  const secrets = new RestrictedSecretFileSource(secretDirectory);
  const oauth = createGoogleOAuth({
    clientId: gmail.clientId,
    clientSecret: await new RestrictedProviderSecretSource(secretDirectory).resolve(
      clientSecretReference.ref,
      clientSecretReference.version,
    ),
    redirectUri: `${configuration.publicOrigin.replace(/\/$/u, "")}/`,
    fetch: send,
  });
  const protector = new EnvelopePayloadProtector({
    keys: secrets,
    activeKey: { keyRef: payloadKey.ref, kekVersion: payloadKey.version, dekVersion: "dek-v1" },
  });
  const scope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
  const database = openReadOnlyDatabase(
    path.join(configuration.stateRoot, "data", "product.sqlite"),
  );
  const accounts = [];
  try {
    const connections = database
      .prepare(
        `SELECT is_default AS isDefault, account_ref AS accountRef, token_ref AS tokenRef, status
         FROM proactive_connections WHERE owner_id = ? AND agent_id = ? AND source = 'gmail'
         ORDER BY is_default DESC, connected_at`,
      )
      .all(scope.ownerId, scope.agentId) as {
      isDefault: number;
      accountRef: string;
      tokenRef: string;
      status: string;
    }[];
    const readPayload = database.prepare(
      `SELECT ref, classification, content_type, storage_kind, ciphertext, encryption_algorithm,
        key_ref, encryption_metadata_json, content_digest, created_at, lifecycle_state
       FROM payloads WHERE ref = ? AND owner_id = ? AND agent_id = ?`,
    );
    const open = async (ref: string) => {
      const row = readPayload.get(ref, scope.ownerId, scope.agentId) as
        | Record<string, unknown>
        | undefined;
      const payload = row ? payloadOf(row) : null;
      if (!payload) return undefined;
      return new TextDecoder("utf-8", { fatal: true }).decode(
        await protector.unprotect({ ...scope, payload }),
      );
    };
    for (const connection of connections) {
      const base = { isDefault: connection.isDefault === 1, status: connection.status };
      try {
        const account = await open(connection.accountRef);
        const refreshToken = await open(connection.tokenRef);
        const domain = account?.split("@").at(-1)?.toLowerCase() ?? "";
        const accountKind = CONSUMER_DOMAINS.has(domain) ? "consumer_gmail" : "other_domain";
        if (!refreshToken) {
          accounts.push({ ...base, accountKind, error: "TOKEN_UNREADABLE" });
          continue;
        }
        const accessToken = await oauth.accessToken(refreshToken, AbortSignal.timeout(20_000));
        const scopes = await grantedScopes(
          send,
          options.tokenInfoEndpoint ?? GOOGLE_TOKEN_INFO_ENDPOINT,
          accessToken,
        );
        const endpoints: GmailMcpInspection[] = [];
        for (const endpoint of options.endpoints ?? [GMAIL_MCP_ENDPOINT, GMAIL_MCP_SELF_ENDPOINT])
          endpoints.push(
            await inspectGmailMcp({
              accessToken,
              endpoint,
              fetch: send,
              signal: AbortSignal.timeout(30_000),
            }),
          );
        accounts.push({ ...base, accountKind, scopes, endpoints });
      } catch (error) {
        accounts.push({ ...base, error: stableErrorCode(error) });
      }
    }
  } finally {
    database.close();
  }
  return Object.freeze({ ...header, accounts });
}
