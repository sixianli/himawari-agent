import type {
  ClockPort,
  ProactiveSealPort,
  ProductConfiguration,
} from "@himawari-agent/application";
import type { AppToolNotes } from "./app-tool-effects.js";
import type { AppThing } from "./app-tool-words.js";

export const APP_THING_NAMES_PREFIX = "app-thing-names:";
const NAMES_KEPT = 1_000;
const NAME_LIMIT = 80;
const SHORTEST_ADDRESS = 8;
const NAME_FIELDS = ["title", "name"] as const;
const ADDRESS_FIELDS = ["id", "url"] as const;
const UUID = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/giu;
const MARKDOWN_LINK = /\[([^\]\n]{1,200})\]\((https?:\/\/[^)\s]+)\)/gu;
const TAG_WITH_ADDRESS = /<[a-z][\w-]*\s[^>]*?\burl="([^"]+)"[^>]*>([^<\n]{1,200})</giu;

export function thingKey(address: string): string {
  const [uuid] = address.match(UUID) ?? [];
  if (uuid !== undefined) return uuid.replaceAll("-", "").toLowerCase();
  return address.trim();
}

const nameIn = (value: unknown) => {
  const name = typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
  return name === "" || name.length > NAME_LIMIT ? undefined : name;
};

function* namedIn(value: unknown): Generator<readonly [string, string]> {
  if (typeof value === "string") {
    const text = value.trim();
    if (text.startsWith("{") || text.startsWith("[")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {}
      if (typeof parsed === "object" && parsed !== null) {
        yield* namedIn(parsed);
        return;
      }
    }
    for (const [, name, address] of text.matchAll(MARKDOWN_LINK))
      if (name && address) yield [address, name];
    for (const [, address, name] of text.matchAll(TAG_WITH_ADDRESS))
      if (name && address) yield [address, name];
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) yield* namedIn(item);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record = value as Readonly<Record<string, unknown>>;
  const name = NAME_FIELDS.map((field) => nameIn(record[field])).find((found) => found);
  if (name !== undefined)
    for (const field of ADDRESS_FIELDS) {
      const address = record[field];
      if (typeof address === "string" && address.trim().length >= SHORTEST_ADDRESS)
        yield [address, name];
    }
  for (const item of Object.values(record)) yield* namedIn(item);
}

export interface AppThingNamesStore {
  load(app: string): Promise<Readonly<Record<string, string>> | undefined>;
  save(app: string, names: Readonly<Record<string, string>>): Promise<void>;
}

export class AppThingNames {
  readonly #store: AppThingNamesStore | undefined;
  readonly #names = new Map<string, Promise<Map<string, string>>>();

  constructor(store?: AppThingNamesStore) {
    this.#store = store;
  }

  async learn(app: string, returned: unknown): Promise<void> {
    const found = [...namedIn(returned)].map(
      ([address, name]) => [thingKey(address), name] as const,
    );
    if (found.length === 0) return;
    const names = await this.#of(app);
    let changed = false;
    for (const [key, name] of found) {
      if (names.get(key) === name) continue;
      names.delete(key);
      names.set(key, name);
      changed = true;
    }
    if (!changed) return;
    for (const key of names.keys()) {
      if (names.size <= NAMES_KEPT) break;
      names.delete(key);
    }
    await this.#store?.save(app, Object.fromEntries(names));
  }

  async lookup(app: string): Promise<(address: string) => AppThing | undefined> {
    const names = await this.#of(app);
    return (address) => {
      const name = names.get(thingKey(address));
      return name === undefined ? undefined : { name };
    };
  }

  #of(app: string): Promise<Map<string, string>> {
    const known = this.#names.get(app);
    if (known) return known;
    const loaded = Promise.resolve(this.#store?.load(app)).then(
      (stored) => new Map(Object.entries(stored ?? {})),
      () => new Map<string, string>(),
    );
    this.#names.set(app, loaded);
    return loaded;
  }
}

export function sealedAppThingNames(options: {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly notes: AppToolNotes;
  readonly seal: ProactiveSealPort;
  readonly clock: ClockPort;
}): AppThingNamesStore {
  const { notes, seal, clock } = options;
  const { ownerId, agentId } = options.configuration;
  const keyOf = (app: string) => `${APP_THING_NAMES_PREFIX}${app}`;
  const refOf = async (app: string) => {
    const ref = (await notes.read(keyOf(app)))?.["ref"];
    return typeof ref === "string" ? ref : undefined;
  };
  return {
    load: async (app) => {
      const ref = await refOf(app);
      const text = ref === undefined ? undefined : await seal.open({ ownerId, agentId, ref });
      return text === undefined ? undefined : (JSON.parse(text) as Record<string, string>);
    },
    save: async (app, names) => {
      const before = await refOf(app);
      const ref = await seal.seal({
        ownerId,
        agentId,
        text: JSON.stringify(names),
        at: clock.now(),
      });
      await notes.write(keyOf(app), { ref });
      if (before !== undefined) await seal.release({ ownerId, agentId, refs: [before] });
    },
  };
}
