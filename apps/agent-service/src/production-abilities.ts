import { createHash } from "node:crypto";
import type {
  AbilityObservation,
  AbilityRecord,
  ClockPort,
  OwedStorePort,
  PairedDevice,
  RuntimeToolDescriptor,
} from "@himawari-agent/application";
import { MAC_CHROME_ABILITY } from "./production-mac-chrome-cards.js";

export interface Ability {
  readonly key: string;
  readonly label: string;
  readonly definition: unknown;
  readonly partOf?: string;
}

export interface AbilitySource {
  readonly name: string;
  readonly read: () => Promise<readonly Ability[]>;
}

export interface PresentAbility extends AbilityRecord {
  readonly label: string;
}

export interface ProductionAbilitiesOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly store: Pick<OwedStorePort, "syncAbilities">;
  readonly sources: readonly AbilitySource[];
  readonly clock: ClockPort;
  readonly onSourceFailure?: (source: string, error: unknown) => void;
}

const KEY_LIMIT = 300;
const LABEL_LIMIT = 160;
const APP_TOOLS_FRESH_MS = 15 * 60_000;
const APP_TOOLS_RETRY_MS = 60_000;
const EXTERNAL_NAME = /^[\p{L}\p{N} _./:-]{1,120}$/u;

function fingerprint(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value) ?? "")
    .digest("hex")
    .slice(0, 32);
}

function label(value: string): string {
  const characters = [...value.replace(/\s+/gu, " ").trim()];
  return characters.length <= LABEL_LIMIT
    ? characters.join("")
    : `${characters.slice(0, LABEL_LIMIT - 1).join("")}…`;
}

export class ProductionAbilities {
  readonly #options: ProductionAbilitiesOptions;
  readonly #last = new Map<string, readonly Ability[]>();
  #syncing: Promise<readonly PresentAbility[]> | undefined;
  #synced: { readonly digest: string; readonly records: readonly AbilityRecord[] } | undefined;

  constructor(options: ProductionAbilitiesOptions) {
    this.#options = options;
  }

  present(): Promise<readonly PresentAbility[]> {
    this.#syncing ??= this.#sync().finally(() => {
      this.#syncing = undefined;
    });
    return this.#syncing;
  }

  async #sync(): Promise<readonly PresentAbility[]> {
    const { store, sources, clock, onSourceFailure } = this.#options;
    const listed = await Promise.all(
      sources.map(async ({ name, read }) => {
        try {
          const abilities = await read();
          this.#last.set(name, abilities);
          return abilities;
        } catch (error) {
          onSourceFailure?.(name, error);
          return this.#last.get(name) ?? [];
        }
      }),
    );
    const present = new Map<string, Ability>();
    for (const ability of listed.flat())
      if (ability.key.length > 0 && ability.key.length <= KEY_LIMIT && !present.has(ability.key))
        present.set(ability.key, ability);
    const abilities = [...present.values()].map(
      ({ key, definition, partOf }): AbilityObservation => ({
        key,
        fingerprint: fingerprint(definition),
        ...(partOf === undefined ? {} : { partOf }),
      }),
    );
    const digest = fingerprint(abilities);
    const records =
      this.#synced?.digest === digest
        ? this.#synced.records
        : await store.syncAbilities({
            ownerId: this.#options.ownerId,
            agentId: this.#options.agentId,
            abilities,
            now: clock.now(),
          } as unknown as Parameters<OwedStorePort["syncAbilities"]>[0]);
    this.#synced = { digest, records };
    return records.flatMap((record) => {
      const ability = present.get(record.key);
      return ability ? [{ ...record, label: label(ability.label) }] : [];
    });
  }
}

export interface AbilityAppConnections {
  list(): Promise<
    readonly {
      readonly name: string;
      readonly title: string;
      readonly status: string;
      readonly connectedAt: string | null;
    }[]
  >;
  tools(name: string): Promise<
    | readonly {
        readonly name: string;
        readonly description: string;
        readonly inputSchema: Readonly<Record<string, unknown>>;
      }[]
    | undefined
  >;
}

export function appAbilitySource(input: {
  readonly connections: AbilityAppConnections;
  readonly now: () => number;
  readonly onToolsFailure?: (error: unknown) => void;
}): AbilitySource {
  const cache = new Map<
    string,
    {
      readonly connectedAt: string | null;
      readonly until: number;
      readonly tools: readonly Ability[];
    }
  >();
  const tools = async (app: { name: string; title: string; connectedAt: string | null }) => {
    const cached = cache.get(app.name);
    const now = input.now();
    if (cached && cached.connectedAt === app.connectedAt && now < cached.until) return cached.tools;
    try {
      const listed = (await input.connections.tools(app.name)) ?? [];
      const abilities = listed
        .filter(({ name }) => EXTERNAL_NAME.test(name))
        .map(
          ({ name, description, inputSchema }): Ability => ({
            key: `app:${app.name}/${name}`,
            label: `${app.title} 的 ${name}`,
            definition: [description, inputSchema],
            partOf: `app:${app.name}`,
          }),
        );
      cache.set(app.name, {
        connectedAt: app.connectedAt,
        until: now + APP_TOOLS_FRESH_MS,
        tools: abilities,
      });
      return abilities;
    } catch (error) {
      input.onToolsFailure?.(error);
      const kept = cached?.connectedAt === app.connectedAt ? cached.tools : [];
      cache.set(app.name, {
        connectedAt: app.connectedAt,
        until: now + APP_TOOLS_RETRY_MS,
        tools: kept,
      });
      return kept;
    }
  };
  return {
    name: "apps",
    read: async () => {
      const connected = (await input.connections.list()).filter(
        ({ status }) => status === "connected",
      );
      const listed = await Promise.all(
        connected.map(async (app) => [
          {
            key: `app:${app.name}`,
            label: `连上的应用 ${EXTERNAL_NAME.test(app.title) ? app.title : app.name}`,
            definition: app.name,
          },
          ...(await tools(app)),
        ]),
      );
      return listed.flat();
    },
  };
}

