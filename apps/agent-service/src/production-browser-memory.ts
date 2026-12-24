import { createHash } from "node:crypto";
import type {
  AuthorityFence,
  ClockPort,
  IdempotentAgentCommand,
  JsonObject,
  ProductConfiguration,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";

const KEY_PREFIX = "browser-memory:";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export interface BrowserMemory {
  read(name: string): Promise<Readonly<Record<string, unknown>> | undefined>;
  write(name: string, value: Readonly<Record<string, unknown>>): Promise<void>;
}

export class ProcessBrowserMemory implements BrowserMemory {
  readonly #values = new Map<string, Readonly<Record<string, unknown>>>();

  async read(name: string) {
    return this.#values.get(name);
  }

  async write(name: string, value: Readonly<Record<string, unknown>>) {
    this.#values.set(name, value);
  }
}

export class DurableBrowserMemory implements BrowserMemory {
  readonly #options: {
    readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
    readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
    readonly authority: () => AuthorityFence;
    readonly clock: ClockPort;
  };

  constructor(options: {
    readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
    readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
    readonly authority: () => AuthorityFence;
    readonly clock: ClockPort;
  }) {
    this.#options = options;
  }

  async read(name: string) {
    return (await this.#record(name))?.value;
  }

  async write(name: string, value: Readonly<Record<string, unknown>>) {
    const { configuration, state, authority, clock } = this.#options;
    const { ownerId, agentId } = configuration;
    const key = `${KEY_PREFIX}${name}`;
    const record = await this.#record(name);
    const revision = record?.revision ?? null;
    const stored = JSON.parse(JSON.stringify(value)) as JsonObject;
    const commandFingerprint = digest([revision, stored]);
    await state.commitStateAndEvents({
      command: {
        ownerId,
        agentId,
        commandType: "browser.memory.write",
        idempotencyKey:
          `${key}:${revision ?? 0}:${commandFingerprint}` as IdempotentAgentCommand["idempotencyKey"],
        commandFingerprint,
        authority: authority(),
      },
      state: { key, expectedRevision: revision, value: stored },
      events: [],
      resultRef: key,
      committedAt: clock.now(),
    });
  }

  #record(name: string) {
    const { configuration, state } = this.#options;
    return state.readScopedState(
      configuration.ownerId,
      configuration.agentId,
      `${KEY_PREFIX}${name}`,
    );
  }
}
