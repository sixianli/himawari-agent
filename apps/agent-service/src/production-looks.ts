import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ClockPort,
  OwnerLookStorePort,
  ProductConfiguration,
} from "@himawari-agent/application";
import {
  type DeviceLook,
  type DeviceLooks,
  type DeviceLooksPort,
  LOOK_PICTURES,
  type LookPicture,
} from "@himawari-agent/platform-node";

export const LOOKS_DIRECTORY = fileURLToPath(new URL("./looks/", import.meta.url));
export const DEFAULT_LOOK = "sunflower";

const LANGUAGES = ["zh", "en", "ja"] as const;

export interface LookShelf {
  readonly looks: readonly DeviceLook[];
  readonly pictures: ReadonlyMap<string, string>;
}

function readLook(directory: string, id: string) {
  const files = new Set(readdirSync(path.join(directory, id)));
  const about = JSON.parse(readFileSync(path.join(directory, id, "look.json"), "utf8"));
  if (
    LANGUAGES.some((language) => typeof about.name?.[language] !== "string") ||
    !Number.isSafeInteger(about.place)
  )
    throw new Error(`LOOK_INVALID ${id}`);
  const present = LOOK_PICTURES.filter((picture) => files.has(`${picture}.webp`));
  if (present.length !== 0 && present.length !== LOOK_PICTURES.length)
    throw new Error(`LOOK_PICTURES_MISSING ${id}`);
  const shelved = present.map((picture) => {
    const file = path.join(directory, id, `${picture}.webp`);
    return { picture, file, digest: createHash("sha256").update(readFileSync(file)).digest("hex") };
  });
  return {
    place: about.place as number,
    shelved,
    look: {
      id,
      name: about.name,
      pictures:
        shelved.length === 0
          ? null
          : (Object.fromEntries(shelved.map(({ picture, digest }) => [picture, digest])) as Record<
              LookPicture,
              string
            >),
    } satisfies DeviceLook,
  };
}

export function loadLookShelf(directory = LOOKS_DIRECTORY): LookShelf {
  const read = readdirSync(directory)
    .map((id) => readLook(directory, id))
    .sort((left, right) => left.place - right.place);
  if (!read.some(({ look }) => look.id === DEFAULT_LOOK)) throw new Error("LOOK_DEFAULT_MISSING");
  return {
    looks: read.map(({ look }) => look),
    pictures: new Map(
      read.flatMap(({ shelved }) => shelved.map(({ digest, file }) => [digest, file] as const)),
    ),
  };
}

export interface ProductionLooksOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly store: OwnerLookStorePort;
  readonly clock: ClockPort;
  readonly onChanged: () => void;
  readonly shelf?: LookShelf;
}

export class ProductionLooks implements DeviceLooksPort {
  readonly #options: ProductionLooksOptions;
  readonly #shelf: LookShelf;

  constructor(options: ProductionLooksOptions) {
    this.#options = options;
    this.#shelf = options.shelf ?? loadLookShelf();
  }

  async list(): Promise<DeviceLooks> {
    return this.#shown(await this.#options.store.read(this.#scope()));
  }

  async choose(lookId: string): Promise<DeviceLooks | undefined> {
    if (!this.#has(lookId)) return undefined;
    const chosen = await this.#options.store.choose({
      ...this.#scope(),
      lookId,
      now: this.#options.clock.now(),
    });
    this.#options.onChanged();
    return this.#shown(chosen);
  }

  async picture(digest: string): Promise<Uint8Array | undefined> {
    const file = this.#shelf.pictures.get(digest);
    return file === undefined ? undefined : readFileSync(file);
  }

  #scope() {
    const { ownerId, agentId } = this.#options.configuration;
    return { ownerId, agentId };
  }

  #has(lookId: string): boolean {
    return this.#shelf.looks.some(({ id }) => id === lookId);
  }

  #shown({ lookId, ownerHasSpoken }: Awaited<ReturnType<OwnerLookStorePort["read"]>>): DeviceLooks {
    return {
      current: lookId !== null && this.#has(lookId) ? lookId : DEFAULT_LOOK,
      firstMeeting: lookId === null && !ownerHasSpoken,
      looks: this.#shelf.looks,
    };
  }
}