export function builtInAbilitySources(input: {
  readonly tools: () => Promise<readonly RuntimeToolDescriptor[]>;
  readonly skills: () => Promise<
    readonly { readonly name: string; readonly description: string }[]
  >;
  readonly devices: () => Promise<readonly PairedDevice[]>;
  readonly deviceActions: () => readonly {
    readonly name: string;
    readonly parameters: unknown;
    readonly usage?: string;
  }[];
  readonly offered: (device: PairedDevice) => Promise<readonly string[]>;
  readonly mailAccounts: () => Promise<
    readonly { readonly email: string; readonly status: string }[]
  >;
  readonly ownMailbox: () => { readonly address: string; readonly sends: boolean } | undefined;
  readonly settings: () => readonly {
    readonly row: { readonly type: string; readonly name: { readonly zh: string } };
    readonly parameters: unknown;
  }[];
  readonly commands: () => Promise<readonly string[]>;
  readonly networkDomains: () => readonly string[];
  readonly browserOnMac: () => boolean;
  readonly model: () => string | undefined;
}): readonly AbilitySource[] {
  return [
    {
      name: "tools",
      read: async () =>
        (await input.tools()).map((descriptor) => ({
          key: `tool:${descriptor.name}`,
          label:
            descriptor.definition === undefined
              ? `工具 ${descriptor.name}：${descriptor.description}`
              : `工具 ${descriptor.name}`,
          definition:
            descriptor.definition === undefined
              ? [descriptor.description, descriptor.parameters]
              : descriptor.definition,
        })),
    },
    {
      name: "skills",
      read: async () =>
        (await input.skills()).map(({ name, description }) => ({
          key: `skill:${name}`,
          label: `技能 ${name}：${description}`,
          definition: description,
        })),
    },
    {
      name: "devices",
      read: async () => {
        const actions = new Map(input.deviceActions().map((action) => [action.name, action]));
        const active = (await input.devices()).filter(({ status }) => status === "active");
        const offered = await Promise.all(
          active.map(async (device) =>
            (await input.offered(device)).map(
              (name): Ability => ({
                key: `device:${device.kind}/${name}`,
                label: `${device.kind} 上的 ${name}${
                  actions.get(name)?.usage === undefined ? "" : `：${actions.get(name)?.usage}`
                }`,
                definition: [actions.get(name)?.parameters ?? null, actions.get(name)?.usage ?? ""],
              }),
            ),
          ),
        );
        return offered.flat();
      },
    },
    {
      name: "mail",
      read: async () =>
        (await input.mailAccounts())
          .filter(({ status }) => status === "connected")
          .map(({ email }) => ({
            key: `mail:${fingerprint(email.toLowerCase()).slice(0, 12)}`,
            label: `邮箱 ${email}`,
            definition: "mail",
          })),
    },
    {
      name: "own-mailbox",
      read: async () => {
        const own = input.ownMailbox();
        if (own === undefined) return [];
        const read = {
          key: "own-mailbox:read",
          label: `Himawari 自己的邮箱 ${own.address}：收信、读信`,
          definition: "read",
        };
        return own.sends
          ? [
              read,
              {
                key: "own-mailbox:send",
                label: `Himawari 自己的邮箱 ${own.address}：发信`,
                definition: "send",
              },
            ]
          : [read];
      },
    },
    {
      name: "settings",
      read: async () =>
        input.settings().map(({ row, parameters }) => ({
          key: `setting:${row.type}`,
          label: `能改的设置：${row.name.zh}`,
          definition: parameters,
        })),
    },
    {
      name: "commands",
      read: async () =>
        (await input.commands()).map((name) => ({
          key: `command:${name}`,
          label: `电脑里的命令 ${name}`,
          definition: name,
        })),
    },
    {
      name: "network",
      read: async () => {
        const domains = [...input.networkDomains()].sort();
        return domains.length === 0
          ? []
          : [{ key: "computer:network", label: "电脑能联网", definition: domains }];
      },
    },
    {
      name: "mac-chrome",
      read: async () =>
        input.browserOnMac()
          ? [{ key: MAC_CHROME_ABILITY, label: "用户 Mac 上的 Chrome", definition: "mac" }]
          : [],
    },
    {
      name: "model",
      read: async () => {
        const model = input.model();
        return model === undefined
          ? []
          : [{ key: `model:${model}`, label: `主对话的模型 ${model}`, definition: model }];
      },
    },
  ];
}
