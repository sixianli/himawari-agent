import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { expect } from "vitest";
import { runAdminCli } from "../../apps/admin-cli/src/index.ts";

export const TOPIC = "win.siyi.himawari.app";
const START = "2026-11-27T01:00:00.000Z";

export function sink() {
  let text = "";
  return {
    stream: new Writable({
      write(chunk, _encoding, done) {
        text += String(chunk);
        done();
      },
    }),
    text: () => text,
  };
}

export async function applePushDeployment(
  options: { readonly applePush: boolean },
  closers: (() => Promise<void> | void)[],
) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "himawari-outage-push-")));
  closers.push(() => rm(root, { recursive: true, force: true }));
  const source = JSON.parse(
    await readFile(
      new URL("../integration/fixtures/file-summary/configuration.json", import.meta.url),
      "utf8",
    ),
  );
  const stateRoot = path.join(root, "state");
  const config = {
    ...source,
    stateRoot,
    runtimeDirectory: path.join(stateRoot, "runtime"),
    cacheDirectory: path.join(stateRoot, "cache"),
    memory: { ...source.memory, storagePath: path.join(stateRoot, "data", "memory") },
    ...(options.applePush
      ? {
          secretReferences: [
            ...source.secretReferences,
            { ref: "apple-push-key", version: "v1", purpose: "apple-push", scope: "agent" },
          ],
          runPolicy: {
            ...source.runPolicy,
            applePush: {
              secretRef: "apple-push-key",
              teamId: "TEAM123456",
              keyId: "KEY1234567",
              topics: [TOPIC],
              environments: ["development", "production"],
            },
          },
        }
      : {}),
  };
  const configPath = path.join(root, "config.json");
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  const errors = sink();
  expect(await runAdminCli(["init", "--config", configPath], sink().stream, errors.stream)).toBe(0);
  const secrets = path.join(root, "secrets");
  await mkdir(secrets, { mode: 0o700 });
  const database = openQualifiedDatabase(path.join(stateRoot, "data", "product.sqlite"));
  try {
    database.pragma("foreign_keys = OFF");
    const device = database.prepare(
      `INSERT INTO paired_devices (
        id, owner_id, agent_id, revision, kind, name, release_channel, device_public_key,
        confirm_public_key, status, supported_actions, web_device_id, web_session_id,
        paired_at, confirmed_at, revoked_at, last_seen_at, companion_of
      ) VALUES (?, ?, ?, 1, 'iphone', ?, 'direct', ?, ?, ?, '[]', 'web-device', 'web-session',
        ?, ?, CASE WHEN ? = 'revoked' THEN ? END, NULL, NULL)`,
    );
    const registration = database.prepare(
      `INSERT INTO apns_registrations (
        id, owner_id, agent_id, device_id, push_type, activity_ref, token, environment,
        topic, locale, status, failure_code, created_at, updated_at, last_delivered_at
      ) VALUES (?, ?, ?, ?, ?, '', ?, 'production', ?, ?, ?, NULL, ?, ?, NULL)`,
    );
    const add = (
      id: string,
      deviceStatus: string,
      pushType: string,
      status: string,
      locale: string,
      topic = TOPIC,
    ) => {
      const deviceId = `dev_${id.padEnd(22, "x")}`;
      device.run(
        deviceId,
        config.ownerId,
        config.agentId,
        id,
        `key-${id}`,
        `confirm-${id}`,
        deviceStatus,
        START,
        START,
        deviceStatus,
        START,
      );
      registration.run(
        `apn_${id.padEnd(22, "x")}`,
        config.ownerId,
        config.agentId,
        deviceId,
        pushType,
        id.padEnd(64, "0"),
        topic,
        locale,
        status,
        START,
        START,
      );
    };
    add("a1", "active", "alert", "active", "zh-CN");
    add("b2", "active", "alert", "active", "en");
    add("c3", "revoked", "alert", "active", "zh-CN");
    add("d4", "active", "alert", "disabled", "zh-CN");
    add("e5", "active", "widgets", "active", "zh-CN");
    add("f6", "active", "alert", "active", "ja", "other.topic.app");
  } finally {
    database.close();
  }
  return { root, configPath, secrets, stateRoot };
}
